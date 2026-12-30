import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const read = name => readFileSync(new URL("../extension/" + name, import.meta.url), "utf8");
const manifest = JSON.parse(read("manifest.json"));
const source = read(manifest.background.service_worker);
const frame = {
  id: "test", tab: { id: 1, url: "https://top.example/article" },
  url: "https://frame.example/a", origin: "https://frame.example", frameId: 3, documentId: "doc",
};
const popup = { id: "test", url: "chrome-extension://test/" + manifest.action.default_popup };
const ask = { type: "translate", requestId: "word-123", text: "hello" };
const cancel = { type: "cancel", requestId: ask.requestId };
const translated = { ok: true, translation: "你好", note: "" };

function event() {
  return { addListener(fn) { this.emit = fn; } };
}

function setup(settings = {}) {
  const ports = [], injections = [], messages = [], timers = new Map();
  const chrome = {
    runtime: {
      id: "test", getURL: name => "chrome-extension://test/" + name,
      getManifest: () => manifest, onMessage: event(), onInstalled: event(),
      connectNative(name) {
        const port = {
          name, onMessage: event(), onDisconnect: event(), sent: [],
          postMessage(packet) {
            this.packet = structuredClone(packet);
            this.sent.push(this.packet);
          },
          reply(body, request = this.packet) { this.onMessage.emit({ id: request.id, ...body }); },
          disconnect() { this.closed = true; },
        };
        ports.push(port);
        return port;
      },
    },
    storage: {
      local: { get: async defaults => ({ ...defaults, ...settings }) }, onChanged: event(),
    },
    tabs: {
      onRemoved: event(), onReplaced: event(), onUpdated: event(),
      query: async () => [frame.tab, { id: 2, discarded: true }],
      sendMessage: async (...args) => messages.push(structuredClone(args)),
    },
    scripting: { executeScript: async opts => injections.push(structuredClone(opts)) },
    commands: { onCommand: event() },
  };
  runInNewContext(source, {
    chrome, URL, AbortController, crypto,
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  function send(packet, sender = frame) {
    return new Promise(resolve => {
      const keep = chrome.runtime.onMessage.emit(packet, sender, r => resolve(structuredClone(r)));
      assert.equal(keep, true);
    });
  }
  return { send, chrome, ports, timers, injections, messages };
}

test("install and shortcut target existing tabs without requesting a translation", async () => {
  const { chrome, injections, messages, ports } = setup();
  await chrome.runtime.onInstalled.emit({ reason: "install" });
  await chrome.runtime.onInstalled.emit({ reason: "chrome_update" });
  assert.deepEqual(injections, [{ target: { tabId: 1, allFrames: true }, files: ["content.js"] }]);
  await chrome.commands.onCommand.emit("translate-selection");
  assert.deepEqual(messages, [[1, { type: "translate-selection" }]]);
  assert.equal(ports.length, 0);
});

test("strip site metadata, use a fresh native ID and ignore model overrides from frames", async () => {
  const { send, ports, timers } = setup({ disabledSites: ["frame.example"] });
  assert.deepEqual(await send({ type: "settings" }), { enabled: true });
  const result = send({ ...ask, url: "private", extra: "ignored", model: "injected", id: "spoofed" });
  await tick();
  assert.equal(ports[0].name, "com.gpttranslate.nativehost");
  const { id } = ports[0].packet;
  assert.match(id, /^[a-zA-Z0-9-]{8,64}$/);
  assert.notEqual(id, ask.requestId);
  assert.deepEqual(ports[0].packet, { type: "translate", text: "hello", id });
  ports[0].reply({ ...translated, detail: "private", model: "private" });
  assert.deepEqual(await result, translated);
  assert.ok(!ports[0].closed);
  assert.equal(timers.size, 0);
});

test("mixed input is forwarded once, with no target until the user corrects it", async () => {
  const { send, ports } = setup({ model: "example" });
  const text = "Please check 会议记录 today.";
  const auto = send({ ...ask, text });
  await tick();
  const [port] = ports;
  const initial = port.packet;
  assert.deepEqual(initial, { type: "translate", id: initial.id, text, model: "example" });
  const zh = { ...translated, target: "zh", translation: "请今天核对会议记录。" };
  port.reply({ ...zh, extra: "ignored" });
  assert.deepEqual(await auto, zh);
  const correction = send({ ...ask, text, target: "en" });
  await tick();
  assert.equal(port.sent.length, 2);
  assert.notEqual(port.packet.id, initial.id);
  assert.deepEqual(port.packet, { ...initial, id: port.packet.id, target: "en" });
  const en = { ...translated, target: "en", translation: "Please check the meeting notes today." };
  port.reply(en);
  assert.deepEqual(await correction, en);
  const next = send({ ...ask, text });
  await tick();
  assert.equal("target" in port.packet, false);
  port.reply(zh);
  assert.deepEqual(await next, zh);
});

test("reject invalid target requests and mismatched or malformed replies", async () => {
  const { send, ports } = setup();
  for (const target of ["auto", "zh-CN", null, false, [], "en\nother"]) {
    assert.equal((await send({ ...ask, target })).ok, false);
  }
  assert.equal(ports.length, 0);
  for (const target of ["en", "invalid", undefined]) {
    const pending = send({ ...ask, text: "Hello 朋友", target: "zh" });
    await tick();
    ports[0].reply({ ...translated, target });
    assert.equal((await pending).ok, false);
  }
});

test("reject disabled top sites, invalid senders, IDs and oversized selections", async () => {
  for (const settings of [{ enabled: false }, { disabledSites: ["top.example"] }]) {
    const { send, ports } = setup(settings);
    assert.deepEqual(await send({ type: "settings" }), { enabled: false });
    assert.equal((await send(ask)).ok, false);
    assert.equal(ports.length, 0);
  }
  const { send, ports } = setup();
  for (const sender of [popup, { ...frame, id: "other" }, { ...frame, origin: "null" },
    { ...frame, tab: { id: 1, url: "chrome://settings" } }]) {
    assert.equal((await send(ask, sender)).ok, false);
  }
  for (const invalid of [{ requestId: "short" }, { requestId: "1234567!" },
    { requestId: "x".repeat(65) }, { text: " " }, { text: "😀".repeat(3001) }]) {
    assert.equal((await send({ ...ask, ...invalid })).ok, false);
  }
  assert.equal(ports.length, 0);
});

test("popup-only status requests coalesce and report native errors", async () => {
  const { send, ports } = setup();
  const check = { type: "status" };
  assert.equal((await send(check)).ok, false);
  const one = send({ ...check, text: "ignored" }, popup), two = send(check, popup);
  assert.equal(ports.length, 1);
  assert.deepEqual(ports[0].packet, { ...check, id: ports[0].packet.id });
  assert.equal(ports[0].sent.length, 1);
  const error = { ok: false, error: "请登录 Codex。" };
  ports[0].reply(error);
  assert.deepEqual(await one, error);
  assert.deepEqual(await two, error);
  const retry = send(check, popup);
  ports[0].reply({ ok: true });
  assert.deepEqual(await retry, { ok: true });
  assert.equal(ports.length, 1);
});

test("cancel works during the settings read and stays isolated to a document", async () => {
  const { send, ports } = setup();
  const early = send(ask);
  await send(cancel);
  assert.match((await early).error, /取消/);
  assert.equal(ports.length, 0);
  const result = send(ask);
  await tick();
  await send(cancel, { ...frame, documentId: "other" });
  assert.equal(ports[0].sent.length, 1);
  await send(cancel);
  assert.match((await result).error, /取消/);
  assert.deepEqual(ports[0].packet, { type: "cancel", id: ports[0].sent[0].id });
  assert.ok(!ports[0].closed);
});

test("limit concurrency and clean up on close, site disable, disconnect and timeout", async () => {
  const { send, chrome, ports, timers } = setup();
  const start = id => send(ask, { ...frame, tab: { id, url: "https://site" + id + ".example" } });
  const results = [1, 2, 3].map(start);
  assert.equal((await start(4)).ok, false);
  await tick();
  assert.equal(ports.length, 1);
  assert.equal(ports[0].sent.length, 3);
  assert.equal(new Set(ports[0].sent.map(p => p.id)).size, 3);
  chrome.tabs.onRemoved.emit(1);
  chrome.storage.onChanged.emit({ disabledSites: { newValue: ["site2.example"] } }, "local");
  assert.deepEqual([...timers.values()], [100000]);
  timers.keys().next().value();
  const [closed, disabled, timedOut] = await Promise.all(results);
  assert.match(closed.error, /取消/);
  assert.match(disabled.error, /取消/);
  assert.match(timedOut.error, /超时/);
  const retry = start(4);
  await tick();
  chrome.runtime.lastError = { message: "Specified native messaging host not found." };
  ports.at(-1).onDisconnect.emit();
  assert.match((await retry).error, /安装/);
  assert.ok(ports.every(port => port.closed));
  assert.equal(timers.size, 0);
});

test("multiplex across tabs and discard late replies without crossing translations", async () => {
  const { send, ports, timers } = setup();
  const one = send(ask);
  const two = send(ask, { ...frame, tab: { ...frame.tab, id: 2 } });
  const three = send({ ...ask, requestId: "third-message" });
  await tick();
  const [port] = ports;
  const [a, b, c] = port.sent;
  await send(cancel);
  assert.match((await one).error, /取消/);
  port.reply({ ...translated, translation: "late" }, a);
  port.reply({ ...translated, translation: "third" }, c);
  port.reply({ ...translated, translation: "second" }, b);
  assert.equal((await two).translation, "second");
  assert.equal((await three).translation, "third");
  assert.equal(timers.size, 0);
  assert.ok(!port.closed);
});

test("a timeout cancels only its job while other jobs remain active", async () => {
  const { send, ports, timers } = setup();
  const one = send(ask);
  const two = send({ ...ask, requestId: "other-request" });
  await tick();
  const [port] = ports;
  const [a, b] = port.sent;
  timers.keys().next().value();
  assert.match((await one).error, /超时/);
  assert.deepEqual(port.packet, { type: "cancel", id: a.id });
  port.reply(translated, b);
  assert.deepEqual(await two, translated);
  assert.equal(timers.size, 0);
  assert.ok(!port.closed);
});

test("disconnect fails outstanding jobs without replay and next request reconnects", async () => {
  const { send, ports, timers } = setup();
  const one = send(ask);
  const two = send({ ...ask, requestId: "other-request" });
  await tick();
  const [old] = ports;
  old.onDisconnect.emit();
  for (const reply of await Promise.all([one, two])) assert.match(reply.error, /退出/);
  assert.equal(ports.length, 1);
  assert.equal(timers.size, 0);
  const retry = send(ask);
  await tick();
  assert.equal(ports.length, 2);
  old.onMessage.emit({ ok: false });
  old.onDisconnect.emit();
  ports[1].reply(translated);
  assert.deepEqual(await retry, translated);
  assert.equal(ports[1].sent.length, 1);
});

test("old native host without request IDs prompts upgrade", async () => {
  const { send, ports } = setup();
  const result = send({ type: "models" }, popup);
  ports[0].onMessage.emit({ ok: true });
  assert.match((await result).error, /更新/);
  assert.ok(ports[0].closed);
});

test("only the popup can list models, requests coalesce, catalog order and names are preserved", async () => {
  const { send, ports } = setup();
  const packet = { type: "models" };
  assert.equal((await send(packet)).ok, false);
  assert.equal((await send(packet, { ...popup, id: "spoofed" })).ok, false);
  assert.equal(ports.length, 0);
  const one = send(packet, popup), two = send(packet, popup);
  const [port] = ports;
  assert.equal(port.sent.length, 1);
  assert.equal(port.packet.type, "models");
  const models = [{ id: "z", displayName: "Zed" }, { id: "a", displayName: "Model A" }];
  const catalog = { ok: true, models, defaultModel: "a" };
  port.reply({ ...catalog, detail: "ignored" });
  assert.deepEqual(await one, catalog);
  assert.deepEqual(await two, catalog);
  for (const invalid of [{ models: [] }, { models: [null] }, { defaultModel: "missing" },
    { models: [models[1], models[1]] }]) {
    const retry = send(packet, popup);
    port.reply({ ...catalog, ...invalid });
    assert.equal((await retry).ok, false);
  }
});

test("apply the local model on each translation and relay unavailable model errors", async () => {
  const settings = { model: "alpha" };
  const { send, ports } = setup(settings);
  const result = send({ ...ask, model: "forged" });
  await tick();
  const [port] = ports;
  assert.equal(port.packet.model, "alpha");
  port.reply(translated);
  assert.deepEqual(await result, translated);
  settings.model = "beta";
  const next = send(ask);
  await tick();
  assert.equal(ports.length, 1);
  assert.equal(port.packet.model, "beta");
  port.reply({ ok: false, error: "请重新选择模型。" });
  assert.match((await next).error, /重新选择模型/);
  settings.model = 42;
  assert.equal((await send(ask)).ok, false);
  assert.equal(port.sent.length, 2);
});
