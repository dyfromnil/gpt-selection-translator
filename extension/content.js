(() => {
  'use strict';
  // Also injected into already-open tabs on installation.
  if (globalThis.__gptTranslateLoaded) return;
  globalThis.__gptTranslateLoaded = true;

  const limit = 6000;
  const margin = 8;
  const styles = `
    :host::before, :host::after { display: none !important }
    * { box-sizing: border-box }
    .ui {
      --ink: #162f2e; --sub: #546663; --muted: #637572; --line: #e3ebe9;
      --paper: #fff; --accent: #087668; --wash: #edf7f4; --hover: #f2f6f5;
      color-scheme: light; color: var(--ink); text-align: left; direction: ltr;
      font: 14px/1.55 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      -webkit-font-smoothing: antialiased; letter-spacing: normal; text-transform: none;
    }
    @media (prefers-color-scheme: dark) {
      .ui {
        --ink: #eff7f6; --sub: #bac9c7; --muted: #a4b6b2; --line: #354744;
        --paper: #1e2a29; --accent: #70dfc7; --wash: #263d39; --hover: #2d3d3b;
        color-scheme: dark;
      }
    }
    button {
      font: inherit; appearance: none; display: inline-flex; align-items: center;
      justify-content: center; gap: 5px; padding: 0; border: 0; border-radius: 8px;
      background: transparent; color: inherit; cursor: pointer; user-select: none;
      white-space: nowrap; flex-shrink: 0;
    }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
    button:hover { background: var(--hover) }
    .trigger {
      height: 32px; width: 42px; color: white; font-size: 16px; font-weight: 600;
      gap: 2px; background: #087f71; border-radius: 10px; border: 1px solid #ffffffb3;
      box-shadow: 0 2px 4px #00261e21, 0 4px 14px #042c2333;
    }
    .trigger:hover { background: #076a5f }
    .trigger svg { margin-top: -7px }
    .trigger:focus-visible { outline-color: #0c9685 }
    .card {
      width: min(396px, var(--vw)); max-height: var(--vh); overflow: auto;
      display: flex; flex-direction: column; background: var(--paper);
      border: 1px solid var(--line); border-radius: 16px; overscroll-behavior: contain;
      box-shadow: 0 2px 7px #002b2514, 0 10px 34px #002b2524;
    }
    header, footer {
      display: flex; align-items: center; flex: none; gap: 6px;
      user-select: none;
    }
    header { padding: 10px 10px 6px 16px; font-size: 13px; font-weight: 650 }
    header svg { color: var(--accent) }
    .heading { display: flex; align-items: center; gap: 3px 8px; flex-wrap: wrap; min-width: 0 }
    .target {
      color: var(--accent); background: var(--wash); padding: 1px 6px;
      font-size: 12px; font-weight: 500; border-radius: 6px;
    }
    .close { width: 28px; height: 28px; margin-left: auto; color: var(--muted) }
    .close svg { color: inherit }
    section {
      overflow: auto; overscroll-behavior: contain; min-height: 50px;
      user-select: text; overflow-wrap: anywhere; white-space: pre-wrap;
      padding: 1px 16px 14px; scrollbar-width: thin;
    }
    .source {
      max-height: min(94px, 20vh); overflow: auto; color: var(--sub);
      font-size: 13px; line-height: 1.55; scrollbar-width: thin;
    }
    .result {
      margin-top: 11px; border-top: 1px solid var(--line); padding-top: 11px;
      font-weight: 500; font-size: 16px; line-height: 1.65;
    }
    .extra {
      margin-top: 10px; border-radius: 8px; padding: 8px 10px;
      font-weight: 400; background: var(--wash); color: var(--sub); font-size: 13px;
    }
    .waiting, .error { color: var(--sub); font-weight: 400; font-size: 14px }
    .waiting { display: flex; gap: 8px; align-items: center }
    .waiting::before {
      content: ""; width: 12px; height: 12px; flex-shrink: 0;
      border: 2px solid var(--line); border-top-color: var(--accent);
      border-radius: 50%; animation: spin 0.85s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg) } }
    @media (prefers-reduced-motion: reduce) { .waiting::before { animation: none } }
    footer { padding: 9px 12px; border-top: 1px solid var(--line); justify-content: flex-end; flex-wrap: wrap }
    footer button { height: 30px; padding: 0 10px; font-size: 13px; color: var(--sub); font-weight: 500 }
    .retarget { margin-right: auto; padding: 0 6px; color: var(--accent) }
    .copy { color: var(--accent); background: var(--wash) }
    .copy:hover { background: var(--wash); box-shadow: inset 0 0 0 1px var(--accent) }
  `;

  const paths = {
    sparkle: 'M11 2Q11 11 2 12Q11 13 11 22Q12 13 21 12Q12 11 11 2Z M19 2V7 M16.5 4.5H21.5',
    close: 'M5 5L19 19M5 19L19 5',
    copy: 'M10 8H19Q21 8 21 10V19Q21 21 19 21H10Q8 21 8 19V10Q8 8 10 8Z M15 5V4Q15 2 13 2H5Q3 2 3 4V13Q3 15 5 15',
    refresh: 'M20 10A8.5 8.5 0 1 0 19.3 16M20 4V10H14',
  };

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function icon(name, size = 16) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [key, value] of Object.entries({
      viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
      'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true,
    })) svg.setAttribute(key, value);
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', paths[name]);
    svg.append(path);
    return svg;
  }
  function button(className, label, action) {
    const btn = element('button', className);
    btn.type = 'button';
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.addEventListener('mousedown', event => event.preventDefault());
    btn.addEventListener('click', event => {
      event.stopPropagation();
      if (event.isTrusted) action(event);
    });
    return btn;
  }

  let view = null;
  let dragging = false;
  let timer = 0;
  let frame = 0;
  let generation = 0;
  let permission;
  const events = new AbortController();

  function live() {
    if (chrome.runtime?.id) return true;
    close();
    events.abort();
    return false;
  }

  async function isEnabled() {
    if (!permission) {
      permission = window === window.top
        ? chrome.storage.local.get({ enabled: true, disabledSites: [] })
          .then(({ enabled, disabledSites }) => enabled && !disabledSites.includes(location.hostname))
        : chrome.runtime.sendMessage({ type: 'settings' }).then(settings => settings?.enabled);
    }
    return permission;
  }

  function close() {
    generation++;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    frame = 0;
    if (!view) return;
    const old = view;
    view = null;
    old.observer.disconnect();
    old.host.remove();
    if (old.requestId && chrome.runtime?.id) {
      chrome.runtime.sendMessage({ type: 'cancel', requestId: old.requestId }).catch(() => {});
    }
  }

  function selection() {
    const sel = document.getSelection();
    if (!sel?.rangeCount || sel.isCollapsed || document.designMode === 'on') return;
    const range = sel.getRangeAt(0);
    for (const node of [sel.anchorNode, sel.focusNode, document.activeElement]) {
      const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      if (el?.isContentEditable || el?.closest('input,textarea,select,[role="textbox"]')) return;
    }
    if (!range.commonAncestorContainer.isConnected) return;
    const text = sel.toString().trim();
    // Match the helper's script ranges. Mixed selections are sent unchanged
    // so Codex can choose the direction using the meaning of the whole passage.
    const english = /[A-Za-zＡ-Ｚａ-ｚ]/.test(text);
    const chinese = /[〇\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2FA1F}\u{30000}-\u{3347F}]/u.test(text);
    if (!english && !chinese) return;
    const mixed = english && chinese;
    const label = mixed ? '自动判断中英翻译方向' : english ? '翻译成中文' : '翻译成英文';
    const backward = sel.focusNode === range.startContainer && sel.focusOffset === range.startOffset;
    return { text, range: range.cloneRange(), backward, mixed, label };
  }

  function reposition() {
    if (frame || !view) return;
    frame = requestAnimationFrame(position);
  }

  function position() {
    frame = 0;
    if (!view) return;
    const { host, ui, selection: { range, backward, text }, card } = view;
    if (!range.commonAncestorContainer.isConnected || !host.isConnected || range.collapsed) return close();
    const vp = window.visualViewport;
    const left = (vp?.offsetLeft ?? 0) + margin;
    const top = (vp?.offsetTop ?? 0) + margin;
    const right = left + (vp?.width ?? innerWidth) - margin * 2;
    const bottom = top + (vp?.height ?? innerHeight) - margin * 2;
    const rects = text.length > limit ? [range.getBoundingClientRect()] : [...range.getClientRects()];
    const visible = rects.filter(rect => rect.width && rect.height && rect.bottom > top &&
      rect.top < bottom && rect.left < right && rect.right > left);
    if (!visible.length || right - left < 44 || bottom - top < 34) {
      host.style.setProperty('visibility', 'hidden', 'important');
      return;
    }
    const first = visible[0], last = visible[visible.length - 1];
    const anchor = backward ? first.left : last.right;
    ui.style.setProperty('--vw', (right - left) + 'px');
    ui.style.setProperty('--vh', Math.min(480, bottom - top) + 'px');
    const { width, height } = ui.getBoundingClientRect();
    const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
    const x = clamp(anchor - (card ? width * 0.65 : 6), left, right - width);
    const below = bottom - last.bottom - margin;
    const above = first.top - top - margin;
    const placeAbove = below < height && above > below;
    const y = clamp(placeAbove ? first.top - margin - height : last.bottom + margin, top, bottom - height);
    host.style.setProperty('left', Math.round(x) + 'px', 'important');
    host.style.setProperty('top', Math.round(y) + 'px', 'important');
    host.style.setProperty('visibility', 'visible', 'important');
  }

  function mount(sel) {
    const host = element('div');
    host.lang = 'zh-CN';
    host.setAttribute('translate', 'no');
    host.style.cssText = [
      'all: initial', 'position: fixed', 'inset: auto', 'left: 0', 'top: 0', 'width: max-content',
      'height: max-content', 'display: block', 'visibility: hidden', 'z-index: 2147483647',
      'direction: ltr', 'pointer-events: auto', 'isolation: isolate', 'overflow: visible',
    ].map(rule => rule + ' !important').join(';');
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(styles);
    root.adoptedStyleSheets = [sheet];
    const ui = element('div', 'ui');
    root.append(ui);
    // A manual popover enters Chrome's top layer without intercepting outside clicks.
    if (host.showPopover) host.setAttribute('popover', 'manual');
    document.documentElement.append(host);
    try { host.showPopover?.(); } catch { host.removeAttribute('popover'); }
    const observer = new ResizeObserver(reposition);
    observer.observe(ui);
    const state = { selection: sel, root, ui, host, observer };
    view = state;
    return state;
  }

  async function reveal(immediate = false) {
    if (!live() || dragging) return;
    const sel = selection();
    if (!sel) {
      if (!view?.card) close();
      return;
    }
    if (view?.selection.text === sel.text) {
      view.selection = sel;
      if (immediate && !view.card) translate(view);
      return reposition();
    }
    close();
    const id = generation;
    try {
      if (!await isEnabled() || generation !== id) return;
    } catch {
      permission = null;
      return;
    }
    const state = mount(sel);
    if (immediate) return translate(state);
    const trigger = button('trigger', sel.label, event => translate(state, event.detail === 0));
    trigger.append('译', icon('sparkle', 12));
    state.ui.append(trigger);
    position();
  }

  async function copy(text, label) {
    try {
      if (!navigator.clipboard) throw new Error('insecure context');
      await navigator.clipboard.writeText(text);
      label.textContent = '已复制';
    } catch {
      // HTTP pages and embedded frames may disable the Clipboard API.
      if (!label.isConnected) return;
      const field = element('textarea');
      field.style.cssText = 'position:fixed;opacity:0;width:1px;height:1px;left:0;top:0';
      field.readOnly = true;
      field.value = text;
      view.ui.append(field);
      field.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch {}
      field.remove();
      label.textContent = copied ? '已复制' : '请手动复制';
    }
    setTimeout(() => { label.textContent = '复制译文'; }, 1800);
  }

  async function translate(state, keyboard = false, target) {
    if (state !== view || state.requestId || !live()) return;
    const { text } = state.selection;
    const tooLong = text.length > limit;
    const card = element('div', 'card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'GPT 划词翻译');
    const header = element('header');
    const heading = element('span', 'heading', 'GPT 划词翻译');
    const dismiss = button('close', '关闭翻译 (Esc)', close);
    dismiss.append(icon('close'));
    header.append(icon('sparkle', 17), heading, dismiss);
    const body = element('section');
    const source = element('div', 'source', tooLong ? text.slice(0, 120) + '…' : text);
    source.dir = 'auto';
    const result = element('div', 'result waiting', '正在翻译…');
    result.setAttribute('role', 'status');
    result.setAttribute('aria-live', 'polite');
    body.append(source, result);
    card.append(header, body);
    state.card = card;
    state.ui.replaceChildren(card);
    position();
    if (view !== state) return;
    if (keyboard) {
      state.keyboardEntered = true;
      dismiss.focus({ preventScroll: true });
    }
    if (tooLong) {
      result.className = 'result error';
      result.textContent = '选中的文字超过 6000 个字符，请分段翻译。';
      return;
    }
    const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    state.requestId = requestId;
    let response;
    try {
      const packet = { type: 'translate', requestId, text };
      if (target) packet.target = target;
      response = await chrome.runtime.sendMessage(packet);
    } catch {}
    if (state !== view || state.requestId !== requestId) return;
    state.requestId = null;
    const footer = element('footer');
    const retry = button('retry', '重新翻译', event => translate(state, event.detail === 0, target));
    retry.append(icon('refresh'), '重新翻译');
    if (response?.ok && response.translation) {
      result.className = 'result';
      result.textContent = response.translation;
      if (response.target === 'en' || response.target === 'zh') {
        const toEnglish = response.target === 'en';
        result.lang = toEnglish ? 'en' : 'zh-CN';
        heading.append(element('span', 'target', toEnglish ? '译为英文' : '译为中文'));
        if (state.selection.mixed) {
          const title = toEnglish ? '改译成中文' : '改译成英文';
          const retarget = button('retarget', title, event =>
            translate(state, event.detail === 0, toEnglish ? 'zh' : 'en'));
          retarget.textContent = title;
          footer.append(retarget);
        }
      }
      if (response.note) body.append(element('div', 'extra', response.note));
      const label = element('span', '', '复制译文');
      const copyBtn = button('copy', '复制译文', () => copy(response.translation, label));
      copyBtn.append(icon('copy'), label);
      footer.append(retry, copyBtn);
    } else {
      result.className = 'result error';
      result.textContent = response?.error || '暂时无法连接翻译扩展，请刷新页面后重试。';
      footer.append(retry);
    }
    card.append(footer);
    reposition();
  }

  function listen(target, type, handler) {
    target?.addEventListener(type, handler, { capture: true, signal: events.signal });
  }

  function schedule() {
    clearTimeout(timer);
    if (!dragging && !view?.card) timer = setTimeout(() => reveal(), 45);
  }

  listen(document, 'pointerdown', event => {
    if (!event.isTrusted || event.target === view?.host) return;
    dragging = true;
    close();
  });
  listen(document, 'pointerup', event => {
    if (!event.isTrusted || event.target === view?.host) return;
    dragging = false;
    schedule();
  });
  listen(document, 'pointercancel', () => { dragging = false; });
  listen(document, 'selectionchange', schedule);
  listen(document, 'keydown', event => {
    if (!event.isTrusted || !view) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab' && !event.shiftKey && !view.keyboardEntered &&
               document.activeElement !== view.host && view.host.style.visibility !== 'hidden') {
      event.preventDefault();
      view.keyboardEntered = true;
      view.root.querySelector('button')?.focus({ preventScroll: true });
    } else if (event.shiftKey && /^(Arrow|Home|End|Page)/.test(event.key) && event.target !== view.host) {
      close();
    }
  });
  listen(document, 'scroll', reposition);
  listen(window, 'resize', reposition);
  listen(window.visualViewport, 'resize', reposition);
  listen(window.visualViewport, 'scroll', reposition);
  listen(window, 'blur', event => {
    if (event.target === window) dragging = false;
  });
  listen(window, 'pagehide', () => {
    dragging = false;
    permission = null;
    close();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(changes.enabled || changes.disabledSites)) return;
    permission = null;
    close();
  });
  chrome.runtime.onMessage.addListener(message => {
    // Ancestors of an active iframe also report hasFocus(). Only the leaf may send.
    if (message?.type === 'translate-selection' && document.hasFocus() &&
        !document.activeElement?.matches('iframe,frame,object,embed')) reveal(true);
  });
})();
