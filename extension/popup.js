"use strict";

const byId = id => document.getElementById(id);
const enabled = byId("enabled");
const site = byId("site");
const keys = byId("keys");
const statusLine = byId("status");
const retry = byId("retry");
let hostname = "";

function errorMessage(id, text = "") {
  const element = byId(id);
  element.textContent = text;
  element.hidden = !text;
}

async function checkStatus() {
  retry.disabled = true;
  statusLine.dataset.state = "checking";
  statusLine.textContent = "正在检查本机 Codex…";
  errorMessage("connection-error");
  try {
    const reply = await chrome.runtime.sendMessage({ type: "status" });
    if (!reply?.ok) throw new Error(reply?.error || "请确认本机翻译助手已安装。");
    statusLine.dataset.state = "ready";
    statusLine.textContent = "本机 Codex 已连接";
  } catch (error) {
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
  if (area === "local" && (changes.enabled || changes.disabledSites)) loadSettings();
});

detectSite().then(loadSettings);
showShortcut();
checkStatus();
