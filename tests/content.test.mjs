import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const code = readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

// Exercise the content script's message boundary and asynchronous state machine.
// Real browser layout, clipboard permissions and trusted input require a smoke test.
class FakeNode {
  nodeType = 1;
  isConnected = true;
  children = [];
  listeners = {};
  style = { setProperty(key, value) { this[key] = value; } };
  closest() { return this.input; }
  matches() { return this.iframe; }
  setAttribute() {}
  addEventListener(type, cb) { (this.listeners[type] ??= []).push(cb); }
  fire(type, args = {}) {
    for (const cb of this.listeners[type] ?? []) {
      cb({ isTrusted: true, target: this, preventDefault() {}, stopPropagation() {}, ...args });
    }
  }
  attachShadow() { return this.shadow = new FakeNode(); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  find(cls) {
    if (this.className?.split(' ').includes(cls)) return this;
    for (const child of this.children) {
      const found = child?.find?.(cls);
      if (found) return found;
    }
  }
  getBoundingClientRect() { return { width: 42, height: 32 }; }
  remove() { this.isConnected = false; }
}

function browser({ iframe = false } = {}) {
  const dom = new FakeNode(), html = new FakeNode(), active = new FakeNode();
  const messages = [], pending = [], timers = new Map();
  let id = 0, shortcut, changed;
  const selection = {
    text: 'Read me', toString() { return this.text; },
    rangeCount: 1, focusNode: active, anchorNode: active,
    getRangeAt: () => ({
      commonAncestorContainer: active,
      cloneRange() { return this; },
      getClientRects: () => [{ left: 733, top: 550, bottom: 580, right: 794, width: 61, height: 30 }],
      getBoundingClientRect() { return this.getClientRects()[0]; },
    }),
  };
  Object.assign(dom, {
    documentElement: html, activeElement: active, hasFocus: () => true,
    createElement: () => new FakeNode(), createElementNS: () => new FakeNode(),
    getSelection: () => selection,
  });
  const win = new FakeNode();
  win.top = iframe ? {} : win;
  const prefs = { enabled: true, disabledSites: [] };
  const context = createContext({
    chrome: {
      runtime: {
        id: 'unit-test',
        onMessage: { addListener: listener => { shortcut = listener; } },
        sendMessage: async msg => {
          messages.push(msg);
          if (msg.type === 'settings') return { enabled: prefs.enabled };
          if (msg.type === 'translate') return new Promise(resolve => pending.push(resolve));
          return { ok: true };
        },
      },
      storage: {
        local: { get: async () => prefs },
        onChanged: { addListener: listener => { changed = listener; } },
      },
    },
    window: win, document: dom, location: { hostname: 'example.com' },
    innerWidth: 800, innerHeight: 600, Node: { ELEMENT_NODE: 1 },
    CSSStyleSheet: class { replaceSync() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    AbortController, crypto, requestAnimationFrame() { return 1; }, cancelAnimationFrame() {},
    setTimeout(fn) { timers.set(++id, fn); return id; },
    clearTimeout(key) { timers.delete(key); },
  });
  runInContext(code, context);
  runInContext(code, context); // one-time install plus declarative injection
  return {
    win, dom, active, messages, pending, selection, prefs,
    get host() { return html.children.filter(child => child.isConnected).at(-1); },
    find(cls) { return this.host?.shadow.find(cls); },
    async select() {
      dom.fire('selectionchange');
      for (const run of [...timers.values()]) run();
      timers.clear();
      await settle();
    },
    async shortcut() { shortcut({ type: 'translate-selection' }); await settle(); },
    change() { changed({ enabled: { newValue: prefs.enabled } }, 'local'); },
  };
}

test('selection is local, untrusted clicks are ignored, and translation is plain text', async () => {
  const b = browser();
  assert.equal(b.dom.listeners.selectionchange.length, 1);
  await b.select();
  assert.equal(b.host.style.left, '750px');
  assert.equal(b.host.style.top, '510px');
  b.find('trigger').fire('click', { isTrusted: false });
  assert.equal(b.messages.length, 0);
  b.find('trigger').fire('click');
  assert.equal(b.messages[0].text, 'Read me');
  assert.match(b.messages[0].requestId, /^[a-f0-9]{32}$/);
  b.pending.shift()({ ok: true, translation: '<img src=x> 阅读', note: '注释' });
  await settle();
  assert.equal(b.find('result').textContent, '<img src=x> 阅读');
  assert.equal(b.find('extra').textContent, '注释');
  assert.ok(b.find('copy'));
  b.find('retry').fire('click');
  assert.notEqual(b.messages[1].requestId, b.messages[0].requestId);
  b.pending.shift()({ ok: false, error: '登录失败' });
  await settle();
  assert.equal(b.find('error').textContent, '登录失败');
  b.dom.fire('keydown', { key: 'Escape' });
  assert.equal(b.host, undefined);
});

test('page navigation, replacement selections and late replies', async () => {
  const b = browser();
  await b.shortcut();
  b.dom.fire('pointerdown');
  assert.equal(b.messages[1].type, 'cancel');
  assert.equal(b.messages[1].requestId, b.messages[0].requestId);
  b.selection.text = 'Next';
  b.dom.fire('pointerup');
  await b.shortcut();
  b.pending.shift()({ ok: true, translation: '旧结果' });
  await settle();
  assert.ok(b.find('waiting'));
  b.win.fire('pagehide');
  assert.equal(b.messages.at(-1).type, 'cancel');
  assert.equal(b.messages.at(-1).requestId, b.messages[2].requestId);
  assert.equal(b.host, undefined);
});

test('sensitive fields, disabled sites, non-English and oversize selections stay local', async () => {
  const b = browser();
  b.active.input = true;
  await b.shortcut();
  b.active.input = false;
  b.active.isContentEditable = true;
  await b.shortcut();
  b.active.isContentEditable = false;
  b.selection.text = '普通中文';
  await b.shortcut();
  b.selection.text = 'abc';
  b.prefs.disabledSites = ['example.com'];
  await b.select();
  assert.equal(b.host, undefined);
  b.prefs.disabledSites = [];
  b.change();
  b.selection.text = 'a'.repeat(6001);
  await b.shortcut();
  assert.match(b.find('error').textContent, /6000/);
  assert.equal(b.messages.length, 0);
});

test('only the focused child can translate, and it honors top-level settings', async () => {
  const b = browser({ iframe: true });
  b.active.iframe = true;
  await b.shortcut();
  assert.equal(b.messages.length, 0);
  b.active.iframe = false;
  b.prefs.enabled = false;
  await b.shortcut();
  assert.deepEqual(b.messages.map(msg => msg.type), ['settings']);
  b.prefs.enabled = true;
  b.change();
  await b.shortcut();
  assert.deepEqual(b.messages.map(msg => msg.type), ['settings', 'settings', 'translate']);
  b.prefs.enabled = false;
  b.change();
  assert.equal(b.messages.at(-1).type, 'cancel');
});
