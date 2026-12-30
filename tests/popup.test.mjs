import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const read = name => readFileSync(new URL("../extension/" + name, import.meta.url), "utf8");
const markup = read("popup.html");
const code = read("popup.js");
const catalog = {
  ok: true, defaultModel: "alpha",
  models: [{ id: "zeta", displayName: "Zeta (new)" }, { id: "alpha", displayName: "Alpha" }],
};

class Control {
  listeners = {};
  children = [];
  dataset = {};
  value = "";
  selectionStart = 0;
  selectionEnd = 0;
  addEventListener(type, callback) { this.listeners[type] = callback; }
  fire(type, event) { return this.listeners[type]({ target: this, preventDefault() {}, ...event }); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(key, value) { this[key] = value; }
  focus() { this.focused = true; }
  setRangeText(text, start, end) {
    this.value = this.value.slice(0, start) + text + this.value.slice(end);
    this.selectionEnd = this.selectionStart = start + text.length;
  }
}

async function popup(prefs = {}, reply = catalog, options = {}) {
  const elements = {};
  for (const [, id, attributes] of markup.matchAll(/<[^>]*?\bid="([\w-]+)"([^>]*)>/g)) {
    const c = elements[id] = new Control();
    c.value = attributes.match(/value="([^"]*)"/)?.[1] || "";
    c.title = attributes.match(/title="([^"]*)"/)?.[1] || "";
    for (const key of ["checked", "disabled", "hidden"]) c[key] = attributes.includes(key);
  }
  const requests = [], writes = [];
  const session = options.session || {};
  const key = options.private ? "manualPrivate" : "manual";
  const clipboard = [], opened = [];
  const navigator = {
    platform: options.platform || "MacIntel",
    clipboard: {
      async readText() { clipboard.push("read"); return options.pasteText; },
      async writeText(text) { clipboard.push(text); },
    },
  };
  const window = { getSelection: () => ({ selectAllChildren: el => { el.selected = true; } }) };
  let notify, seq = 0;
  const empty = () => ({ text: "", target: "auto", status: "idle" });
  function update(state, areaKey = key) {
    session[areaKey] = state;
    notify({ [areaKey]: { newValue: state } }, "session");
    return { ok: true, state: state || empty() };
  }
  const chrome = {
    extension: { inIncognitoContext: options.private },
    permissions: {
      async request(spec) {
        clipboard.push(structuredClone(spec));
        return !!options.granted;
      },
    },
    storage: {
      local: {
        get: async defaults => ({ ...defaults, ...prefs }),
        async set(record) {
          writes.push(structuredClone(record));
          Object.assign(prefs, record);
          notify(Object.fromEntries(Object.entries(record).map(([k, newValue]) => [k, { newValue }])), "local");
        },
      },
      onChanged: { addListener(fn) { notify = fn; } },
    },
    commands: { getAll: async () => options.commands ?? [] },
    tabs: {
      query: async () => [{ url: "https://news.example/" }],
      create: async info => opened.push(info.url),
    },
    runtime: {
      async sendMessage(packet) {
        requests.push(structuredClone(packet));
        const { text, target, type } = packet;
        if (options.intercept?.[type]) return options.intercept[type](packet, update);
        switch (type) {
          case "models": return reply;
          case "manual:get": return { ok: true, state: session[key] ?? empty() };
          case "manual:save": return update({ text, target, status: "idle" });
          case "manual:submit": return update({ text, target, status: "pending", id: String(++seq) });
          case "manual:cancel": return update({ text: session[key].text, target: session[key].target, status: "idle" });
          case "manual:clear": return update(target === "auto" ? undefined : { ...empty(), target });
          default: throw new Error("unknown command");
        }
      },
    },
  };
  const document = {
    getElementById: id => elements[id],
    createElement: () => new Control(),
  };
  runInNewContext(code, { document, chrome, URL, navigator, window });
  await tick();
  return {
    ...elements, chrome, prefs, writes, requests, clipboard, navigator, opened, update, session,
    type(text) {
      elements.source.value = text;
      return elements.source.fire("input");
    },
    choose(id) {
      for (const target of ["en", "zh", "auto"]) elements[target].checked = target === id;
      return elements[id].fire("change");
    },
    finish(body) {
      return update({ ...session[key], status: "done", language: "zh", translation: "你好", ...body });
    },
    async refresh(next) {
      reply = next;
      await elements.retry.fire("click");
    },
  };
}

test("display native catalog verbatim, select server default, and persist user choices locally", async () => {
  assert.match(markup, /<select id="model"/);
  const ui = await popup();
  assert.deepEqual(ui.requests, [{ type: "manual:get" }, { type: "models" }]);
  assert.equal(ui.status.dataset.state, "ready");
  assert.equal(ui.model.disabled, false);
  assert.equal(ui.model.hidden, false);
  assert.deepEqual(ui.model.children.map(c => [c.value, c.textContent]), [["zeta", "Zeta (new)"], ["alpha", "Alpha"]]);
  assert.equal(ui.model.value, "alpha");
  assert.equal(ui.writes.length, 0);
  ui.model.value = "zeta";
  await ui.model.fire("change");
  assert.deepEqual(ui.writes, [{ model: "zeta" }]);
  assert.equal((await popup(ui.prefs)).model.value, "zeta");
  assert.equal(ui.model.title, "Zeta (new)");
});

test("a removed model requires a new selection and changing site settings preserves the warning", async () => {
  const ui = await popup({ model: "retired" });
  assert.equal(ui.model.value, "");
  assert.equal(ui.model.disabled, false);
  assert.match(ui["model-error"].textContent, /重新选择/);
  ui.site.checked = false;
  await ui.site.fire("change");
  assert.deepEqual(ui.writes, [{ disabledSites: ["news.example"] }]);
  assert.equal(ui["model-error"].hidden, false);
  ui.model.value = "alpha";
  await ui.model.fire("change");
  assert.equal(ui["model-error"].hidden, true);
  assert.equal(ui.prefs.model, "alpha");
});

test("an unavailable helper leaves site controls usable and refresh replaces the catalog", async () => {
  const ui = await popup({}, { ok: false, error: "登录已过期" });
  assert.equal(ui.status.dataset.state, "error");
  assert.equal(ui["connection-error"].textContent, "登录已过期");
  assert.ok(ui.model.disabled);
  assert.equal(ui.enabled.disabled, false);
  assert.equal(ui.site.disabled, false);
  await ui.refresh(catalog);
  assert.equal(ui.status.dataset.state, "ready");
  assert.equal(ui["connection-error"].hidden, true);
  const fresh = { id: "fresh", displayName: "A <new> model" };
  await ui.refresh({ ok: true, models: [fresh], defaultModel: "fresh" });
  assert.equal(ui.model.children.length, 1);
  assert.equal(ui.model.children[0].textContent, fresh.displayName);
  assert.equal(ui.model.value, "fresh");
});

test("a 1.1 worker after an in-place upgrade prompts a reload instead of a login", async () => {
  const ui = await popup({}, { ok: false, error: "当前页面不支持翻译。" });
  assert.match(ui.status.textContent, /重新加载/);
  assert.match(ui["connection-error"].textContent, /扩展程序页/);
  assert.equal(ui.model.disabled, true);
  assert.equal(ui.retry.disabled, false);
  assert.equal(ui.writes.length, 0);
  await ui.refresh(catalog);
  assert.equal(ui.status.dataset.state, "ready");
  assert.equal(ui["connection-error"].hidden, true);
});

test("a storage failure restores the original choice and allows a retry", async () => {
  const ui = await popup({ model: "zeta" });
  ui.chrome.storage.local.set = async () => { throw new Error("failed"); };
  ui.model.value = "alpha";
  await ui.model.fire("change");
  assert.equal(ui.model.value, "zeta");
  assert.equal(ui.model.disabled, false);
  assert.equal(ui.retry.disabled, false);
  assert.match(ui["model-error"].textContent, /未能保存/);
});

test("open on the editor and surface both keyboard shortcuts in settings", async () => {
  const commands = [
    { name: "_execute_action", shortcut: "⌘⇧E" },
    { name: "translate-selection", shortcut: "Ctrl+Shift+Y" },
  ];
  const ui = await popup({}, catalog, { commands });
  assert.ok(ui.source.focused);
  assert.ok(ui.translate.disabled);
  assert.equal(ui.home.hidden, false);
  ui["settings-button"].fire("click");
  assert.ok(ui.home.hidden);
  assert.equal(ui.settings.hidden, false);
  assert.deepEqual(ui["action-keys"].children.map(k => k.textContent), ["⌘", "⇧", "E"]);
  assert.deepEqual(ui.keys.children.map(k => k.textContent), ["Ctrl", "Shift", "Y"]);
  await ui["action-keys"].fire("click");
  assert.deepEqual(ui.opened, ["chrome://extensions/shortcuts"]);
  ui.back.fire("click");
  assert.ok(ui.settings.hidden);
  assert.match(markup, /id="action-keys"[^>]*>未分配/);
  assert.match(markup, /id="keys"[^>]*>未分配/);
  assert.deepEqual(ui.clipboard, []);
});

test("typing, directions and native paste save a session draft without submitting or using local storage", async () => {
  const session = {};
  const ui = await popup({ enabled: false }, catalog, { session });
  ui.source.fire("keydown", { key: "v", metaKey: true });
  await ui.type("  First line\n中文  ");
  await ui.choose("en");
  assert.deepEqual(ui.requests.slice(2), [
    { type: "manual:save", text: "  First line\n中文  ", target: "auto" },
    { type: "manual:save", text: "  First line\n中文  ", target: "en" },
  ]);
  assert.equal(ui.translate.disabled, false);
  assert.deepEqual(ui.writes, []);
  assert.deepEqual(ui.clipboard, []);
  const restored = await popup({}, catalog, { session });
  assert.equal(restored.source.value, "  First line\n中文  ");
  assert.ok(restored.en.checked);
  assert.equal(restored.output.hidden, true);
});

test("plain Enter stays native, composition and repeats do not trigger, Ctrl/Cmd+Enter submits once", async () => {
  for (const modifier of ["metaKey", "ctrlKey"]) {
    const ui = await popup();
    await ui.type("hello");
    let prevented = 0;
    const key = attrs => ui.source.fire("keydown", { key: "Enter", preventDefault() { prevented++; }, ...attrs });
    key();
    key({ [modifier]: true, isComposing: true });
    key({ [modifier]: true, keyCode: 229 });
    ui.source.fire("compositionstart");
    key({ [modifier]: true });
    ui.source.fire("compositionend");
    assert.equal(prevented, 0);
    key({ [modifier]: true, repeat: true });
    assert.equal(ui.requests.at(-1).type, "manual:save");
    key({ [modifier]: true });
    key({ [modifier]: true });
    await tick();
    assert.deepEqual(ui.requests.filter(r => r.type === "manual:submit"), [
      { type: "manual:submit", text: "hello", target: "auto" },
    ]);
    assert.ok(ui.source.readOnly && ui.direction.disabled && ui.model.disabled && ui.paste.disabled);
    assert.equal(ui.stop.hidden, false);
    assert.equal(ui.progress.hidden, false);
  }
});

test("reopen while pending, display and copy plain text, resubmit and stop without losing text", async () => {
  const session = {};
  const first = await popup({}, catalog, { session });
  await first.type("长城");
  await first.choose("en");
  await first.translate.fire("click");
  const ui = await popup({}, catalog, { session });
  assert.equal(ui.source.value, "长城");
  assert.equal(ui.stop.hidden, false);
  ui.finish({ translation: "<img src=x> Great Wall", language: "en", note: "注释" });
  assert.equal(ui.output.hidden, false);
  assert.equal(ui.result.textContent, "<img src=x> Great Wall");
  assert.equal(ui.result.lang, "en");
  assert.equal(ui.note.textContent, "注释");
  assert.equal(ui["submit-label"].textContent, "重新翻译");
  await ui.copy.fire("click");
  assert.deepEqual(ui.clipboard, ["<img src=x> Great Wall"]);
  assert.equal(ui["copy-label"].textContent, "已复制");
  await ui.translate.fire("click");
  assert.ok(ui.output.hidden);
  assert.deepEqual(ui.requests.at(-1), { type: "manual:submit", text: "长城", target: "en" });
  await ui.stop.fire("click");
  assert.deepEqual(ui.requests.at(-1), { type: "manual:cancel" });
  assert.equal(ui.source.value, "长城");
  assert.equal(ui.source.readOnly, false);
  assert.ok(ui.en.checked);
  assert.ok(ui.progress.hidden && ui.output.hidden);
});

test("clear is disabled without content in every direction, including after deleting the last character", async () => {
  const ui = await popup();
  assert.ok(ui.clear.disabled);
  for (const target of ["zh", "en", "auto"]) {
    await ui.choose(target);
    assert.ok(ui.clear.disabled, target);
    await ui.type("A");
    assert.equal(ui.clear.disabled, false);
    await ui.type("");
    assert.ok(ui.clear.disabled && ui[target].checked);
  }
});

test("clearing a result keeps the direction immediately and on reopen, without keeping text or notes", async () => {
  for (const target of ["auto", "zh", "en"]) {
    const session = {};
    const ui = await popup({}, catalog, { session });
    await ui.choose(target);
    await ui.type("mixed 中文");
    await ui.translate.fire("click");
    ui.finish({ language: target === "en" ? "en" : "zh", note: "注释" });
    assert.ok(!ui.clear.disabled && !ui.output.hidden);
    const clearing = ui.clear.fire("click");
    assert.ok(ui[target].checked && ui.clear.disabled);
    assert.equal(ui.source.value, "");
    await clearing;
    assert.deepEqual(ui.requests.at(-1), { type: "manual:clear", target });
    const restored = await popup({}, catalog, { session });
    for (const panel of [ui, restored]) {
      assert.ok(panel[target].checked && panel.clear.disabled && panel.output.hidden);
      assert.equal(panel.source.value, "");
      assert.equal(panel.result.textContent, "");
      assert.equal(panel.note.textContent, "");
    }
  }
});

test("clear preserves the pending direction and discards late responses", async () => {
  const session = {};
  const ui = await popup({}, catalog, { session });
  await ui.type("mixed 中文");
  await ui.choose("zh");
  await ui.translate.fire("click");
  const old = session.manual;
  assert.equal(ui.clear.disabled, false);
  const clearing = ui.clear.fire("click");
  assert.ok(ui.zh.checked && ui.clear.disabled);
  await clearing;
  assert.equal(ui.source.value, "");
  assert.ok(ui.zh.checked && ui.output.hidden && ui.progress.hidden);
  assert.deepEqual(ui.requests.at(-1), { type: "manual:clear", target: "zh" });
  const restored = await popup({}, catalog, { session });
  assert.equal(restored.source.value, "");
  assert.ok(restored.zh.checked && restored.clear.disabled);
  ui.update({ ...old, status: "done", language: "zh", translation: "旧的" });
  assert.ok(ui.output.hidden && ui.zh.checked && ui.clear.disabled);
  assert.equal(ui.source.value, "");
});

test("an older worker resetting the direction on clear gets an empty draft with the chosen direction", async () => {
  const session = {};
  const intercept = { "manual:clear": (_, update) => update(undefined) };
  const ui = await popup({}, catalog, { session, intercept });
  await ui.choose("en");
  await ui.type("中文");
  await ui.clear.fire("click");
  assert.deepEqual(ui.requests.slice(-2), [
    { type: "manual:clear", target: "en" },
    { type: "manual:save", text: "", target: "en" },
  ]);
  const restored = await popup({}, catalog, { session });
  assert.ok(ui.en.checked && restored.en.checked && restored.clear.disabled);
  assert.equal(restored.source.value, "");
});

test("regular and private session updates stay isolated and a completed translation restores on open", async () => {
  const session = {
    manual: { text: "public", target: "auto", status: "done", language: "zh", translation: "公开" },
    manualPrivate: { text: "private", target: "auto", status: "pending", id: "private-request" },
  };
  const regular = await popup({}, catalog, { session });
  const hidden = await popup({}, catalog, { session, private: true });
  assert.equal(regular.result.textContent, "公开");
  assert.equal(regular.result.lang, "zh-CN");
  assert.equal(hidden.source.value, "private");
  assert.ok(hidden.output.hidden);
  hidden.update(undefined, "manual");
  assert.equal(hidden.source.value, "private");
  hidden.finish({ translation: "私人" });
  assert.equal(hidden.result.textContent, "私人");
  hidden.update(undefined, "manualPrivate");
  assert.equal(hidden.source.value, "");
  assert.ok(hidden.output.hidden);
});

test("button requests clipboard permission only on click and inserts without truncating", async () => {
  const ui = await popup({}, catalog, { granted: true, pasteText: "🙂".repeat(3000) });
  assert.match(markup, /<textarea[^>]+autofocus/);
  assert.doesNotMatch(markup, /maxlength/i);
  await ui.type("abc");
  ui.source.selectionStart = 1;
  ui.source.selectionEnd = 2;
  assert.deepEqual(ui.clipboard, []);
  await ui.paste.fire("click");
  assert.deepEqual(ui.clipboard, [{ permissions: ["clipboardRead"] }, "read"]);
  assert.equal(ui.source.value, "a" + "🙂".repeat(3000) + "c");
  assert.equal(ui.count.textContent, "6002 / 6000");
  assert.ok(ui.translate.disabled);
  assert.equal(ui["limit-error"].hidden, false);
  assert.equal(ui.requests.at(-1).type, "manual:save");
  await ui.type("字".repeat(6000));
  assert.equal(ui.translate.disabled, false);
  assert.ok(ui["limit-error"].hidden);
  await ui.type("   ");
  assert.ok(ui.translate.disabled);
});

test("permission rejection and clipboard read errors leave the draft intact with a native fallback", async () => {
  const ui = await popup({}, catalog, { platform: "Win32" });
  await ui.type("keep this");
  await ui.paste.fire("click");
  assert.deepEqual(ui.clipboard, [{ permissions: ["clipboardRead"] }]);
  assert.match(ui["manual-error"].textContent, /Ctrl\+V/);
  assert.equal(ui.source.value, "keep this");
  const allowed = await popup({}, catalog, { granted: true });
  allowed.navigator.clipboard.readText = async () => { throw new Error("denied"); };
  await allowed.paste.fire("click");
  assert.match(allowed["manual-error"].textContent, /⌘V/);
  assert.equal(allowed.source.value, "");
  assert.equal(allowed.paste.disabled, false);
});

test("a delayed paste cannot reinsert text after clear", async () => {
  const ui = await popup({}, catalog, { granted: true });
  await ui.type("old");
  let done;
  ui.navigator.clipboard.readText = () => new Promise(resolve => { done = resolve; });
  const paste = ui.paste.fire("click");
  await tick();
  await ui.clear.fire("click");
  done("clipboard");
  await paste;
  assert.equal(ui.source.value, "");
  assert.equal(ui.requests.at(-1).type, "manual:clear");
});

test("older saves cannot overwrite new edits; a fast completion beats the pending acknowledgement", async () => {
  let reply;
  const intercept = {
    "manual:save": async ({ text, target }, update) => {
      if (text === "old") return new Promise(resolve => { reply = resolve; });
      return update({ text, target, status: "idle" });
    },
    "manual:submit": async ({ text, target }, update) => {
      const pending = { text, target, status: "pending", id: "fast" };
      update(pending);
      update({ ...pending, status: "done", language: "zh", translation: "新" });
      return { ok: true, state: pending };
    },
  };
  const ui = await popup({}, catalog, { intercept });
  const old = ui.type("old");
  await ui.type("new");
  reply({ ok: true, state: { status: "idle", text: "old", target: "en" } });
  await old;
  assert.equal(ui.source.value, "new");
  await ui.translate.fire("click");
  assert.equal(ui.result.textContent, "新");
  assert.equal(ui.output.hidden, false);
  assert.equal(ui.progress.hidden, true);
});

test("failed saves, submissions and copy failures are visible, with a retry path", async () => {
  const intercept = {
    "manual:save": () => ({ ok: false, error: "无法暂存" }),
    "manual:submit": () => ({ ok: false, error: "稍后重试" }),
  };
  const ui = await popup({}, catalog, { intercept });
  await ui.type("New draft");
  assert.equal(ui.source.value, "New draft");
  assert.equal(ui["manual-error"].textContent, "无法暂存");
  await ui.translate.fire("click");
  assert.equal(ui["manual-error"].textContent, "稍后重试");
  assert.equal(ui.translate.disabled, false);
  delete intercept["manual:submit"];
  await ui.translate.fire("click");
  ui.finish({ status: "error", error: "服务暂不可用" });
  assert.equal(ui["manual-error"].textContent, "服务暂不可用");
  await ui.translate.fire("click");
  ui.finish();
  ui.navigator.clipboard.writeText = () => Promise.reject(new Error("denied"));
  await ui.copy.fire("click");
  assert.ok(ui.result.selected);
  assert.match(ui["manual-error"].textContent, /⌘C/);
});
