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
  attributes = {};
  style = { setProperty(key, value) { this[key] = value; } };
  closest() { return this.input; }
  matches() { return this.iframe; }
  setAttribute(name, value) { this.attributes[name] = value; }
  focus() { this.focused = true; }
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
  assert.equal(b.find('target'), undefined);
  assert.equal(b.find('retarget'), undefined);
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

test('sensitive fields, disabled sites, non-text and oversize selections stay local', async () => {
  const b = browser();
  b.selection.text = '个人资料';
  b.active.input = true;
  await b.shortcut();
  b.active.input = false;
  b.active.isContentEditable = true;
  b.selection.text = '私密信息 private';
  await b.shortcut();
  b.active.isContentEditable = false;
  b.dom.designMode = 'on';
  await b.shortcut();
  b.dom.designMode = 'off';
  for (const text of ['   ', '1234 ０１２３', '?!…，。《》', '🥳❤️✨', '123😎！？']) {
    b.selection.text = text;
    await b.select();
    await b.shortcut();
    assert.equal(b.host, undefined);
  }
  b.selection.text = '普通中文';
  b.prefs.disabledSites = ['example.com'];
  await b.select();
  assert.equal(b.host, undefined);
  b.prefs.disabledSites = [];
  b.change();
  b.selection.text = '𠮷'.repeat(3000) + 'a';
  await b.shortcut();
  assert.match(b.find('error').textContent, /6000/);
  assert.equal(b.messages.length, 0);
});

test('offer a local direction hint for Chinese, English and mixed selections', async () => {
  const b = browser();
  for (const [label, texts] of [
    ['翻译成中文', ['Reading 123', 'ＡＢＣａｂｃ！']],
    ['翻译成英文', ['中文', '選擇語言', '𠮷', '〇', '\u3400', '\u{30000}']],
    ['自动判断中英翻译方向', ['这是 OpenAI 的文档。', 'Check the 说明 below.', '𠮷Ａ']],
  ]) {
    for (const text of texts) {
      b.selection.text = text;
      await b.select();
      const trigger = b.find('trigger');
      assert.equal(trigger.title, label);
      assert.equal(trigger.attributes['aria-label'], label);
      assert.equal(trigger.children[0], '译');
    }
  }
  assert.equal(b.messages.length, 0);
});

test('single-language selections preserve the original text and never offer a direction override', async () => {
  for (const [text, target, translation, lang, heading] of [
    ['讀書', 'en', 'Read', 'en', '译为英文'],
    ['Ｒｅａｄ', 'zh', '读', 'zh-CN', '译为中文'],
  ]) {
    const b = browser();
    b.selection.text = text;
    await b.shortcut();
    assert.equal(b.messages.length, 1);
    assert.equal(b.messages[0].text, text);
    assert.deepEqual(Object.keys(b.messages[0]).sort(), ['requestId', 'text', 'type']);
    b.pending.shift()({ ok: true, translation, target });
    await settle();
    assert.equal(b.find('result').lang, lang);
    assert.equal(b.find('target').textContent, heading);
    assert.equal(b.find('retarget'), undefined);
    assert.ok(b.find('copy'));
    b.find('retry').fire('click');
    assert.equal('target' in b.messages[1], false);
  }
});

test('mixed text defaults to automatic, supports explicit corrections, retry and cancellation', async () => {
  const b = browser();
  const text = '用 Chrome 阅读 README。';
  b.selection.text = text;
  await b.select();
  b.find('trigger').fire('click');
  assert.deepEqual(Object.keys(b.messages[0]).sort(), ['requestId', 'text', 'type']);
  assert.equal(b.messages[0].text, text);
  b.pending.shift()({ ok: true, target: 'zh', translation: '用 Chrome 阅读说明文档。' });
  await settle();
  const change = b.find('retarget');
  assert.equal(change.title, '改译成英文');
  assert.equal(change.attributes['aria-label'], '改译成英文');
  change.fire('click', { isTrusted: false });
  assert.equal(b.messages.length, 1);
  change.fire('click', { detail: 0 });
  assert.ok(b.find('close').focused);
  assert.equal(b.messages[1].target, 'en');
  assert.equal(b.messages[1].text, text);
  assert.notEqual(b.messages[0].requestId, b.messages[1].requestId);
  b.pending.shift()({ ok: false, error: '稍后重试' });
  await settle();
  assert.equal(b.find('error').textContent, '稍后重试');
  b.find('retry').fire('click');
  assert.equal(b.messages[2].target, 'en');
  assert.equal(b.messages[2].text, text);
  b.pending.shift()({ ok: true, target: 'en', translation: 'Read the README in Chrome.' });
  await settle();
  assert.equal(b.find('result').lang, 'en');
  assert.equal(b.find('target').textContent, '译为英文');
  assert.equal(b.find('retarget').textContent, '改译成中文');
  b.find('retarget').fire('click');
  assert.equal(b.messages[3].target, 'zh');
  assert.equal(b.messages[3].text, text);
  b.dom.fire('keydown', { key: 'Escape' });
  assert.equal(b.messages[4].type, 'cancel');
  assert.equal(b.messages[4].requestId, b.messages[3].requestId);
  await b.shortcut();
  assert.equal(b.messages[5].text, text);
  assert.equal('target' in b.messages[5], false);
  b.pending.shift()({ ok: true, target: 'zh', translation: '过时的结果' });
  await settle();
  assert.ok(b.find('waiting'));
});

test('mixed results without a known target still show plain text without directional controls', async () => {
  const b = browser();
  b.selection.text = 'a 中文';
  await b.shortcut();
  for (const target of [undefined, 'other']) {
    b.pending.shift()({ ok: true, translation: '译文', target });
    await settle();
    assert.equal(b.find('result').textContent, '译文');
    assert.equal(b.find('target'), undefined);
    assert.equal(b.find('retarget'), undefined);
    b.find('retry').fire('click');
    assert.equal('target' in b.messages.at(-1), false);
  }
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
