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
          name, onMessage: event(), onDisconnect: event(),
          postMessage(packet) { this.packet = structuredClone(packet); },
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
    chrome, URL, AbortController,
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

test("only selected text crosses the native boundary, including from an iframe", async () => {
  const { send, ports, timers } = setup({ disabledSites: ["frame.example"] });
  assert.deepEqual(await send({ type: "settings" }), { enabled: true });
  const result = send({ ...ask, url: "private", extra: "ignored" });
  await tick();
  assert.equal(ports[0].name, "com.gpttranslate.nativehost");
  assert.deepEqual(ports[0].packet, { type: "translate", text: "hello" });
  ports[0].onMessage.emit({ ...translated, detail: "private" });
  assert.deepEqual(await result, translated);
  assert.ok(ports[0].closed);
  assert.equal(timers.size, 0);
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
  assert.deepEqual(ports[0].packet, check);
  const error = { ok: false, error: "请登录 Codex。" };
  ports[0].onMessage.emit(error);
  assert.deepEqual(await one, error);
  assert.deepEqual(await two, error);
  const retry = send(check, popup);
  ports[1].onMessage.emit({ ok: true });
  assert.deepEqual(await retry, { ok: true });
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
  assert.ok(!ports[0].closed);
  await send(cancel);
  assert.match((await result).error, /取消/);
  assert.ok(ports[0].closed);
});

test("limit concurrency and clean up on close, site disable, disconnect and timeout", async () => {
  const { send, chrome, ports, timers } = setup();
  const start = id => send(ask, { ...frame, tab: { id, url: "https://site" + id + ".example" } });
  const results = [1, 2, 3].map(start);
  assert.equal((await start(4)).ok, false);
  await tick();
  assert.equal(ports.length, 3);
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
