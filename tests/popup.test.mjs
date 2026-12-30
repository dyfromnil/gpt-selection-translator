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
  addEventListener(type, callback) { this.listeners[type] = callback; }
  fire(type) { return this.listeners[type]({ target: this }); }
  replaceChildren(...children) { this.children = children; }
}

async function popup(prefs = {}, reply = catalog) {
  const elements = {};
  for (const [, id] of markup.matchAll(/\bid="([\w-]+)"/g)) elements[id] = new Control();
  const requests = [], writes = [];
  let notify;
  const chrome = {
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
    commands: { getAll: async () => [] },
    tabs: { query: async () => [{ url: "https://news.example/" }] },
    runtime: {
      async sendMessage(packet) {
        requests.push(structuredClone(packet));
        return reply;
      },
    },
  };
  const document = {
    getElementById: id => elements[id],
    createElement: () => new Control(),
  };
  runInNewContext(code, { document, chrome, URL });
  await tick();
  return {
    ...elements, chrome, prefs, writes, requests,
    async refresh(next) {
      reply = next;
      await elements.retry.fire("click");
    },
  };
}

test("display native catalog verbatim, select server default, and persist user choices locally", async () => {
  assert.match(markup, /<select id="model"/);
  const ui = await popup();
  assert.deepEqual(ui.requests, [{ type: "models" }]);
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
