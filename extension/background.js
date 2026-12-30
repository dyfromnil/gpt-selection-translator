"use strict";

const HOST = "com.gpttranslate.nativehost";
const TIMEOUT_MS = 100_000;
const MAX_TRANSLATIONS = 3;
const requests = new Map();
const pending = new Map();
const checks = new Map();
let helperPort;

const failure = error => ({ ok: false, error });
const unavailable = "无法连接本机翻译助手，请检查助手是否已安装。";
const cancelled = "已取消翻译。";
const invalidModel = "模型设置无效，请在扩展弹窗中重新选择。";
const nonempty = value => typeof value === "string" && value.trim().length > 0;
const validTarget = value => value === "en" || value === "zh";
const manualKey = chrome.extension?.inIncognitoContext ? "manualPrivate" : "manual";
const emptyDraft = (target = "auto") => ({ text: "", target, status: "idle" });
const tooLong = "每次最多翻译 6000 个字符，请分段翻译。";

function webURL(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url;
  } catch {
    // Chrome may omit the URL when this extension lacks site access.
  }
}

async function settingsFor(hostname) {
  const { enabled, disabledSites, model } = await chrome.storage.local.get({
    enabled: true, disabledSites: [], model: null,
  });
  return {
    enabled: enabled === true && Array.isArray(disabledSites) && !disabledSites.includes(hostname),
    model,
  };
}

function readReply(type, reply) {
  if (reply?.ok === false && typeof reply.error === "string" && reply.error.trim()) {
    return failure(reply.error);
  }
  if (reply?.ok === true) {
    if (type === "status") return { ok: true };
    if (type === "models") {
      const { models, defaultModel } = reply;
      if (!Array.isArray(models) || !models.length ||
          !models.every(m => nonempty(m?.id) && nonempty(m.displayName)) ||
          new Set(models.map(m => m.id)).size !== models.length ||
          !models.some(m => m.id === defaultModel)) {
        return failure("无法读取 Codex 模型列表，请刷新重试。");
      }
      return { ok: true, defaultModel, models: models.map(({ id, displayName }) => ({ id, displayName })) };
    }
    if (type === "translate" && nonempty(reply.translation)) {
      if (reply.target !== undefined && !validTarget(reply.target)) {
        return failure("翻译方向无效，请重试。");
      }
      return {
        ok: true, translation: reply.translation,
        ...(reply.target ? { target: reply.target } : {}),
        note: typeof reply.note === "string" ? reply.note : "",
      };
    }
  }
  return failure("本机翻译助手返回的结果无效，请重试。");
}

// Keep the native helper alive. A new request after a disconnect gets a fresh
// port, but never replay an in-flight selection that might have used quota.
function closeHelper(port, error) {
  if (port !== helperPort) return;
  helperPort = undefined;
  for (const job of pending.values()) job.finish(failure(error));
  port.disconnect();
}

function connection() {
  if (helperPort) return helperPort;
  const port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(reply => {
    if (port !== helperPort) return;
    if (!nonempty(reply?.id)) {
      closeHelper(port, "本机翻译助手版本不匹配，请更新安装包并重新加载扩展。");
      return;
    }
    // A cancelled request may still have a reply in transit.
    const job = pending.get(reply.id);
    if (job) job.finish(readReply(job.type, reply));
  });
  port.onDisconnect.addListener(() => {
    closeHelper(port, chrome.runtime.lastError ? unavailable : "本机翻译助手已退出，请重试。");
  });
  helperPort = port;
  return port;
}

function callHelper(packet, signal) {
  let port;
  try {
    port = connection();
  } catch {
    return Promise.resolve(failure(unavailable));
  }
  const id = crypto.randomUUID();
  return new Promise(resolve => {
    function finish(result) {
      if (!pending.delete(id)) return;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(result);
    }
    function post(message) {
      try {
        port.postMessage(message);
      } catch {
        closeHelper(port, unavailable);
      }
    }
    function abort() {
      finish(failure(cancelled));
      post({ type: "cancel", id });
    }
    const timer = setTimeout(() => {
      const error = "本机翻译助手响应超时，请重试。";
      finish(failure(error));
      if (!pending.size) closeHelper(port, error);
      else if (packet.type === "translate") post({ type: "cancel", id });
    }, TIMEOUT_MS);
    pending.set(id, { type: packet.type, finish });
    signal?.addEventListener("abort", abort, { once: true });
    post({ ...packet, id });
  });
}

// Only the worker writes the one session draft. Serialize edits, cancellation
// and completion, but never make opening the popup wait for a translation.
let draftQueue = Promise.resolve();
function inDraftOrder(work) {
  const run = draftQueue.then(work);
  draftQueue = run.then(() => {}, () => {});
  return run;
}

async function saveDraft(state) {
  await chrome.storage.session.set({ [manualKey]: state });
  return { ok: true, state };
}

async function currentDraft() {
  const stored = await chrome.storage.session.get(manualKey);
  return stored[manualKey] ?? emptyDraft();
}

function stopManual() {
  const job = requests.get(manualKey);
  requests.delete(manualKey);
  job?.controller.abort();
}

async function finishManual(job, draft, result) {
  // A cleared, cancelled or superseded job must never resurrect old text.
  if (requests.get(manualKey) !== job) return;
  requests.delete(manualKey);
  if (!result.ok) return saveDraft({ ...draft, status: "error", error: result.error });
  if (!validTarget(result.target) || (draft.target !== "auto" && draft.target !== result.target)) {
    return saveDraft({ ...draft, status: "error", error: "翻译方向不符，请检查本机助手版本后重试。" });
  }
  return saveDraft({
    ...draft, status: "done", language: result.target,
    translation: result.translation, note: result.note,
  });
}

async function manualRequest({ type, text, target }) {
  if (type === "manual:clear") {
    if (target === undefined) target = (await currentDraft()).target;
    if (target !== "auto" && !validTarget(target)) return failure("翻译方向无效。");
    const state = emptyDraft(target);
    if (target === "auto") await chrome.storage.session.remove(manualKey);
    else await saveDraft(state);
    stopManual();
    return { ok: true, state };
  }
  if (type === "manual:get" || type === "manual:cancel") {
    const state = await currentDraft();
    if (state.status !== "pending") return { ok: true, state };
    if (type === "manual:cancel") {
      stopManual();
      return saveDraft({ text: state.text, target: state.target, status: "idle" });
    }
    // A worker restart loses the port. Never resubmit text without user action.
    if (requests.get(manualKey)?.id !== state.id) {
      return saveDraft({ ...state, status: "error", error: "上次翻译已中断，请重新翻译。" });
    }
    return { ok: true, state };
  }
  if (!["manual:save", "manual:submit"].includes(type) || typeof text !== "string" ||
      (target !== "auto" && !validTarget(target))) return failure("输入或翻译方向无效。");
  if (requests.has(manualKey)) return failure("正在翻译，请稍候或先停止。");
  if (type === "manual:save") {
    if (text.length > 65536) return failure("文字过长，无法暂存，请分段输入。");
    return saveDraft({ text, target, status: "idle" });
  }
  if (text.length > 6000) return failure(tooLong);
  if (!text.trim() || text.includes("\u0000")) return failure("请输入要翻译的文字。");
  const { model } = await chrome.storage.local.get({ model: null });
  if (model !== null && !nonempty(model)) return failure(invalidModel);
  const job = { controller: new AbortController(), id: crypto.randomUUID() };
  const draft = { text, target, status: "pending", id: job.id };
  const packet = { type: "translate", text, manual: true };
  if (model) packet.model = model;
  if (target !== "auto") packet.target = target;
  // Reserve a slot before the storage write, sharing the native concurrency limit.
  if (requests.size >= MAX_TRANSLATIONS) return failure("正在翻译多段文字，请稍后重试。");
  requests.set(manualKey, job);
  try {
    await saveDraft(draft);
  } catch (error) {
    requests.delete(manualKey);
    throw error;
  }
  // The port and completion handler belong to the worker, not the popup.
  callHelper(packet, job.controller.signal)
    .catch(() => failure(unavailable))
    .then(result => inDraftOrder(() => finishManual(job, draft, result)))
    .catch(() => { /* A failed session write is recovered by manual:get. */ });
  return { ok: true, state: draft };
}

async function handleMessage(message, sender) {
  if (sender.id !== chrome.runtime.id || !message) return failure("无效的请求来源。");
  const { type } = message;
  const manual = typeof type === "string" && type.startsWith("manual:");
  if (manual || type === "status" || type === "models") {
    const popup = chrome.runtime.getManifest().action.default_popup;
    if (sender.url !== chrome.runtime.getURL(popup)) {
      return failure(manual ? "请在扩展弹窗中输入翻译。" : "请在扩展弹窗中检查连接。");
    }
    if (manual) return inDraftOrder(() => manualRequest(message));
    if (!checks.has(type)) {
      checks.set(type, callHelper({ type }).finally(() => checks.delete(type)));
    }
    return checks.get(type);
  }

  const tabId = sender.tab?.id;
  const top = webURL(sender.tab?.url);
  const frame = webURL(sender.url);
  if (!Number.isInteger(tabId) || tabId < 0 || !Number.isInteger(sender.frameId) ||
      !top || !frame || (sender.origin && sender.origin !== frame.origin)) {
    return message.type === "settings" ? { enabled: false } : failure("当前页面不支持翻译。");
  }
  const hostname = top.hostname;
  if (message.type === "settings") return { enabled: (await settingsFor(hostname)).enabled };
  const { requestId, text, target } = message;
  if (typeof requestId !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(requestId)) {
    return failure("翻译请求编号无效。");
  }
  const key = [tabId, sender.frameId, sender.documentId, requestId].join(":");
  if (message.type === "cancel") {
    requests.get(key)?.controller.abort();
    return { ok: true };
  }
  if (message.type !== "translate" || typeof text !== "string" || !text.trim()) {
    return failure("请先选中要翻译的文字。");
  }
  if (text.length > 6000) return failure(tooLong);
  if (target !== undefined && !validTarget(target)) return failure("翻译方向无效，请重试。");
  if (requests.has(key)) return failure("这段文字正在翻译中。");
  if (requests.size >= MAX_TRANSLATIONS) return failure("正在翻译多段文字，请稍后重试。");

  // Register before the asynchronous settings read so an immediate cancel is honored.
  const controller = new AbortController();
  requests.set(key, { tabId, hostname, controller });
  try {
    const { enabled, model } = await settingsFor(hostname);
    if (!enabled) return failure("当前网站已关闭划词翻译。");
    if (controller.signal.aborted) return failure(cancelled);
    if (model !== null && !nonempty(model)) return failure(invalidModel);
    const packet = { type: "translate", text };
    if (model) packet.model = model;
    if (target) packet.target = target;
    const result = await callHelper(packet, controller.signal);
    if (result.ok && target && result.target !== target) {
      return failure("未按所选方向翻译，请更新本机助手并重新加载扩展。");
    }
    return result;
  } finally {
    requests.delete(key);
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  handleMessage(message, sender).then(respond, () => respond(failure("无法处理请求，请重试。")));
  return true;
});

function cancelTab(tabId) {
  for (const job of requests.values()) {
    if (job.tabId !== undefined && job.tabId === tabId) job.controller.abort();
  }
}

chrome.tabs.onRemoved.addListener(cancelTab);
chrome.tabs.onReplaced.addListener((_, oldTabId) => cancelTab(oldTabId));
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading" || change.discarded) cancelTab(tabId);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  for (const job of requests.values()) {
    if (job.tabId === undefined) continue;
    if (changes.enabled?.newValue === false || changes.disabledSites?.newValue?.includes(job.hostname)) {
      job.controller.abort();
    }
  }
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "translate-selection") return;
  try {
    const active = tab ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (active?.id != null) await chrome.tabs.sendMessage(active.id, { type: command });
  } catch {
    // Restricted pages and tabs closed during the shortcut have no receiver.
  }
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason !== "install" && reason !== "update") return;
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  // Existing tabs need a one-time injection. Some sites disallow extensions.
  await Promise.allSettled(tabs.filter(tab => !tab.discarded).map(tab =>
    chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true }, files: ["content.js"],
    })
  ));
});
