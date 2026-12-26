import { mount as mountFolders } from "./folders.js";
import { mount as mountSystem } from "./system.js";

const PANEL_IDS = ["chat", "models", "online", "library", "downloads", "folders", "install", "system", "backup"];

// Optional modules are added by later milestones. A module that is missing is
// skipped silently. Each module exports mount(rootElement, hydra).
const OPTIONAL_MODULES = [
  { name: "chat", rootId: "chat-root" },
  { name: "install", rootId: "install-root" },
  { name: "models", rootId: "models-root" },
  { name: "online", rootId: "online-root" },
  { name: "library", rootId: "library-root" },
  { name: "backup", rootId: "backup-root" },
  { name: "downloads", rootId: "downloads-root" },
  { name: "suggestions", rootId: "suggestions-root" },
  { name: "harness", rootId: "harness-root" },
];

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function prefersReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      case "'": return "&#39;";
      default: return character;
    }
  });
}

function formatNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  return new Intl.NumberFormat("en-US").format(number);
}

function formatBytes(bytes, digits = 1) {
  const number = Number(bytes);
  if (!Number.isFinite(number) || number < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let index = 0;
  let value = number;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const factor = 10 ** digits;
  const rounded = index === 0 ? Math.round(value) : Math.round(value * factor) / factor;
  return `${rounded} ${units[index]}`;
}

function formatGB(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0 GB";
  return `${Math.round(number * 10) / 10} GB`;
}

function formatMBps(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0 MB/s";
  return `${Math.round(number * 100) / 100} MB/s`;
}

// ---------------------------------------------------------------------------
// API, toast, config cache
// ---------------------------------------------------------------------------

async function api(path, options = {}) {
  const method = options.method || "GET";
  const headers = { Accept: "application/json", ...(options.headers || {}) };
  if (method !== "GET" && method !== "HEAD" && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const init = { method, headers };
  if (options.body !== undefined) {
    init.body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
  }
  if (options.signal) init.signal = options.signal;

  let response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new Error("Could not reach the Hydra LLM Studio server. Is it still running?");
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!response.ok) {
    const message = data && typeof data === "object" && data.error ? data.error : `Request failed (${response.status}).`;
    throw new Error(message);
  }
  return data;
}

function toast(message, kind = "info") {
  const root = $("#toast-root");
  if (!root) return;
  const node = document.createElement("div");
  node.className = `toast toast-${kind}`;
  node.setAttribute("role", kind === "error" ? "alert" : "status");
  node.textContent = String(message);
  root.appendChild(node);
  const lifetime = kind === "error" ? 5200 : 3200;
  setTimeout(() => {
    node.classList.add("toast-leaving");
    setTimeout(() => node.remove(), 240);
  }, lifetime);
}

let configCache = null;
const configListeners = new Set();
const panelHooks = new Map();

async function getConfig(force = false) {
  if (!configCache || force) configCache = await api("/api/config");
  return configCache;
}

function setConfigCache(config) {
  configCache = config;
  for (const listener of configListeners) {
    try {
      listener(config);
    } catch (error) {
      console.error("[hydra] config listener failed:", error);
    }
  }
}

async function updateConfig(patch) {
  const config = await api("/api/config", { method: "PATCH", body: patch });
  setConfigCache(config);
  return config;
}

function onConfigChange(listener) {
  configListeners.add(listener);
  return () => configListeners.delete(listener);
}

function registerPanel(id, hooks = {}) {
  if (!PANEL_IDS.includes(id)) return;
  panelHooks.set(id, hooks);
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function activatePanel(id, { updateHash = true, scroll = true } = {}) {
  const panelId = PANEL_IDS.includes(id) ? id : "chat";
  let activeButton = null;
  for (const button of $$(".tab")) {
    const selected = button.dataset.panel === panelId;
    if (selected) activeButton = button;
    button.classList.toggle("is-active", selected);
    button.setAttribute("aria-selected", selected ? "true" : "false");
    button.tabIndex = selected ? 0 : -1;
  }
  for (const candidate of PANEL_IDS) {
    const panel = document.getElementById(`panel-${candidate}`);
    if (panel) panel.hidden = candidate !== panelId;
  }
  if (updateHash && location.hash !== `#${panelId}`) {
    history.replaceState(null, "", `#${panelId}`);
  }
  if (activeButton) {
    const label = activeButton.textContent.trim() || panelId;
    document.title = `Hydra LLM Studio — ${label}`;
    activeButton.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  if (scroll) {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }
  const hooks = panelHooks.get(panelId);
  if (hooks && typeof hooks.onShow === "function") {
    try {
      const result = hooks.onShow(document.getElementById(`panel-${panelId}`));
      if (result && typeof result.catch === "function") {
        result.catch((error) => console.error("[hydra] panel onShow failed:", error));
      }
    } catch (error) {
      console.error("[hydra] panel onShow failed:", error);
    }
  }
}

function setupTabs() {
  for (const button of $$(".tab")) {
    button.addEventListener("click", () => activatePanel(button.dataset.panel || "chat"));
  }

  const tablist = $(".tabs");
  if (tablist) {
    tablist.addEventListener("keydown", (event) => {
      const current = event.target instanceof Element ? event.target.closest(".tab") : null;
      if (!current) return;
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const tabs = $$(".tab");
      const index = tabs.indexOf(current);
      if (index < 0) return;
      let nextIndex = index;
      if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = tabs.length - 1;
      const next = tabs[nextIndex];
      activatePanel(next.dataset.panel || "chat");
      next.focus();
    });
  }

  const skipLink = $(".skip-link");
  if (skipLink) {
    skipLink.addEventListener("click", (event) => {
      const main = document.getElementById("main");
      if (!main) return;
      event.preventDefault();
      main.focus();
    });
  }

  window.addEventListener("hashchange", () => {
    const id = location.hash.replace(/^#/, "");
    if (PANEL_IDS.includes(id)) activatePanel(id, { updateHash: false });
  });
}

// ---------------------------------------------------------------------------
// Optional panel modules
// ---------------------------------------------------------------------------

async function loadOptionalModule({ name, rootId }) {
  const root = document.getElementById(rootId);
  if (!root) return;
  try {
    const probe = await fetch(`./${name}.js`, { method: "HEAD", cache: "no-store" });
    if (!probe.ok) return;
    const module = await import(`./${name}.js`);
    if (typeof module.mount === "function") await module.mount(root, window.Hydra);
  } catch (error) {
    console.warn(`[hydra] Optional module "${name}" did not load:`, error);
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function loadEnvBadge() {
  const badge = $("#env-badge");
  if (!badge) return;
  try {
    const info = await api("/api/system");
    badge.hidden = false;
    badge.textContent = info.inDocker ? "Docker" : "Local";
    badge.className = `badge ${info.inDocker ? "badge-info" : "badge-ok"}`;
    badge.title = info.inDocker ? "Running in Docker" : "Running on this computer";
  } catch {
    // the System panel reports problems; no need to show anything here
  }
}

async function init() {
  window.Hydra = {
    api,
    toast,
    escapeHtml,
    formatBytes,
    formatGB,
    formatMBps,
    formatNumber,
    getConfig,
    setConfigCache,
    updateConfig,
    onConfigChange,
    registerPanel,
    getPanelElement: (id) => document.getElementById(`panel-${id}`),
  };

  setupTabs();

  mountFolders($("#folders-root"), window.Hydra);
  mountSystem($("#system-root"), window.Hydra);

  await Promise.all(OPTIONAL_MODULES.map((module) => loadOptionalModule(module)));

  const initial = location.hash.replace(/^#/, "");
  activatePanel(PANEL_IDS.includes(initial) ? initial : "chat", { scroll: false });

  loadEnvBadge();
}

init().catch((error) => {
  console.error("[hydra] failed to start the UI:", error);
  const main = $("main");
  if (main) {
    main.insertAdjacentHTML(
      "afterbegin",
      `<div class="notice notice-error"><strong>The UI failed to start.</strong> ${escapeHtml(error && error.message ? error.message : error)}</div>`,
    );
  }
});
