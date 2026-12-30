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

function setup(settings = {}, session = {}, incognito = false) {
  const ports = [], injections = [], messages = [], timers = new Map();
  const chrome = {
    extension: { inIncognitoContext: incognito },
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
      session: {
        async get(key) { return { [key]: structuredClone(session[key]) }; },
        async set(record) { Object.assign(session, structuredClone(record)); },
        async remove(key) { delete session[key]; },
      },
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
  const manual = (op, props = {}) => send({ type: "manual:" + op, ...props }, popup);
  return { send, chrome, ports, timers, injections, messages, session, manual };
}

const draft = { text: "明天见。", target: "auto" };
const answer = { ok: true, target: "en", translation: "See you tomorrow.", note: "" };

test("the action shortcut opens the toolbar and clipboard access is optional", () => {
  const commands = manifest.commands;
  assert.deepEqual(commands._execute_action.suggested_key,
    { default: "Ctrl+Shift+E", mac: "Command+Shift+E" });
  assert.equal(commands["translate-selection"].suggested_key.mac, "Command+Shift+Y");
  assert.equal(manifest.incognito, "split");
  assert.ok(!manifest.permissions.includes("clipboardRead"));
  assert.deepEqual(manifest.optional_permissions, ["clipboardRead"]);
});

test("only the extension popup can see or change the draft or submit manual jobs", async () => {
  const { send, manual, ports, session } = setup();
  for (const op of ["get", "submit", "cancel", "save", "clear"]) {
    for (const sender of [frame, { ...popup, id: "another" }, { ...popup, url: popup.url + ".fake" }]) {
      assert.equal((await send({ type: "manual:" + op, ...draft }, sender)).ok, false);
    }
  }
  assert.deepEqual(session, {});
  assert.deepEqual((await manual("get")).state, { text: "", target: "auto", status: "idle" });
  assert.equal(ports.length, 0);
  const web = send({ ...ask, manual: true });
  await tick();
  assert.equal(ports[0].packet.manual, undefined);
  ports[0].reply(translated);
  await web;
});

test("draft changes are ordered, session-only, and never start a translation", async () => {
  const prefs = { model: "alpha" };
  const { manual, session, ports } = setup(prefs);
  const edits = ["A", "A ", "A line.\n第二行。"].map(text => manual("save", { text, target: "zh" }));
  await Promise.all(edits);
  const saved = { text: "A line.\n第二行。", target: "zh", status: "idle" };
  assert.deepEqual(session.manual, saved);
  assert.deepEqual((await setup(prefs, session).manual("get")).state, saved);
  assert.deepEqual(prefs, { model: "alpha" });
  const privateWorker = setup(prefs, session, true);
  assert.equal((await privateWorker.manual("get")).state.text, "");
  await privateWorker.manual("save", draft);
  assert.equal(session.manualPrivate.text, draft.text);
  assert.deepEqual((await manual("get")).state, saved);
  await manual("clear");
  assert.deepEqual(session.manual, { text: "", target: "zh", status: "idle" });
  assert.equal(session.manualPrivate.text, draft.text);
  assert.equal(ports.length, 0);
});

test("clear drops all translation data and keeps just the selected direction across worker restarts", async () => {
  for (const target of ["auto", "zh", "en"]) {
    const session = { manual: {
      text: "test", target, status: "done", language: "zh", translation: "测试", note: "note", id: "old",
    } };
    const { manual, ports } = setup({}, session);
    const expected = { text: "", target, status: "idle" };
    assert.deepEqual(await manual("clear", { target }), { ok: true, state: expected });
    assert.deepEqual(session, target === "auto" ? {} : { manual: expected });
    assert.deepEqual((await setup({}, session).manual("get")).state, expected);
    assert.equal(ports.length, 0);
  }
});

test("clear uses the visible direction even if the latest draft could not be saved", async () => {
  const { manual, session } = setup();
  await manual("save", draft);
  assert.equal((await manual("save", { target: "en", text: "a".repeat(65537) })).ok, false);
  assert.equal((await manual("clear", { target: "other" })).ok, false);
  assert.equal(session.manual.text, draft.text);
  await manual("clear", { target: "en" });
  assert.deepEqual(session.manual, { text: "", target: "en", status: "idle" });
});

test("a pending manual job outlives the popup, ignores site settings and resumes without replay", async () => {
  const { manual, ports, chrome, session } = setup({ model: "alpha", enabled: false });
  const submitted = await manual("submit", { ...draft, model: "forged" });
  assert.equal(submitted.state.status, "pending");
  assert.equal(session.manual.id, submitted.state.id);
  const [port] = ports;
  assert.deepEqual(port.packet, { id: port.packet.id, type: "translate", manual: true,
    text: draft.text, model: "alpha" });
  assert.equal((await manual("submit", draft)).ok, false);
  assert.equal((await manual("save", draft)).ok, false);
  chrome.tabs.onRemoved.emit(2);
  chrome.storage.onChanged.emit({ enabled: { newValue: false } }, "local");
  assert.deepEqual(await manual("get"), submitted);
  port.reply(answer);
  await tick();
  const done = { ...submitted.state, status: "done", translation: answer.translation, note: "", language: "en" };
  assert.deepEqual(session.manual, done);
  assert.deepEqual((await manual("get")).state, done);
  assert.equal(port.sent.length, 1);
  await manual("save", { text: "Next", target: "zh" });
  assert.deepEqual(session.manual, { text: "Next", target: "zh", status: "idle" });
});

test("stopping or clearing rejects late replies and never cancels concurrent webpage jobs", async () => {
  const { manual, send, ports, session } = setup();
  const web = send(ask);
  await tick();
  await manual("submit", draft);
  const [port] = ports;
  const [page, first] = port.sent;
  assert.deepEqual((await manual("cancel")).state, { ...draft, status: "idle" });
  assert.deepEqual(port.packet, { type: "cancel", id: first.id });
  await manual("submit", { ...draft, target: "zh" });
  const second = port.packet;
  assert.equal(second.target, "zh");
  await manual("clear");
  assert.deepEqual(port.packet, { type: "cancel", id: second.id });
  port.reply(answer, first);
  port.reply({ ...translated, target: "zh" }, second);
  port.reply(translated, page);
  assert.deepEqual(await web, translated);
  await tick();
  assert.deepEqual(session, { manual: { text: "", target: "zh", status: "idle" } });
});

test("manual validation bounds local drafts, translation and invalid settings", async () => {
  const { manual, ports } = setup();
  for (const bad of [{text: ""}, {text: "\u0000"}, {text: null}, {text: 1},
    {text: "🌈".repeat(3001)}, {target: "other"}, {target: []}]) {
    assert.equal((await manual("submit", { ...draft, ...bad })).ok, false);
  }
  assert.equal((await manual("save", { ...draft, text: "a".repeat(6001) })).ok, true);
  assert.equal((await manual("save", { ...draft, text: "a".repeat(65537) })).ok, false);
  assert.equal((await setup({ model: 4 }).manual("submit", draft)).ok, false);
  assert.equal(ports.length, 0);
});

test("failed session writes do not submit text or block future requests", async () => {
  const { manual, ports, session, chrome } = setup();
  const set = chrome.storage.session.set;
  chrome.storage.session.set = async () => { throw new Error("storage failed"); };
  assert.equal((await manual("submit", draft)).ok, false);
  assert.equal(ports.length, 0);
  chrome.storage.session.set = set;
  assert.equal((await manual("submit", draft)).state.status, "pending");
  ports[0].reply(answer);
  await tick();
  assert.equal(session.manual.status, "done");
});

test("clear wins if the reply arrives partway through removing a pending draft", async () => {
  const { manual, ports, chrome, session } = setup();
  await manual("submit", draft);
  const remove = chrome.storage.session.remove;
  let resume;
  chrome.storage.session.remove = async key => {
    await new Promise(resolve => { resume = resolve; });
    await remove(key);
  };
  const clearing = manual("clear");
  await tick();
  ports[0].reply(answer);
  await tick();
  resume();
  await clearing;
  await tick();
  assert.deepEqual(session, {});
});

test("manual translation shares the three-job cap and timeout with webpage translations", async () => {
  const { manual, send, ports, timers } = setup();
  await manual("submit", draft);
  const frameJob = n => send({ ...ask, requestId: "request-" + n });
  const results = [frameJob(1), frameJob(2)];
  assert.match((await frameJob(3)).error, /多段/);
  await tick();
  const [port] = ports;
  const [job, a, b] = port.sent;
  timers.keys().next().value();
  assert.deepEqual(port.packet, { type: "cancel", id: job.id });
  port.reply(translated, a);
  port.reply(translated, b);
  assert.deepEqual(await Promise.all(results), [translated, translated]);
  await tick();
  assert.match((await manual("get")).state.error, /超时/);
});

test("interrupted, disconnected and wrong-direction requests allow explicit retries", async () => {
  const { manual, ports, session } = setup({}, { manual: { ...draft, status: "pending", id: "old" } });
  assert.match((await manual("get")).state.error, /中断/);
  assert.equal(ports.length, 0);
  await manual("submit", { ...draft, target: "zh" });
  ports[0].reply(answer);
  await tick();
  assert.match(session.manual.error, /方向/);
  await manual("submit", draft);
  ports[0].onDisconnect.emit();
  await tick();
  assert.equal(session.manual.status, "error");
  assert.deepEqual(session.manual.text, draft.text);
  await manual("submit", draft);
  ports[1].reply(answer);
  await tick();
  assert.equal(session.manual.status, "done");
});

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
