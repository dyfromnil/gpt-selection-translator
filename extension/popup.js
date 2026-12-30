"use strict";

const byId = id => document.getElementById(id);
const enabled = byId("enabled");
const site = byId("site");
const source = byId("source");
const submit = byId("translate");
const stop = byId("stop");
const clear = byId("clear");
const paste = byId("paste");
const directions = ["auto", "zh", "en"].map(byId);
const sessionKey = chrome.extension?.inIncognitoContext ? "manualPrivate" : "manual";
const mac = navigator.platform.startsWith("Mac");
const limit = 6000;
const reloadMessage = "请在 Chrome 扩展程序页找到「GPT 划词翻译」，点「重新加载」。";
const emptyDraft = (target = "auto") => ({ text: "", target, status: "idle" });
let draft = emptyDraft();
let operation;
let restored = false;
let pasting = false;
let composing = false;
let savingModel = false;
const statusLine = byId("status");
const retry = byId("retry");
const model = byId("model");
const modelState = byId("model-state");
let hostname = "";
let catalog;
let savedModel;

function errorMessage(id, text = "") {
  const element = byId(id);
  element.textContent = text;
  element.hidden = !text;
}

function selectModel(id) {
  savedModel = id;
  const choice = catalog.models.find(m => m.id === (id ?? catalog.defaultModel));
  model.value = choice?.id ?? "";
  model.title = choice?.displayName ?? "请选择模型";
  errorMessage("model-error", choice ? "" : "上次选择的模型已不可用，请重新选择翻译模型。");
}

async function saveModel() {
  savingModel = true;
  retry.disabled = true;
  updateControls();
  const id = model.value;
  try {
    await chrome.storage.local.set({ model: id });
    selectModel(id);
  } catch {
    selectModel(savedModel);
    errorMessage("model-error", "模型未能保存，请重试。");
  } finally {
    retry.disabled = savingModel = false;
    updateControls();
  }
}

async function checkStatus() {
  retry.disabled = true;
  catalog = undefined;
  updateControls();
  model.disabled = model.hidden = true;
  modelState.hidden = false;
  modelState.textContent = "正在读取…";
  statusLine.dataset.state = "checking";
  statusLine.textContent = "正在检查本机 Codex…";
  errorMessage("connection-error");
  errorMessage("model-error");
  try {
    const reply = await chrome.runtime.sendMessage({ type: "models" });
    // An in-place update may leave an older service worker running.
    if (reply?.ok === false && reply.error === "当前页面不支持翻译。") {
      statusLine.dataset.state = "error";
      statusLine.textContent = "扩展需要重新加载";
      modelState.textContent = "待更新";
      errorMessage("connection-error", reloadMessage);
      return;
    }
    if (!reply?.ok) throw new Error(reply?.error || "请确认本机翻译助手已安装。");
    statusLine.dataset.state = "ready";
    statusLine.textContent = "本机 Codex 已连接";
    const prefs = await chrome.storage.local.get({ model: null });
    catalog = reply;
    model.replaceChildren(...catalog.models.map(({ id, displayName }) => {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = displayName;
      return option;
    }));
    selectModel(prefs.model);
    modelState.hidden = true;
    model.hidden = false;
  } catch (error) {
    modelState.textContent = "暂不可用";
    if (statusLine.dataset.state === "ready") {
      errorMessage("model-error", "无法读取模型设置，请刷新重试。");
      return;
    }
    statusLine.dataset.state = "error";
    statusLine.textContent = "本机 Codex 未连接";
    errorMessage("connection-error", error.message || "请稍后重试。");
  } finally {
    retry.disabled = false;
    updateControls();
  }
}

async function detectSite() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = new URL(tab.url);
    if (["http:", "https:"].includes(url.protocol) &&
        url.hostname !== "chromewebstore.google.com" &&
        !(url.hostname === "chrome.google.com" && url.pathname.startsWith("/webstore"))) {
      hostname = url.hostname;
    }
  } catch {
    // Chrome hides the URL for some restricted pages.
  }
  byId("hostname").textContent = hostname || "此页面不支持划词翻译";
  byId("hostname").title = hostname;
}

async function loadSettings() {
  try {
    const prefs = await chrome.storage.local.get({ enabled: true, disabledSites: [] });
    enabled.checked = prefs.enabled;
    enabled.disabled = false;
    site.disabled = !hostname || !enabled.checked;
    site.checked = !site.disabled && !prefs.disabledSites.includes(hostname);
  } catch {
    enabled.disabled = site.disabled = true;
    errorMessage("settings-error", "无法读取设置，请重新打开弹窗。");
  }
}

async function saveSettings(event) {
  enabled.disabled = site.disabled = true;
  errorMessage("settings-error");
  try {
    if (event.target === enabled) {
      await chrome.storage.local.set({ enabled: enabled.checked });
    } else if (hostname) {
      const { disabledSites } = await chrome.storage.local.get({ disabledSites: [] });
      const sites = new Set(disabledSites);
      if (site.checked) sites.delete(hostname);
      else sites.add(hostname);
      await chrome.storage.local.set({ disabledSites: [...sites] });
    }
  } catch {
    errorMessage("settings-error", "设置未能保存，请重试。");
  }
  await loadSettings();
}

async function showShortcuts() {
  try {
    const commands = await chrome.commands.getAll();
    for (const [name, id] of [["translate-selection", "keys"], ["_execute_action", "action-keys"]]) {
      const shortcut = commands.find(c => c.name === name)?.shortcut;
      // macOS may return adjacent modifier glyphs instead of plus-separated words.
      const tokens = shortcut?.match(/[⌘⌥⌃⇧]|[^⌘⌥⌃⇧+\s]+/gu);
      if (!tokens) continue;
      const control = byId(id);
      control.replaceChildren(...tokens.map(token => {
        const key = document.createElement("kbd");
        key.textContent = token;
        return key;
      }));
      control.setAttribute("aria-label", control.title + " " + shortcut);
    }
  } catch {
    // Keep the shortcut setup links when no shortcuts can be read.
  }
}

async function editShortcuts() {
  try {
    await chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
  } catch {
    errorMessage("settings-error", "请在 Chrome 扩展程序的「键盘快捷键」中设置。");
  }
}

function showSettings(open) {
  byId("home").hidden = byId("settings-button").hidden = open;
  byId("settings").hidden = byId("back").hidden = !open;
  byId("title").textContent = open ? "设置" : "GPT 划词翻译";
  (open ? byId("back") : source).focus();
}

function updateControls() {
  const pending = draft.status === "pending";
  source.readOnly = pending;
  byId("direction").disabled = pending;
  paste.disabled = pending || pasting || !restored;
  clear.disabled = !draft.text && !draft.translation;
  model.disabled = pending || savingModel || !catalog;
  stop.hidden = !pending;
  stop.disabled = operation?.action === "cancel";
  submit.hidden = pending;
  submit.disabled = pending || model.disabled || !model.value || !restored ||
    !draft.text.trim() || draft.text.length > limit;
  byId("submit-label").textContent = draft.status === "done" || draft.status === "error" ? "重新翻译" : "翻译";
  byId("progress").hidden = !pending;
}

function render(next) {
  draft = next || emptyDraft();
  // Do not reset the caret or interrupt composition on each keystroke.
  if (source.value !== draft.text) source.value = draft.text;
  for (const direction of directions) direction.checked = direction.value === draft.target;
  const tooLong = draft.text.length > limit;
  byId("count").textContent = draft.text.length + " / " + limit;
  byId("count").dataset.invalid = String(tooLong);
  errorMessage("limit-error", tooLong ? "超过 6000 个字符，请分段翻译。" : "");
  errorMessage("manual-error", draft.error);
  byId("output").hidden = draft.status !== "done";
  byId("result-label").textContent = draft.language === "en" ? "英文译文" : "中文译文";
  const result = byId("result");
  result.lang = draft.language === "en" ? "en" : "zh-CN";
  result.textContent = draft.translation || "";
  byId("note").textContent = draft.note || "";
  byId("note").hidden = !draft.note;
  byId("result-scroll").scrollTop = 0;
  byId("copy-label").textContent = "复制译文";
  updateControls();
}

// Only the background worker owns the session draft and running translation.
// Closing the panel does not cancel anything. Never let an earlier reply reset
// a newer edit, and account for fast completion arriving before the submit ACK.
async function manual(action) {
  const previous = draft;
  const current = { action };
  operation = current;
  const message = { type: "manual:" + action };
  if (action === "save" || action === "submit") {
    message.text = source.value;
    message.target = directions.find(control => control.checked).value;
    render({ text: message.text, target: message.target, status: action === "save" ? "idle" : "pending" });
  } else if (action === "clear") {
    message.target = draft.target;
    render(emptyDraft(message.target));
  } else {
    updateControls();
  }
  try {
    let reply = await chrome.runtime.sendMessage(message);
    // An in-place update can pair this popup with the 1.4.0 worker until reload.
    if (operation === current && action === "clear" && message.target !== "auto" &&
        reply?.ok && reply.state?.target === "auto") {
      reply = await chrome.runtime.sendMessage({ type: "manual:save", text: "", target: message.target });
    }
    if (operation !== current) return;
    if (!reply?.ok || !reply.state) {
      if (reply?.error === "当前页面不支持翻译。") throw new Error(reloadMessage);
      throw new Error(reply?.error || "无法读取翻译面板，请重新加载扩展。");
    }
    operation = undefined;
    restored = true;
    let next = reply.state;
    if (action === "get" && current.latest) next = current.latest;
    if (action === "submit" && next.status === "pending" && current.latest?.id === next.id) {
      next = current.latest;
    }
    // "save" has already rendered synchronously. Preserve selection and errors.
    if (action !== "save") render(next);
    else updateControls();
    if (action === "clear" || action === "cancel") source.focus();
  } catch (error) {
    if (operation !== current) return;
    operation = undefined;
    if (action !== "save") render(previous);
    errorMessage("manual-error", error.message || "操作失败，请重试。");
  }
}

function submitText() {
  if (!submit.disabled && !composing) return manual("submit");
}

async function pasteText() {
  if (paste.disabled) return;
  const before = draft;
  pasting = true;
  updateControls();
  try {
    const granted = await chrome.permissions.request({ permissions: ["clipboardRead"] });
    if (!granted || draft !== before) throw new Error();
    const text = await navigator.clipboard.readText();
    if (draft !== before) return;
    if (!text) {
      errorMessage("manual-error", "剪贴板中没有文字。");
      return;
    }
    source.setRangeText(text, source.selectionStart, source.selectionEnd, "end");
    await manual("save");
  } catch {
    if (draft === before) {
      errorMessage("manual-error", "无法读取剪贴板，请按 " + (mac ? "⌘V" : "Ctrl+V") + " 粘贴。");
    }
  } finally {
    pasting = false;
    updateControls();
    if (!byId("home").hidden) source.focus();
  }
}

async function copyText() {
  const before = draft;
  if (before.status !== "done") return;
  try {
    await navigator.clipboard.writeText(before.translation);
    if (draft === before) byId("copy-label").textContent = "已复制";
  } catch {
    if (draft !== before) return;
    window.getSelection()?.selectAllChildren(byId("result"));
    errorMessage("manual-error", "请按 " + (mac ? "⌘C" : "Ctrl+C") + " 复制译文。");
  }
}

byId("submit-keys").textContent = mac ? "⌘ ↵" : "Ctrl ↵";
byId("settings-button").addEventListener("click", () => showSettings(true));
byId("back").addEventListener("click", () => showSettings(false));
byId("keys").addEventListener("click", editShortcuts);
byId("action-keys").addEventListener("click", editShortcuts);
retry.addEventListener("click", checkStatus);
model.addEventListener("change", saveModel);
enabled.addEventListener("change", saveSettings);
site.addEventListener("change", saveSettings);
for (const direction of directions) direction.addEventListener("change", () => manual("save"));
source.addEventListener("input", () => manual("save"));
source.addEventListener("compositionstart", () => { composing = true; });
source.addEventListener("compositionend", () => { composing = false; });
source.addEventListener("keydown", event => {
  if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) ||
      event.isComposing || event.keyCode === 229 || composing) return;
  event.preventDefault();
  if (!event.repeat) submitText();
});
submit.addEventListener("click", submitText);
clear.addEventListener("click", () => manual("clear"));
stop.addEventListener("click", () => manual("cancel"));
paste.addEventListener("click", pasteText);
byId("copy").addEventListener("click", copyText);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes[sessionKey]) {
    const next = changes[sessionKey].newValue || emptyDraft();
    if (operation) operation.latest = next;
    // Never resurrect an old result after a clear, cancellation or later edit.
    else if (!next.id || next.status === "pending" || next.id === draft.id) render(next);
  }
  if (area !== "local") return;
  if (changes.enabled || changes.disabledSites) loadSettings();
  if (catalog && changes.model) {
    selectModel(changes.model.newValue);
    updateControls();
  }
});

source.focus();
manual("get");
detectSite().then(loadSettings);
showShortcuts();
checkStatus();
