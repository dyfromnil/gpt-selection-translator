"use strict";

const byId = id => document.getElementById(id);
const enabled = byId("enabled");
const site = byId("site");
const keys = byId("keys");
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
  retry.disabled = model.disabled = true;
  const id = model.value;
  try {
    await chrome.storage.local.set({ model: id });
    selectModel(id);
  } catch {
    selectModel(savedModel);
    errorMessage("model-error", "模型未能保存，请重试。");
  } finally {
    retry.disabled = model.disabled = false;
  }
}

async function checkStatus() {
  retry.disabled = true;
  catalog = undefined;
  model.disabled = model.hidden = true;
  modelState.hidden = false;
  modelState.textContent = "正在读取…";
  statusLine.dataset.state = "checking";
  statusLine.textContent = "正在检查本机 Codex…";
  errorMessage("connection-error");
  errorMessage("model-error");
  try {
    const reply = await chrome.runtime.sendMessage({ type: "models" });
    // After an in-place update Chrome can still be running the 1.1 worker.
    if (reply?.ok === false && reply.error === "当前页面不支持翻译。") {
      statusLine.dataset.state = "error";
      statusLine.textContent = "扩展需要重新加载";
      modelState.textContent = "待更新";
      errorMessage("connection-error", "请在 Chrome 扩展程序页找到「GPT 划词翻译」，点「重新加载」。");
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
    model.disabled = model.hidden = false;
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

async function showShortcut() {
  try {
    const commands = await chrome.commands.getAll();
    const shortcut = commands.find(c => c.name === "translate-selection")?.shortcut;
    if (!shortcut) return;
    // macOS may return adjacent modifier glyphs instead of plus-separated words.
    const tokens = shortcut.match(/[⌘⌥⌃⇧]|[^⌘⌥⌃⇧+\s]+/gu);
    if (!tokens) return;
    keys.replaceChildren(...tokens.map(token => {
      const key = document.createElement("kbd");
      key.textContent = token;
      return key;
    }));
    keys.setAttribute("aria-label", "修改翻译选区快捷键 " + shortcut);
  } catch {
    // Keep the shortcut setup link when no shortcut can be read.
  }
}

retry.addEventListener("click", checkStatus);
model.addEventListener("change", saveModel);
enabled.addEventListener("change", saveSettings);
site.addEventListener("change", saveSettings);
keys.addEventListener("click", async () => {
  try {
    await chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
  } catch {
    errorMessage("settings-error", "请在 Chrome 扩展程序的「键盘快捷键」中设置。");
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.enabled || changes.disabledSites) loadSettings();
  if (catalog && changes.model) selectModel(changes.model.newValue);
});

detectSite().then(loadSettings);
showShortcut();
checkStatus();
