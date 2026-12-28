"use strict";

const HOST = "com.gpttranslate.nativehost";
const TIMEOUT_MS = 100_000;
const MAX_TRANSLATIONS = 3;
const requests = new Map();
let statusCheck;

const failure = error => ({ ok: false, error });
const unavailable = "无法连接本机翻译助手，请检查助手是否已安装。";
const cancelled = "已取消翻译。";

function webURL(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url;
  } catch {
    // Chrome may omit the URL when this extension lacks site access.
  }
}

async function enabledFor(hostname) {
  const { enabled, disabledSites } = await chrome.storage.local.get({
    enabled: true, disabledSites: [],
  });
  return enabled === true && Array.isArray(disabledSites) && !disabledSites.includes(hostname);
}

function readReply(type, reply) {
  if (reply?.ok === false && typeof reply.error === "string" && reply.error.trim()) {
    return failure(reply.error);
  }
  if (reply?.ok === true) {
    if (type === "status") return { ok: true };
    if (typeof reply.translation === "string" && reply.translation.trim()) {
      return {
        ok: true, translation: reply.translation,
        note: typeof reply.note === "string" ? reply.note : "",
      };
    }
  }
  return failure("本机翻译助手返回的结果无效，请重试。");
}

// One port per operation. Closing a port never affects another tab's helper.
function callHelper(packet, signal) {
  return new Promise(resolve => {
    let port;
    let finished = false;
    const timer = setTimeout(() => finish(failure("本机翻译助手响应超时，请重试。")), TIMEOUT_MS);
    function finish(result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      port?.disconnect();
      resolve(result);
    }
    signal?.addEventListener("abort", () => finish(failure(cancelled)), { once: true });
    try {
      port = chrome.runtime.connectNative(HOST);
      port.onMessage.addListener(reply => finish(readReply(packet.type, reply)));
      port.onDisconnect.addListener(() => {
        const reason = chrome.runtime.lastError?.message;
        finish(failure(reason ? unavailable : "本机翻译助手已退出，请重试。"));
      });
      port.postMessage(packet);
    } catch {
      finish(failure(unavailable));
    }
  });
}

async function handleMessage(message, sender) {
  if (sender.id !== chrome.runtime.id || !message) return failure("无效的请求来源。");
  if (message.type === "status") {
    const popup = chrome.runtime.getManifest().action.default_popup;
    if (sender.url !== chrome.runtime.getURL(popup)) return failure("请在扩展弹窗中检查连接。");
    statusCheck ??= callHelper({ type: "status" }).finally(() => { statusCheck = undefined; });
    return statusCheck;
  }

  const tabId = sender.tab?.id;
  const top = webURL(sender.tab?.url);
  const frame = webURL(sender.url);
  if (!Number.isInteger(tabId) || tabId < 0 || !Number.isInteger(sender.frameId) ||
      !top || !frame || (sender.origin && sender.origin !== frame.origin)) {
    return message.type === "settings" ? { enabled: false } : failure("当前页面不支持翻译。");
  }
  const hostname = top.hostname;
  if (message.type === "settings") return { enabled: await enabledFor(hostname) };
  const { requestId, text } = message;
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
  if (text.length > 6000) return failure("每次最多翻译 6000 个字符，请分段选择。");
  if (requests.has(key)) return failure("这段文字正在翻译中。");
  if (requests.size >= MAX_TRANSLATIONS) return failure("正在翻译多段文字，请稍后重试。");

  // Register before the asynchronous settings read so an immediate cancel is honored.
  const controller = new AbortController();
  requests.set(key, { tabId, hostname, controller });
  try {
    if (!await enabledFor(hostname)) return failure("当前网站已关闭划词翻译。");
    if (controller.signal.aborted) return failure(cancelled);
    return await callHelper({ type: "translate", text }, controller.signal);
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
    if (job.tabId === tabId) job.controller.abort();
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
