// Chat harness: separate chats with per-chat model memory, model settings,
// an optional scoped workspace, chat compaction and llama-server control.

const LAST_MODEL_KEY = "hydra.chat.lastModel";
const PENDING_CHAT_KEY = "hydra.chat.pendingModel";
const CHAT_PROVIDER_IDS = ["ollama", "llamacpp", "openrouter", "freellmapi", "anthropic", "openai"];
const PROVIDER_NAMES = {
  ollama: "Ollama",
  llamacpp: "llama.cpp server",
  openrouter: "OpenRouter",
  freellmapi: "FreeLLMAPI",
  anthropic: "Claude (Anthropic)",
  openai: "OpenAI",
};

const ICON_PATHS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  sliders: '<path d="M4 6h9M18 6h2M4 12h3M12 12h8M4 18h11"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  server: '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.5h.01M8 16.5h.01"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>',
  pencil: '<path d="M4 20h4l10-10-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4 7h16M9 7V5h6v2M6 7l1 12h10l1-12M10 11v5M14 11v5"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.9-4M4 13a8 8 0 0 0 14.9 4"/><path d="M4 5v4h4M20 19v-4h-4"/>',
  play: '<path d="M7 5v14l12-7-12-7Z"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  copy: '<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/>',
  sparkles: '<path d="m12 3 1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3Z"/><path d="m18.5 15 .9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9.9-2.1Z"/>',
  tools: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 19h16"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="M12 12 4 7.5M12 12l8-4.5M12 12v9"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  chat: '<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4V6Z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};

function icon(name, size = 15) {
  return `<svg class="chat-icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name] || ""}</svg>`;
}

function formatStamp(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function providerName(id) {
  return PROVIDER_NAMES[id] || String(id || "");
}

function parseOptionValue(value) {
  const index = typeof value === "string" ? value.indexOf("::") : -1;
  if (index < 0) return null;
  const provider = value.slice(0, index);
  const model = value.slice(index + 2);
  if (!provider || !model) return null;
  return { provider, model };
}

function optionValue(selection) {
  return selection ? `${selection.provider}::${selection.model}` : "";
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultSettings() {
  return {
    systemPrompt: "",
    temperature: 0.7,
    topP: 0.9,
    topK: 40,
    maxTokens: 0,
    contextSize: 8192,
    seed: null,
    maxSteps: 6,
  };
}

function estimateTextTokens(text) {
  const value = String(text ?? "");
  if (!value) return 0;
  return Math.max(1, Math.ceil(value.length / 4));
}

function folderLabel(path) {
  const clean = String(path || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = clean.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : clean || String(path || "");
}

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, registerPanel } = hydra;

  root.innerHTML = `
    <div class="chat-shell" id="chat-shell">
      <aside class="chat-sidebar" aria-label="Chats">
        <div class="chat-sidebar-head">
          <div class="chat-sidebar-title">
            <span class="chat-sidebar-label">Chats</span>
            <span class="chat-sidebar-count" id="chat-count" hidden></span>
          </div>
          <button type="button" class="btn btn-primary btn-small chat-new-btn" id="chat-new">${icon("plus")}<span>New chat</span></button>
        </div>
        <div class="chat-list" id="chat-list">
          <p class="chat-list-empty muted small">Loading chats…</p>
        </div>
        <p class="chat-sidebar-foot muted small">${icon("lock")}<span>Saved on this computer. Each chat keeps its model, settings and workspace.</span></p>
      </aside>

      <section class="chat-main" aria-label="Conversation">
        <header class="chat-head">
          <div class="chat-title-wrap">
            <h2 id="chat-title">New chat</h2>
            <span class="badge badge-info" id="chat-model-badge" hidden></span>
            <span class="badge badge-muted" id="chat-workspace-badge" hidden></span>
          </div>
          <div class="chat-head-actions">
            <div class="chat-head-group" role="group" aria-label="Chat panels">
              <button type="button" class="btn btn-ghost btn-small" id="chat-workspace-toggle" aria-expanded="false" aria-controls="chat-workspace-panel" title="Give the model a workspace folder">${icon("folder")}<span>Workspace</span></button>
              <button type="button" class="btn btn-ghost btn-small" id="chat-settings-toggle" aria-expanded="false" aria-controls="chat-settings-panel" title="System prompt, temperature, context and other model options">${icon("sliders")}<span>Settings</span></button>
              <button type="button" class="btn btn-ghost btn-small" id="chat-server-toggle" aria-expanded="false" aria-controls="chat-settings" title="Local server URL and llama-server path">${icon("server")}<span>Server</span></button>
            </div>
            <div class="chat-head-group" role="group" aria-label="Chat actions">
              <button type="button" class="btn btn-ghost btn-small" id="chat-compact" hidden title="Replace older messages with a summary">${icon("layers")}<span id="chat-compact-label">Compact</span></button>
              <button type="button" class="icon-btn chat-icon-action" id="chat-rename" aria-label="Rename chat" title="Rename chat" hidden>${icon("pencil")}</button>
              <button type="button" class="icon-btn chat-icon-action chat-icon-danger" id="chat-delete" aria-label="Delete chat" title="Delete chat" hidden>${icon("trash")}</button>
            </div>
          </div>
        </header>

        <div class="chat-models-bar">
          <label for="chat-model-select" class="chat-model-label">Model</label>
          <div class="chat-model-picker">
            <select id="chat-model-select" class="chat-model-select" aria-label="Model"></select>
          </div>
          <div class="chat-model-actions">
            <button type="button" class="btn btn-ghost btn-small" id="chat-refresh-models" title="Check local servers and online providers again">${icon("refresh")}<span>Refresh</span></button>
            <button type="button" class="btn btn-small" id="chat-llama-toggle" aria-expanded="false" aria-controls="chat-llama-panel">${icon("play")}<span>Start llama-server</span></button>
            <a class="chat-install-link" href="#install">Install tools</a>
          </div>
        </div>

        <form class="chat-rename-form chat-drawer" id="chat-rename-form" hidden>
          <div class="chat-rename-row">
            <input type="text" id="chat-rename-input" maxlength="80" aria-label="Chat title" autocomplete="off">
            <button type="submit" class="btn btn-primary btn-small">Save</button>
            <button type="button" class="btn btn-ghost btn-small" id="chat-rename-cancel">Cancel</button>
          </div>
        </form>

        <div class="chat-workspace-panel chat-drawer" id="chat-workspace-panel" hidden>
          <div class="chat-drawer-head">
            <div>
              <p class="chat-panel-label">Workspace folder</p>
              <p class="muted small chat-drawer-sub">Optional. With a workspace, the model can use workspace tools to list, read and write files inside this one folder. Paths outside it are refused.</p>
            </div>
            <button type="button" class="btn btn-ghost btn-small" id="chat-workspace-close">Close</button>
          </div>
          <div class="chat-workspace-row">
            <code class="path-value" id="chat-workspace-path">None</code>
            <button type="button" class="btn btn-primary btn-small" id="chat-workspace-choose">Choose folder</button>
            <button type="button" class="btn btn-ghost btn-small" id="chat-workspace-clear">Clear</button>
          </div>
        </div>

        <div class="chat-settings-panel chat-drawer" id="chat-settings-panel" hidden>
          <div class="chat-drawer-head">
            <div>
              <p class="chat-panel-label">Chat settings</p>
              <p class="muted small chat-drawer-sub">Model options for this chat. Press Save settings to apply changes.</p>
            </div>
            <button type="button" class="btn btn-ghost btn-small" id="chat-settings-close">Close</button>
          </div>
          <div class="chat-settings-grid">
            <label class="chat-field chat-field-wide">
              <span>System prompt</span>
              <textarea id="chat-setting-system" rows="3" maxlength="8000" placeholder="Optional. Tell the model how to act in this chat."></textarea>
            </label>
            <label class="chat-field">
              <span>Temperature <output id="chat-out-temperature">0.70</output></span>
              <input type="range" id="chat-setting-temperature" min="0" max="2" step="0.05">
            </label>
            <label class="chat-field">
              <span>Top P <output id="chat-out-topp">0.90</output></span>
              <input type="range" id="chat-setting-topp" min="0" max="1" step="0.01">
            </label>
            <label class="chat-field">
              <span>Top K (Ollama) <output id="chat-out-topk">40</output></span>
              <input type="range" id="chat-setting-topk" min="0" max="200" step="1">
            </label>
            <label class="chat-field">
              <span>Max tokens per reply (0 = no limit)</span>
              <input type="number" id="chat-setting-maxtokens" min="0" max="131072" step="64" inputmode="numeric">
            </label>
            <label class="chat-field">
              <span>Seed (empty = random)</span>
              <input type="number" id="chat-setting-seed" min="0" max="2147483647" step="1" placeholder="Random" inputmode="numeric">
            </label>
            <label class="chat-field chat-field-wide">
              <span>Context size <output id="chat-out-context">8192 tokens</output></span>
              <input type="range" id="chat-setting-context" min="512" max="131072" step="512">
            </label>
            <div class="chat-estimate chat-field-wide" id="chat-context-preview"></div>
            <label class="chat-field chat-field-wide">
              <span>Max tool steps <output id="chat-out-steps">6</output></span>
              <input type="range" id="chat-setting-steps" min="1" max="20" step="1">
            </label>
            <div class="chat-estimate chat-field-wide" id="chat-steps-preview"></div>
          </div>
          <div class="chat-settings-actions">
            <button type="button" class="btn btn-primary btn-small" id="chat-settings-save">Save settings</button>
            <button type="button" class="btn btn-ghost btn-small" id="chat-settings-reset">Reset to defaults</button>
            <span class="muted small" id="chat-settings-note"></span>
          </div>
        </div>

        <div class="chat-settings chat-drawer" id="chat-settings" hidden>
          <div class="chat-drawer-head">
            <div>
              <p class="chat-panel-label">Chat server</p>
              <p class="muted small chat-drawer-sub">Ollama is found automatically. Point chat at llama.cpp, LM Studio, Jan or vLLM here.</p>
            </div>
            <button type="button" class="btn btn-ghost btn-small" id="chat-server-close">Close</button>
          </div>
          <div class="chat-server-group">
            <label for="chat-llamacpp-url" class="chat-settings-label">Server URL</label>
            <div class="chat-settings-row">
              <input type="url" id="chat-llamacpp-url" placeholder="http://127.0.0.1:8081" spellcheck="false" autocomplete="off">
              <button type="button" class="btn btn-small btn-primary" id="chat-settings-url-save">Save URL</button>
              <button type="button" class="btn btn-small btn-ghost" id="chat-settings-url-reset">Reset</button>
            </div>
            <p class="muted small chat-status-line" id="chat-settings-status"></p>
          </div>
          <div class="chat-server-group">
            <label for="chat-llama-bin" class="chat-settings-label">llama-server binary path (optional)</label>
            <div class="chat-settings-row">
              <input type="text" id="chat-llama-bin" placeholder="Found automatically: llama-server or llama" spellcheck="false" autocomplete="off">
              <button type="button" class="btn btn-small btn-primary" id="chat-llama-bin-save">Save path</button>
            </div>
            <p class="muted small chat-status-line" id="chat-llama-bin-status"></p>
          </div>
          <p class="muted small chat-server-help">Examples: llama.cpp <code>llama-server -m model.gguf --port 8081</code> · LM Studio <code>http://127.0.0.1:1234/v1</code> · Jan <code>http://127.0.0.1:1337/v1</code>. Use <strong>Start llama-server</strong> above to launch a GGUF model from your library. Online providers (OpenRouter, FreeLLMAPI, Claude, OpenAI) use keys from the <a href="#online">Online</a> tab.</p>
        </div>

        <div class="chat-llama-panel chat-drawer" id="chat-llama-panel" hidden>
          <div class="chat-llama-head">
            <div class="chat-drawer-title">
              <span class="chat-panel-label">Managed llama-server</span>
              <span class="badge badge-muted" id="chat-llama-status">Not checked</span>
            </div>
            <button type="button" class="btn btn-ghost btn-small" id="chat-llama-close">Close</button>
          </div>
          <p class="muted small chat-llama-binary" id="chat-llama-binary"></p>
          <div class="chat-llama-grid">
            <label class="chat-field">
              <span>GGUF model from your library</span>
              <select id="chat-llama-model"></select>
            </label>
            <label class="chat-field">
              <span>Port</span>
              <input type="number" id="chat-llama-port" min="1024" max="65535" step="1" inputmode="numeric">
            </label>
            <label class="chat-field">
              <span>Context size (tokens)</span>
              <input type="number" id="chat-llama-context" min="512" max="1048576" step="512" inputmode="numeric">
            </label>
            <div class="chat-llama-actions">
              <button type="button" class="btn btn-primary btn-small" id="chat-llama-start">Start llama-server</button>
              <button type="button" class="btn btn-danger btn-small" id="chat-llama-stop" hidden>Stop llama-server</button>
            </div>
          </div>
          <p class="muted small chat-llama-help">Hydra LLM Studio starts <code>llama-server -m &lt;model&gt; --host 127.0.0.1 --port &lt;port&gt; -c &lt;context&gt;</code> (or <code>llama serve</code> when the new llama command is installed). Chat switches to the new local URL when the server is ready. The server stops when Hydra LLM Studio closes.</p>
          <pre class="chat-llama-output" id="chat-llama-output" hidden></pre>
        </div>

        <div class="chat-model-hint" id="chat-model-hint" hidden></div>

        <div class="chat-messages" id="chat-messages"></div>
        <p class="sr-only" id="chat-announcer" role="status" aria-live="polite"></p>

        <form class="chat-composer" id="chat-composer" novalidate>
          <textarea id="chat-input" rows="2" placeholder="Pick a model, then ask something…" aria-label="Message" maxlength="32000"></textarea>
          <div class="chat-composer-actions">
            <span class="muted small chat-composer-hint">Enter sends · Shift+Enter adds a line</span>
            <button type="submit" class="btn btn-primary" id="chat-send">${icon("send")}<span>Send</span></button>
            <button type="button" class="btn btn-danger" id="chat-stop" hidden>${icon("stop")}<span>Stop</span></button>
          </div>
        </form>
      </section>
    </div>
  `;

  const modalRoot = document.getElementById("modal-root");
  let pickerReturnFocus = null;

  const els = {
    sidebar: root.querySelector("#chat-shell"),
    newBtn: root.querySelector("#chat-new"),
    list: root.querySelector("#chat-list"),
    count: root.querySelector("#chat-count"),
    title: root.querySelector("#chat-title"),
    modelBadge: root.querySelector("#chat-model-badge"),
    workspaceBadge: root.querySelector("#chat-workspace-badge"),
    compactBtn: root.querySelector("#chat-compact"),
    compactLabel: root.querySelector("#chat-compact-label"),
    renameBtn: root.querySelector("#chat-rename"),
    deleteBtn: root.querySelector("#chat-delete"),
    workspaceToggle: root.querySelector("#chat-workspace-toggle"),
    workspaceClose: root.querySelector("#chat-workspace-close"),
    settingsToggle: root.querySelector("#chat-settings-toggle"),
    settingsClose: root.querySelector("#chat-settings-close"),
    serverToggle: root.querySelector("#chat-server-toggle"),
    serverClose: root.querySelector("#chat-server-close"),
    main: root.querySelector(".chat-main"),
    renameForm: root.querySelector("#chat-rename-form"),
    renameInput: root.querySelector("#chat-rename-input"),
    renameCancel: root.querySelector("#chat-rename-cancel"),
    workspacePanel: root.querySelector("#chat-workspace-panel"),
    workspacePath: root.querySelector("#chat-workspace-path"),
    workspaceChoose: root.querySelector("#chat-workspace-choose"),
    workspaceClear: root.querySelector("#chat-workspace-clear"),
    settingsPanel: root.querySelector("#chat-settings-panel"),
    setSystem: root.querySelector("#chat-setting-system"),
    setTemperature: root.querySelector("#chat-setting-temperature"),
    setTopP: root.querySelector("#chat-setting-topp"),
    setTopK: root.querySelector("#chat-setting-topk"),
    setMaxTokens: root.querySelector("#chat-setting-maxtokens"),
    setSeed: root.querySelector("#chat-setting-seed"),
    setContext: root.querySelector("#chat-setting-context"),
    setSteps: root.querySelector("#chat-setting-steps"),
    outTemperature: root.querySelector("#chat-out-temperature"),
    outTopP: root.querySelector("#chat-out-topp"),
    outTopK: root.querySelector("#chat-out-topk"),
    outContext: root.querySelector("#chat-out-context"),
    outSteps: root.querySelector("#chat-out-steps"),
    contextPreview: root.querySelector("#chat-context-preview"),
    stepsPreview: root.querySelector("#chat-steps-preview"),
    settingsSave: root.querySelector("#chat-settings-save"),
    settingsReset: root.querySelector("#chat-settings-reset"),
    settingsNote: root.querySelector("#chat-settings-note"),
    serverPanel: root.querySelector("#chat-settings"),
    llamacppInput: root.querySelector("#chat-llamacpp-url"),
    llamacppSave: root.querySelector("#chat-settings-url-save"),
    llamacppReset: root.querySelector("#chat-settings-url-reset"),
    settingsStatus: root.querySelector("#chat-settings-status"),
    llamaBinInput: root.querySelector("#chat-llama-bin"),
    llamaBinSave: root.querySelector("#chat-llama-bin-save"),
    llamaBinStatus: root.querySelector("#chat-llama-bin-status"),
    modelSelect: root.querySelector("#chat-model-select"),
    refreshModels: root.querySelector("#chat-refresh-models"),
    llamaToggle: root.querySelector("#chat-llama-toggle"),
    llamaPanel: root.querySelector("#chat-llama-panel"),
    llamaStatus: root.querySelector("#chat-llama-status"),
    llamaBinary: root.querySelector("#chat-llama-binary"),
    llamaClose: root.querySelector("#chat-llama-close"),
    llamaModel: root.querySelector("#chat-llama-model"),
    llamaPort: root.querySelector("#chat-llama-port"),
    llamaContext: root.querySelector("#chat-llama-context"),
    llamaStart: root.querySelector("#chat-llama-start"),
    llamaStop: root.querySelector("#chat-llama-stop"),
    llamaOutput: root.querySelector("#chat-llama-output"),
    modelHint: root.querySelector("#chat-model-hint"),
    messages: root.querySelector("#chat-messages"),
    announcer: root.querySelector("#chat-announcer"),
    composer: root.querySelector("#chat-composer"),
    input: root.querySelector("#chat-input"),
    send: root.querySelector("#chat-send"),
    stop: root.querySelector("#chat-stop"),
  };

  const state = {
    chats: [],
    chat: null,
    models: null,
    modelsLoading: true,
    modelsError: "",
    selected: null,
    streaming: false,
    streamText: "",
    streamTools: [],
    streamNotice: "",
    pendingUser: null,
    abort: null,
    renameOpen: false,
    workspaceOpen: false,
    settingsOpen: false,
    serverOpen: false,
    llamaOpen: false,
    settingsDirty: false,
    compacting: false,
    loading: true,
    draftSettings: defaultSettings(),
    draftWorkspace: null,
    picker: null,
    llamaStatus: null,
    llamaBinary: null,
    llamaModels: [],
    llamaBusy: false,
    llamaPollTimer: null,
  };

  let loadedOnce = false;

  // -------------------------------------------------------------------------
  // Stored last model choice (for new chats only; each chat keeps its own)
  // -------------------------------------------------------------------------

  function loadLastChoice() {
    try {
      const raw = localStorage.getItem(LAST_MODEL_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && CHAT_PROVIDER_IDS.includes(parsed.provider) && typeof parsed.model === "string" && parsed.model) {
        return { provider: parsed.provider, model: parsed.model };
      }
    } catch {
      // ignore bad storage
    }
    return null;
  }

  function saveLastChoice(selection) {
    try {
      localStorage.setItem(LAST_MODEL_KEY, JSON.stringify(selection));
    } catch {
      // ignore storage errors
    }
  }

  /** Take a model choice passed from the Online screen (for example "Use in Chat"). */
  function takePendingChoice() {
    try {
      const raw = localStorage.getItem(PENDING_CHAT_KEY);
      if (!raw) return null;
      localStorage.removeItem(PENDING_CHAT_KEY);
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        CHAT_PROVIDER_IDS.includes(parsed.provider) &&
        typeof parsed.model === "string" &&
        parsed.model.trim()
      ) {
        return { provider: parsed.provider, model: parsed.model.trim() };
      }
    } catch {
      // ignore bad storage
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Settings and workspace helpers
  // -------------------------------------------------------------------------

  function activeSettings() {
    if (state.chat && state.chat.settings) return { ...defaultSettings(), ...state.chat.settings };
    return { ...state.draftSettings };
  }

  function activeWorkspace() {
    return state.chat ? state.chat.workspace || null : state.draftWorkspace || null;
  }

  function eligibleMessages() {
    const messages = state.chat && Array.isArray(state.chat.messages) ? state.chat.messages : [];
    return messages.filter((message) => message.error !== true && String(message.content || "").trim().length > 0);
  }

  function workspaceNoteEstimate(root) {
    return [
      `This chat is scoped to the workspace folder: ${root}`,
      "You can use the workspace_list, workspace_read and workspace_write tools to inspect and change files in that folder.",
      "Tool paths are relative to the workspace folder. Files must be small (64 KB to read, 128 KB to write). Do not try to access files outside the workspace.",
    ].join(" ");
  }

  function estimateChatTokens() {
    const systemPrompt = state.settingsOpen ? String(els.setSystem.value || "").trim() : String(activeSettings().systemPrompt || "").trim();
    const systemParts = [];
    if (systemPrompt) systemParts.push(systemPrompt);
    const workspace = activeWorkspace();
    if (workspace) systemParts.push(workspaceNoteEstimate(workspace));
    let total = estimateTextTokens(systemParts.join("\n\n"));
    for (const message of eligibleMessages()) total += estimateTextTokens(message.content);
    return total;
  }

  function syncSettingOutputs() {
    const temperature = Number(els.setTemperature.value);
    const topP = Number(els.setTopP.value);
    const topK = Number(els.setTopK.value);
    const contextSize = Math.round(Number(els.setContext.value) || 0);
    const steps = Math.round(Number(els.setSteps.value) || 0);
    els.outTemperature.textContent = Number.isFinite(temperature) ? temperature.toFixed(2) : "0.70";
    els.outTopP.textContent = Number.isFinite(topP) ? topP.toFixed(2) : "0.90";
    els.outTopK.textContent = Number.isFinite(topK) ? String(topK) : "40";
    els.outContext.textContent = `${contextSize.toLocaleString()} tokens`;
    els.outSteps.textContent = String(steps);

    const chatTokens = estimateChatTokens();
    const percent = contextSize > 0 ? Math.round((chatTokens / contextSize) * 100) : 0;
    const savedContext = Number(state.chat ? state.chat.settings?.contextSize : state.draftSettings.contextSize) || 8192;
    let contextText = `Current chat: about ${chatTokens.toLocaleString()} tokens including the system prompt and workspace note. With a context of ${contextSize.toLocaleString()} tokens, this chat is about ${percent}% full before saving.`;
    if (state.settingsDirty && savedContext !== contextSize) {
      contextText += ` Saved value: ${savedContext.toLocaleString()} tokens.`;
    }
    if (chatTokens > contextSize) {
      contextText += " Older messages will be left out on the next message. Compact the chat to keep its key points.";
    }
    els.contextPreview.textContent = contextText;
    els.contextPreview.classList.toggle("is-warn", chatTokens > contextSize || percent >= 90);

    const workspace = activeWorkspace();
    let stepsText = `Tool steps: up to ${steps} workspace ${steps === 1 ? "round" : "rounds"} per reply. One file read can add up to 64 KB (about 16,000 tokens) to the prompt, so large tool results can fill the context.`;
    if (workspace) stepsText += ` Workspace: ${folderLabel(workspace)}.`;
    else stepsText += " No workspace is set, so tools stay off.";
    els.stepsPreview.textContent = stepsText;
  }

  function populateSettingInputs() {
    const settings = activeSettings();
    els.setSystem.value = settings.systemPrompt || "";
    els.setTemperature.value = String(settings.temperature);
    els.setTopP.value = String(settings.topP);
    els.setTopK.value = String(settings.topK);
    els.setMaxTokens.value = String(settings.maxTokens);
    els.setSeed.value = settings.seed === null || settings.seed === undefined ? "" : String(settings.seed);
    els.setContext.value = String(settings.contextSize);
    els.setSteps.value = String(settings.maxSteps);
    state.settingsDirty = false;
    syncSettingOutputs();
  }

  function readSettingInputs() {
    const settings = defaultSettings();
    settings.systemPrompt = els.setSystem.value.trim();
    if (settings.systemPrompt.length > 8000) throw new Error("System prompt is too long (8000 characters max).");

    const temperature = Number(els.setTemperature.value);
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw new Error("Temperature must be from 0 to 2.");
    settings.temperature = Math.round(temperature * 100) / 100;

    const topP = Number(els.setTopP.value);
    if (!Number.isFinite(topP) || topP < 0 || topP > 1) throw new Error("Top P must be from 0 to 1.");
    settings.topP = Math.round(topP * 100) / 100;

    const topK = Number(els.setTopK.value);
    if (!Number.isInteger(topK) || topK < 0 || topK > 200) throw new Error("Top K must be a whole number from 0 to 200.");
    settings.topK = topK;

    const maxTokensRaw = String(els.setMaxTokens.value ?? "").trim();
    const maxTokens = maxTokensRaw === "" ? 0 : Number(maxTokensRaw);
    if (!Number.isInteger(maxTokens) || maxTokens < 0 || maxTokens > 131072) throw new Error("Max tokens must be a whole number from 0 to 131072.");
    settings.maxTokens = maxTokens;

    const seedRaw = String(els.setSeed.value ?? "").trim();
    if (seedRaw === "") {
      settings.seed = null;
    } else {
      const seed = Number(seedRaw);
      if (!Number.isInteger(seed) || seed < 0 || seed > 2147483647) throw new Error("Seed must be a whole number from 0 to 2147483647, or empty for random.");
      settings.seed = seed;
    }

    const contextSize = Number(els.setContext.value);
    if (!Number.isInteger(contextSize) || contextSize < 512 || contextSize > 131072) throw new Error("Context size must be a whole number from 512 to 131072.");
    settings.contextSize = contextSize;

    const maxSteps = Number(els.setSteps.value);
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 20) throw new Error("Max tool steps must be a whole number from 1 to 20.");
    settings.maxSteps = maxSteps;

    return settings;
  }

  // -------------------------------------------------------------------------
  // Model helpers
  // -------------------------------------------------------------------------

  function collectAvailable() {
    const available = [];
    if (state.models && Array.isArray(state.models.backends)) {
      for (const backend of state.models.backends) {
        for (const model of backend.models || []) {
          available.push({
            provider: backend.id,
            model: model.id,
            sizeBytes: typeof model.sizeBytes === "number" && model.sizeBytes > 0 ? model.sizeBytes : 0,
          });
        }
      }
    }
    return available;
  }

  function pickDefaultModel() {
    const last = loadLastChoice();
    const available = collectAvailable();
    if (last && available.some((item) => item.provider === last.provider && item.model === last.model)) {
      return { provider: last.provider, model: last.model };
    }
    if (available.length) {
      // Prefer a model that a running server already loaded, then the smallest
      // model, so a new user does not start with a large model by accident.
      const loaded = available.find((item) => item.provider === "llamacpp");
      if (loaded) return { provider: loaded.provider, model: loaded.model };
      const sized = available.filter((item) => item.sizeBytes > 0).sort((a, b) => a.sizeBytes - b.sizeBytes);
      const pick = sized[0] || available[0];
      return { provider: pick.provider, model: pick.model };
    }
    // Keep the last choice visible even when its server is down.
    return last;
  }

  function summaryFromChat(chat) {
    return {
      id: chat.id,
      title: chat.title,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      provider: chat.provider,
      model: chat.model,
      workspace: chat.workspace || null,
      messageCount: Array.isArray(chat.messages) ? chat.messages.length : 0,
    };
  }

  function upsertSummary(chat) {
    const summary = summaryFromChat(chat);
    const rest = state.chats.filter((item) => item.id !== chat.id);
    return [summary, ...rest].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  // -------------------------------------------------------------------------
  // Safe text rendering: escape first, then add code blocks, inline code, bold
  // -------------------------------------------------------------------------

  function inlineFormat(escaped) {
    return escaped
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  }

  function renderText(text) {
    const raw = String(text ?? "");
    const parts = raw.split("```");
    if (parts.length === 1) {
      return `<p class="chat-text">${inlineFormat(escapeHtml(raw))}</p>`;
    }
    let html = "";
    for (let index = 0; index < parts.length; index += 1) {
      const chunk = parts[index];
      if (index % 2 === 1) {
        let language = "";
        let code = chunk;
        const newline = chunk.indexOf("\n");
        if (newline >= 0) {
          const first = chunk.slice(0, newline).trim();
          if (/^[A-Za-z0-9_+.#-]{0,24}$/.test(first)) {
            language = first;
            code = chunk.slice(newline + 1);
          }
        }
        html += `
          <div class="chat-code">
            <div class="chat-code-head">
              <span>${escapeHtml(language || "code")}</span>
              <button type="button" class="btn btn-ghost btn-small" data-chat-copy-code>Copy</button>
            </div>
            <pre><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>
          </div>`;
      } else if (chunk.trim()) {
        html += `<p class="chat-text">${inlineFormat(escapeHtml(chunk.trim()))}</p>`;
      }
    }
    return html;
  }

  function messageHtml(message) {
    const role = message.role === "user" ? "user" : "assistant";
    const isError = message.error === true;
    const isSummary = message.summary === true;
    const who = isSummary ? "Chat summary" : role === "user" ? "You" : "Model";
    const rawContent = String(message.content ?? "");
    const stamp = formatStamp(message.createdAt);
    const modelLine = role === "assistant" && message.model && !isSummary
      ? `<span class="chat-msg-model">${escapeHtml(providerName(message.provider))} · ${escapeHtml(message.model)}</span>`
      : "";
    const summaryBadge = isSummary ? `<span class="badge badge-info">compacted</span>` : "";
    let body;
    if (role === "assistant" && !isError && !isSummary && !rawContent.trim()) {
      body = `<p class="chat-text chat-thinking">(The model returned an empty reply.)</p>`;
    } else {
      body = renderText(rawContent);
    }
    const tools = Array.isArray(message.toolsUsed) && message.toolsUsed.length
      ? `<div class="chat-msg-tools">Workspace tools: ${escapeHtml(message.toolsUsed.join(" · "))}</div>`
      : "";
    const truncated = message.finishReason === "length" || message.finishReason === "max_tokens"
      ? `<div class="chat-msg-warn">Stopped at the token limit. Raise Max tokens in Chat settings or ask the model to continue.</div>`
      : "";
    const summaryNote = isSummary ? `<div class="chat-msg-tools">Older messages were replaced by this summary.</div>` : "";
    const classes = `chat-msg chat-msg-${role}${isError ? " chat-msg-error" : ""}${isSummary ? " chat-msg-summary" : ""}`;
    const copyButton = rawContent.trim()
      ? `<button type="button" class="chat-msg-copy" data-chat-copy-message="${escapeHtml(rawContent)}" aria-label="Copy message" title="Copy message">${icon("copy", 13)}</button>`
      : "";
    return `
      <article class="${classes}">
        <header class="chat-msg-head">
          <span class="chat-avatar chat-avatar-${role}" aria-hidden="true">${icon(role === "user" ? "user" : "sparkles", 13)}</span>
          <span class="chat-msg-who">${who}</span>
          ${summaryBadge}
          ${modelLine}
          ${stamp ? `<span class="chat-msg-time">${escapeHtml(stamp)}</span>` : ""}
          ${copyButton}
        </header>
        <div class="chat-msg-body">${body}</div>
        ${tools}
        ${summaryNote}
        ${truncated}
      </article>`;
  }

  function emptyStateHtml() {
    return `
      <div class="chat-empty">
        <div class="chat-empty-hero">
          <span class="chat-empty-icon" aria-hidden="true">${icon("sparkles", 22)}</span>
          <p class="chat-empty-eyebrow">Ready when you are</p>
          <h3>Chat with any model, local or online</h3>
          <p class="chat-empty-lead">Pick a model above, type a message, and press Send. Each chat keeps its own model, settings, history and optional workspace folder.</p>
        </div>
        <div class="chat-quick-grid" role="group" aria-label="Set up a model">
          <a class="chat-quick-card" href="#install">
            <span class="chat-quick-icon" aria-hidden="true">${icon("tools", 18)}</span>
            <span class="chat-quick-text"><strong>Install tools</strong><span>Ollama, llama.cpp, LM Studio or Jan</span></span>
            ${icon("arrow", 14)}
          </a>
          <a class="chat-quick-card" href="#models">
            <span class="chat-quick-icon" aria-hidden="true">${icon("box", 18)}</span>
            <span class="chat-quick-text"><strong>Get a model</strong><span>Browse GGUF and Ollama models</span></span>
            ${icon("arrow", 14)}
          </a>
          <a class="chat-quick-card" href="#online">
            <span class="chat-quick-icon" aria-hidden="true">${icon("globe", 18)}</span>
            <span class="chat-quick-text"><strong>Use an online model</strong><span>OpenRouter, Claude, OpenAI with your key</span></span>
            ${icon("arrow", 14)}
          </a>
        </div>
        <div class="chat-empty-tips">
          <span class="chat-empty-tip-label">Try a starter</span>
          <div class="chat-prompt-chips">
            <button type="button" class="chat-prompt-chip" data-chat-prompt="Explain how neural networks learn, in simple terms.">Explain a concept</button>
            <button type="button" class="chat-prompt-chip" data-chat-prompt="Write a short Python script that renames files in a folder.">Write a script</button>
            <button type="button" class="chat-prompt-chip" data-chat-prompt="Summarize the main idea of this text: ">Summarize text</button>
          </div>
        </div>
        <p class="chat-empty-foot muted small">Tip: open <strong>Settings</strong> above for the system prompt and context size, or <strong>Workspace</strong> to give the model a folder to work in.</p>
      </div>`;
  }

  function streamingHtml() {
    const selection = state.selected;
    const modelLine = selection
      ? `<span class="chat-msg-model">${escapeHtml(providerName(selection.provider))} · ${escapeHtml(selection.model)}</span>`
      : "";
    const text = state.streamText || "Thinking…";
    const tools = state.streamTools.length
      ? `<div class="chat-msg-tools">Workspace tools: ${escapeHtml(state.streamTools.map((item) => item.summary).join(" · "))}</div>`
      : "";
    const notice = state.streamNotice ? `<div class="chat-msg-warn">${escapeHtml(state.streamNotice)}</div>` : "";
    return `
      <article class="chat-msg chat-msg-assistant chat-msg-streaming">
        <header class="chat-msg-head">
          <span class="chat-avatar chat-avatar-assistant" aria-hidden="true">${icon("sparkles", 13)}</span>
          <span class="chat-msg-who">Model</span>
          ${modelLine}
          <span class="chat-stream-status"><span class="chat-stream-dot" aria-hidden="true"></span>Replying…</span>
        </header>
        <div class="chat-msg-body">
          <p class="chat-text${state.streamText ? "" : " chat-thinking"}" id="chat-streaming-content">${escapeHtml(text)}</p>
        </div>
        ${tools}
        ${notice}
      </article>`;
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  function scrollToBottom() {
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function renderSidebar() {
    if (els.count) {
      els.count.hidden = state.chats.length === 0;
      els.count.textContent = String(state.chats.length);
    }
    if (!state.chats.length) {
      els.list.innerHTML = state.loading
        ? `<div class="chat-list-empty chat-list-loading"><span class="chat-spinner" aria-hidden="true"></span><span class="muted small">Loading chats…</span></div>`
        : `<div class="chat-list-empty"><span class="chat-list-empty-icon" aria-hidden="true">${icon("chat", 18)}</span><strong>No saved chats</strong><span class="muted small">Start one with New chat. It will show here.</span></div>`;
      return;
    }
    els.list.innerHTML = state.chats
      .map((chat) => {
        const active = Boolean(state.chat && state.chat.id === chat.id);
        const modelLine = chat.model ? `${providerName(chat.provider)} · ${chat.model}` : "No model yet";
        return `
          <div class="chat-item${active ? " is-active" : ""}">
            <button type="button" class="chat-item-main" data-chat-open="${escapeHtml(chat.id)}" title="${escapeHtml(chat.title)}"${active ? ' aria-current="true"' : ""}>
              <span class="chat-item-title">${escapeHtml(chat.title)}</span>
              <span class="chat-item-model">${escapeHtml(modelLine)}</span>
            </button>
            <button type="button" class="icon-btn chat-item-del" data-chat-delete="${escapeHtml(chat.id)}" aria-label="Delete chat ${escapeHtml(chat.title)}" title="Delete chat">${icon("close", 13)}</button>
          </div>`;
      })
      .join("");
  }

  function renderHeader() {
    els.title.textContent = state.chat ? state.chat.title : "New chat";
    els.title.title = state.chat ? state.chat.title : "New chat";
    const hasChat = Boolean(state.chat);
    els.renameBtn.hidden = !hasChat;
    els.deleteBtn.hidden = !hasChat;
    els.compactBtn.hidden = !hasChat;
    els.renameForm.hidden = !(state.renameOpen && hasChat);
    if (state.renameOpen && hasChat && document.activeElement !== els.renameInput) {
      els.renameInput.value = state.chat.title;
    }
    const remembered = state.chat && state.chat.provider && state.chat.model
      ? `${providerName(state.chat.provider)} · ${state.chat.model}`
      : "";
    if (remembered) {
      els.modelBadge.hidden = false;
      els.modelBadge.textContent = `Remembers ${remembered}`;
      els.modelBadge.title = `This chat remembers ${remembered}`;
    } else {
      els.modelBadge.hidden = true;
      els.modelBadge.textContent = "";
      els.modelBadge.title = "";
    }
    const workspace = activeWorkspace();
    if (workspace) {
      els.workspaceBadge.hidden = false;
      els.workspaceBadge.textContent = `Workspace: ${folderLabel(workspace)}`;
      els.workspaceBadge.title = workspace;
    } else {
      els.workspaceBadge.hidden = true;
      els.workspaceBadge.textContent = "";
      els.workspaceBadge.title = "";
    }
    const eligible = eligibleMessages().length;
    els.compactBtn.disabled = state.streaming || state.compacting || eligible < 3;
    if (els.compactLabel) els.compactLabel.textContent = state.compacting ? "Compacting…" : "Compact";
    els.compactBtn.title = eligible < 3
      ? "Compact needs at least 3 messages: older ones become a summary, the last 2 stay."
      : "Replace older messages with a model-written summary.";
    els.workspaceToggle.setAttribute("aria-expanded", state.workspaceOpen ? "true" : "false");
    els.settingsToggle.setAttribute("aria-expanded", state.settingsOpen ? "true" : "false");
    els.serverToggle.setAttribute("aria-expanded", state.serverOpen ? "true" : "false");
  }

  function renderWorkspacePanel() {
    els.workspacePanel.hidden = !state.workspaceOpen;
    const workspace = activeWorkspace();
    els.workspacePath.textContent = workspace || "None";
    els.workspaceClear.disabled = !workspace;
    els.workspaceChoose.disabled = state.streaming || state.compacting;
  }

  function renderSettingsPanel() {
    els.settingsPanel.hidden = !state.settingsOpen;
    els.settingsNote.textContent = state.chat
      ? "Settings are saved for this chat."
      : "Settings apply to the new chat you are about to start.";
    if (state.settingsOpen && !state.settingsDirty) {
      populateSettingInputs();
    } else if (state.settingsOpen) {
      syncSettingOutputs();
    }
  }

  function renderHints() {
    const hints = [];
    if (state.modelsLoading) hints.push({ kind: "plain", text: "Looking for local and online models…" });
    if (state.modelsError) {
      hints.push({ kind: "error", text: state.modelsError, actions: [{ label: "Try again", action: "retry" }] });
    }
    if (state.models && Array.isArray(state.models.backends)) {
      const onlineIds = ["openrouter", "freellmapi", "anthropic", "openai"];
      let anyOnline = false;
      for (const backend of state.models.backends) {
        const isOnline = onlineIds.includes(backend.id);
        if (isOnline) {
          // One short line below covers online providers that are not connected yet.
          if (backend.reachable && Array.isArray(backend.models) && backend.models.length > 0) anyOnline = true;
          if (!backend.reachable) continue;
          if (!backend.models || backend.models.length === 0) {
            hints.push({
              kind: "warn",
              text: `${backend.label} is connected, but it lists no chat models right now.`,
              actions: [{ label: "Open Online", href: "#online" }],
            });
          }
          continue;
        }
        if (backend.id === "ollama") {
          if (!backend.reachable) {
            const answeredHttp = Boolean(backend.error && /HTTP\s+\d/.test(backend.error));
            hints.push({
              kind: "warn",
              text: answeredHttp ? backend.error : `Ollama is not running at ${backend.url}.`,
              actions: [{ label: "Install or start Ollama", href: "#install" }],
            });
          } else if (!backend.models || backend.models.length === 0) {
            hints.push({
              kind: "warn",
              text: `Ollama is running at ${backend.url}, but it has no chat models yet.`,
              actions: [{ label: "Pull a model", href: "#library" }],
            });
          }
          continue;
        }
        // llama.cpp server (also LM Studio, Jan and vLLM)
        if (!backend.reachable) {
          hints.push({
            kind: "warn",
            text: `No chat server at ${backend.url}.`,
            actions: [{ label: "Start llama-server", action: "llama" }, { label: "Server settings", action: "server" }],
          });
        } else if (!backend.models || backend.models.length === 0) {
          hints.push({
            kind: "warn",
            text: `The chat server at ${backend.url} lists no models.`,
            actions: [{ label: "Start llama-server", action: "llama" }, { label: "Get a model", href: "#models" }],
          });
        }
      }
      if (!anyOnline) {
        hints.push({
          kind: "plain",
          text: "No online provider is connected yet.",
          actions: [{ label: "Add a key in Online", href: "#online" }],
        });
      }
    }
    els.modelHint.hidden = hints.length === 0;
    els.modelHint.innerHTML = hints
      .map((hint) => {
        const kindClass = hint.kind === "error" ? " is-error" : hint.kind === "warn" ? " is-warn" : "";
        const actions = (hint.actions || [])
          .map((item) =>
            item.href
              ? `<a class="chat-hint-action" href="${item.href}">${escapeHtml(item.label)}</a>`
              : `<button type="button" class="chat-hint-action" data-chat-hint-action="${escapeHtml(item.action)}">${escapeHtml(item.label)}</button>`,
          )
          .join("");
        return `<div class="chat-hint${kindClass}"><span class="chat-hint-dot" aria-hidden="true"></span><span class="chat-hint-text">${escapeHtml(hint.text)}</span>${actions ? `<span class="chat-hint-actions">${actions}</span>` : ""}</div>`;
      })
      .join("");
  }

  function updateSettingsStatus() {
    if (!els.settingsStatus) return;
    if (!state.models) {
      els.settingsStatus.textContent = "";
    } else {
      const source = state.models.llamacppUrlSource;
      const note = source === "env"
        ? "set by HYDRA_LLAMACPP_URL on the server, which takes priority"
        : source === "config"
          ? "saved here"
          : "default";
      els.settingsStatus.textContent = `In use now: ${state.models.llamacppUrl} (${note})`;
    }
    const binary = state.llamaBinary;
    els.llamaBinStatus.textContent = binary
      ? `Found: ${binary.path} (${binary.style}, ${binary.source === "default" ? "auto" : binary.source})`
      : "No llama-server or llama command was found yet. Install llama.cpp or enter the full path above.";
  }

  function populateServerInputs() {
    if (state.models) {
      const source = state.models.llamacppUrlSource;
      els.llamacppInput.value = source === "config" ? state.models.llamacppUrl : "";
      els.llamacppInput.placeholder = state.models.llamacppUrl || "http://127.0.0.1:8081";
    }
    els.llamaBinInput.value = state.llamaBinary && state.llamaBinary.source === "config" ? state.llamaBinary.path : "";
  }

  function renderServerPanel() {
    els.serverPanel.hidden = !state.serverOpen;
    els.serverToggle.setAttribute("aria-expanded", state.serverOpen ? "true" : "false");
    if (state.serverOpen) updateSettingsStatus();
  }

  function renderModelSelect() {
    const select = els.modelSelect;
    if (state.modelsLoading && !state.models) {
      select.innerHTML = `<option value="">Looking for models…</option>`;
      select.disabled = true;
      renderHints();
      return;
    }

    let html = "";
    const availableValues = new Set();
    if (state.models && Array.isArray(state.models.backends)) {
      for (const backend of state.models.backends) {
        if (!backend.reachable || !Array.isArray(backend.models) || backend.models.length === 0) continue;
        const options = backend.models
          .map((model) => {
            const value = `${backend.id}::${model.id}`;
            availableValues.add(value);
            const meta = model.meta ? ` — ${model.meta}` : "";
            const size = typeof model.sizeBytes === "number" && model.sizeBytes > 0 ? ` (${formatBytes(model.sizeBytes)})` : "";
            const label = `${model.label || model.id}${meta}${size}`;
            return `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
          })
          .join("");
        html += `<optgroup label="${escapeHtml(backend.label)}">${options}</optgroup>`;
      }
    }

    const currentValue = optionValue(state.selected);
    const missing = currentValue && !availableValues.has(currentValue);
    if (missing) {
      html += `<optgroup label="Saved for this chat">`;
      html += `<option value="${escapeHtml(currentValue)}">${escapeHtml(`${state.selected.model} (${providerName(state.selected.provider)} — not found now)`)}</option>`;
      html += `</optgroup>`;
    }

    if (!html) {
      select.innerHTML = `<option value="">No chat models found — start Ollama or llama-server, or connect an API in Online</option>`;
      select.value = "";
      select.disabled = true;
      state.selected = null;
    } else {
      select.innerHTML = html;
      if (currentValue) select.value = currentValue;
      if (select.value !== currentValue) {
        const parsed = parseOptionValue(select.value);
        if (parsed) state.selected = parsed;
      }
      select.disabled = state.streaming;
    }
    renderHints();
    updateSettingsStatus();
    renderComposer();
  }

  function renderMessages() {
    if (state.loading) {
      els.messages.innerHTML = `<div class="chat-loading" role="status"><span class="chat-spinner" aria-hidden="true"></span><span>Loading chats…</span></div>`;
      return;
    }
    const messages = state.chat && Array.isArray(state.chat.messages) ? state.chat.messages : [];
    let html = "";
    if (!messages.length && !state.pendingUser && !state.streaming) html += emptyStateHtml();
    for (const message of messages) html += messageHtml(message);
    if (state.pendingUser) html += messageHtml(state.pendingUser);
    if (state.streaming) html += streamingHtml();
    els.messages.innerHTML = html;
  }

  function renderComposer() {
    const streaming = state.streaming;
    els.send.hidden = streaming;
    els.send.disabled = streaming;
    els.stop.hidden = !streaming;
    els.stop.disabled = !streaming;
    els.input.placeholder = state.selected
      ? `Message ${state.selected.model}…`
      : "Pick a model first, then ask something…";
  }

  // -------------------------------------------------------------------------
  // Managed llama-server panel
  // -------------------------------------------------------------------------

  function parsePortFromUrl(url) {
    try {
      const parsed = new URL(url);
      if ((parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") && parsed.port) return Number(parsed.port);
    } catch {
      // ignore
    }
    return null;
  }

  function populateLlamaModels() {
    const models = state.llamaModels || [];
    const server = state.llamaStatus || {};
    const previous = els.llamaModel.value || server.modelKey || "";
    if (models.length === 0) {
      els.llamaModel.innerHTML = `<option value="">No GGUF models in the library</option>`;
      els.llamaModel.disabled = true;
      return;
    }
    els.llamaModel.innerHTML = models
      .map((file) => `<option value="${escapeHtml(file.key)}">${escapeHtml(`${file.name} — ${file.file} (${formatBytes(file.sizeBytes)})`)}</option>`)
      .join("");
    if (previous && models.some((file) => file.key === previous)) els.llamaModel.value = previous;
    else if (server.modelKey && models.some((file) => file.key === server.modelKey)) els.llamaModel.value = server.modelKey;
  }

  function renderLlamaPanel() {
    els.llamaPanel.hidden = !state.llamaOpen;
    els.llamaToggle.setAttribute("aria-expanded", state.llamaOpen ? "true" : "false");
    if (!state.llamaOpen) return;

    const server = state.llamaStatus || { status: "stopped" };
    const statusText = server.status === "running" ? "Running" : server.status === "starting" ? "Starting…" : server.status === "error" ? "Failed" : "Stopped";
    els.llamaStatus.textContent = statusText;
    els.llamaStatus.className = `badge ${server.status === "running" ? "badge-ok" : server.status === "error" ? "badge-danger" : server.status === "starting" ? "badge-info" : "badge-muted"}`;

    const binary = state.llamaBinary;
    els.llamaBinary.textContent = binary
      ? `Binary: ${binary.path}${server.status === "running" && server.modelName ? ` · Serving ${server.modelName} on port ${server.port}` : ""}`
      : "llama-server was not found. Install llama.cpp in the Install tab, or set the llama-server path under Server.";

    const active = server.status === "starting" || server.status === "running";
    els.llamaStart.disabled = active || state.llamaBusy || !state.llamaModels.length || !binary;
    els.llamaStart.textContent = server.status === "starting" ? "Starting…" : "Start llama-server";
    els.llamaStop.hidden = !active;
    els.llamaStop.disabled = state.llamaBusy;
    els.llamaModel.disabled = active || state.llamaBusy;
    els.llamaPort.disabled = active || state.llamaBusy;
    els.llamaContext.disabled = active || state.llamaBusy;

    const output = server.outputTail || server.error || "";
    els.llamaOutput.hidden = !output;
    els.llamaOutput.textContent = output;
    els.llamaOutput.scrollTop = els.llamaOutput.scrollHeight;
  }

  async function refreshLlamaStatus() {
    try {
      const data = await api("/api/llama-server");
      state.llamaStatus = data.server || null;
      state.llamaBinary = data.binary || null;
    } catch {
      // The llama-server panel reports its own errors when it is opened.
    }
    if (state.llamaOpen) {
      updateSettingsStatus();
      renderLlamaPanel();
    }
  }

  async function refreshLlamaModels() {
    try {
      const data = await api("/api/library");
      const files = Array.isArray(data && data.files) ? data.files : [];
      state.llamaModels = files.filter((file) => !file.isMmproj);
    } catch (error) {
      state.llamaModels = [];
      toast(error && error.message ? error.message : "Could not load local models.", "error");
    }
  }

  async function openLlamaPanel() {
    state.llamaOpen = !state.llamaOpen;
    if (state.llamaOpen) {
      await Promise.all([refreshLlamaStatus(), refreshLlamaModels()]);
      const server = state.llamaStatus || {};
      if (server.port) els.llamaPort.value = String(server.port);
      else els.llamaPort.value = String(parsePortFromUrl(state.models && state.models.llamacppUrl) || 8081);
      if (server.contextSize) els.llamaContext.value = String(server.contextSize);
      else els.llamaContext.value = String(activeSettings().contextSize || 8192);
      populateLlamaModels();
      if (server.status === "starting") startLlamaPolling();
    }
    renderLlamaPanel();
    if (state.llamaOpen) scrollMainTop();
  }

  function startLlamaPolling() {
    clearTimeout(state.llamaPollTimer);
    let attempts = 0;
    const tick = async () => {
      attempts += 1;
      try {
        const data = await api("/api/llama-server");
        state.llamaStatus = data.server || null;
        state.llamaBinary = data.binary || null;
        renderLlamaPanel();
        const server = data.server || { status: "stopped" };
        if (server.status === "starting") {
          state.llamaPollTimer = setTimeout(() => { void tick(); }, 700);
          return;
        }
        if (server.status === "running") {
          toast(`llama-server is running on port ${server.port}. Chat now uses it.`, "success");
          await refreshModels(false);
          renderAll();
          return;
        }
        if (server.status === "error") {
          toast(server.error || "llama-server failed to start. Read its output in the panel.", "error");
          return;
        }
      } catch {
        if (attempts < 12) state.llamaPollTimer = setTimeout(() => { void tick(); }, 1500);
      }
    };
    state.llamaPollTimer = setTimeout(() => { void tick(); }, 600);
  }

  async function startLlamaServer() {
    if (state.llamaBusy) return;
    const key = els.llamaModel.value;
    if (!key) {
      toast("Pick a GGUF model first. Download one in Models if the list is empty.", "error");
      return;
    }
    const port = Number(els.llamaPort.value);
    const contextSize = Number(els.llamaContext.value);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      toast("Port must be a whole number from 1024 to 65535.", "error");
      return;
    }
    if (!Number.isInteger(contextSize) || contextSize < 512 || contextSize > 1048576) {
      toast("Context size must be a whole number from 512 to 1048576.", "error");
      return;
    }
    state.llamaBusy = true;
    renderLlamaPanel();
    try {
      const data = await api("/api/llama-server/start", { method: "POST", body: { key, port, contextSize } });
      state.llamaStatus = data.server || null;
      toast("llama-server is starting…", "info");
      startLlamaPolling();
    } catch (error) {
      toast(error && error.message ? error.message : "Could not start llama-server.", "error");
    } finally {
      state.llamaBusy = false;
      renderLlamaPanel();
    }
  }

  async function stopLlamaServer() {
    if (state.llamaBusy) return;
    state.llamaBusy = true;
    clearTimeout(state.llamaPollTimer);
    renderLlamaPanel();
    try {
      const data = await api("/api/llama-server/stop", { method: "POST", body: {} });
      state.llamaStatus = data.server || null;
      toast("llama-server stopped.", "info");
      await refreshModels(false);
      renderAll();
    } catch (error) {
      toast(error && error.message ? error.message : "Could not stop llama-server.", "error");
    } finally {
      state.llamaBusy = false;
      renderLlamaPanel();
    }
  }

  // -------------------------------------------------------------------------
  // Workspace folder picker (modal)
  // -------------------------------------------------------------------------

  function closeWorkspacePicker() {
    const returnTo = pickerReturnFocus;
    state.picker = null;
    pickerReturnFocus = null;
    modalRoot.innerHTML = "";
    document.removeEventListener("keydown", onPickerKey);
    if (returnTo instanceof HTMLElement && returnTo.isConnected) returnTo.focus();
  }

  function onPickerKey(event) {
    if (!state.picker) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeWorkspacePicker();
      return;
    }
    if (event.key !== "Tab") return;
    const modal = modalRoot.querySelector(".modal");
    if (!modal) return;
    const items = Array.from(modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .filter((element) => element instanceof HTMLElement && element.getClientRects().length > 0);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !modal.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !modal.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  function renderPicker() {
    const picker = state.picker;
    if (!picker) {
      modalRoot.innerHTML = "";
      return;
    }
    const disabled = picker.busy ? "disabled" : "";
    const entriesHtml = picker.entries.length
      ? picker.entries.map((entry) => `
          <button type="button" class="dir-item" data-picker-enter="${escapeHtml(entry.path)}" ${disabled}>
            <span class="dir-icon" aria-hidden="true">▸</span>
            <span class="dir-name">${escapeHtml(entry.name)}</span>
            ${entry.persistent === false ? `<span class="badge badge-warn">temporary</span>` : ""}
          </button>`).join("")
      : `<p class="muted empty-dirs">No subfolders here.</p>`;
    const rootsHtml = picker.roots.length
      ? `<div class="root-chips">
           <span class="mount-label">Jump to</span>
           ${picker.roots.map((item) => `<button type="button" class="chip" data-picker-enter="${escapeHtml(item)}" ${disabled}>${escapeHtml(item)}</button>`).join("")}
         </div>`
      : "";
    modalRoot.innerHTML = `
      <div class="modal-backdrop" data-picker-backdrop>
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="workspace-picker-title">
          <header class="modal-header">
            <div>
              <p class="eyebrow">Workspace for this chat</p>
              <h2 id="workspace-picker-title">Choose a folder</h2>
            </div>
            <button type="button" class="icon-btn" data-picker-action="close" aria-label="Close folder picker">✕</button>
          </header>
          <div class="modal-body">
            <form class="path-input-row" id="workspace-picker-go" novalidate>
              <input type="text" id="workspace-picker-path" value="${escapeHtml(picker.typedPath)}" placeholder="/path/to/project" spellcheck="false" autocomplete="off" aria-label="Folder path" ${disabled}>
              <button type="submit" class="btn" ${disabled}>Go</button>
            </form>
            ${rootsHtml}
            ${picker.error ? `<div class="notice notice-error" role="alert">${escapeHtml(picker.error)}</div>` : ""}
            <div class="dir-list" role="list" aria-label="Subfolders">
              ${picker.parent ? `<button type="button" class="dir-item dir-up" data-picker-enter="${escapeHtml(picker.parent)}" ${disabled}><span class="dir-icon" aria-hidden="true">↰</span><span class="dir-name">..</span></button>` : ""}
              ${entriesHtml}
            </div>
            <p class="muted small selected-line">Selected: <code>${escapeHtml(picker.path || "…")}</code></p>
          </div>
          <footer class="modal-footer">
            <div class="modal-note muted small">The model can only list, read and write files inside this folder.</div>
            <div class="modal-actions">
              <button type="button" class="btn btn-ghost" data-picker-action="close" ${disabled}>Cancel</button>
              <button type="button" class="btn btn-primary" data-picker-action="select" ${picker.busy || !picker.path ? "disabled" : ""}>Use this folder</button>
            </div>
          </footer>
        </div>
      </div>`;
    const openModal = modalRoot.querySelector(".modal");
    if (openModal && !openModal.contains(document.activeElement)) {
      const target = openModal.querySelector('input:not([disabled]), button:not([disabled])');
      if (target instanceof HTMLElement) target.focus();
    }
  }

  async function navigatePicker(path) {
    if (!state.picker) return;
    state.picker.busy = true;
    state.picker.error = "";
    renderPicker();
    try {
      const query = path ? `?path=${encodeURIComponent(path)}` : "";
      const result = await api(`/api/fs/list${query}`);
      if (!state.picker) return;
      state.picker.path = result.path;
      state.picker.parent = result.parent;
      state.picker.roots = result.roots || [];
      state.picker.entries = result.entries || [];
      state.picker.typedPath = result.path;
    } catch (error) {
      if (!state.picker) return;
      state.picker.error = error && error.message ? error.message : "Could not open the folder.";
    }
    state.picker.busy = false;
    renderPicker();
  }

  async function openWorkspacePicker() {
    if (state.streaming || state.compacting) {
      toast("Wait for the reply to finish before you change the workspace.", "error");
      return;
    }
    pickerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.addEventListener("keydown", onPickerKey);
    state.picker = { path: "", parent: null, roots: [], entries: [], typedPath: "", error: "", busy: true };
    renderPicker();
    await navigatePicker(activeWorkspace() || "");
  }

  async function saveWorkspace(path) {
    try {
      if (state.chat) {
        const data = await api(`/api/chats/${encodeURIComponent(state.chat.id)}`, { method: "PATCH", body: { workspace: path } });
        state.chat = data.chat;
        state.chats = upsertSummary(data.chat);
      } else {
        state.draftWorkspace = path;
      }
      toast(path ? "Workspace saved for this chat." : "Workspace cleared.", "success");
      renderAll();
    } catch (error) {
      toast(error && error.message ? error.message : "Could not save the workspace.", "error");
    }
  }

  function renderAll() {
    renderSidebar();
    renderHeader();
    renderWorkspacePanel();
    renderSettingsPanel();
    renderServerPanel();
    renderModelSelect();
    renderMessages();
    renderComposer();
    renderLlamaPanel();
  }

  function updateStreamingContent() {
    const node = root.querySelector("#chat-streaming-content");
    if (!node) return;
    const hasText = Boolean(state.streamText);
    node.textContent = hasText ? state.streamText : "Thinking…";
    node.classList.toggle("chat-thinking", !hasText);
    scrollToBottom();
  }

  function autoGrow() {
    els.input.style.height = "auto";
    els.input.style.height = `${Math.min(180, Math.max(46, els.input.scrollHeight))}px`;
  }

  function scrollMainTop() {
    if (!els.main) return;
    els.main.scrollTop = 0;
    requestAnimationFrame(() => {
      if (els.main) els.main.scrollTop = 0;
    });
  }

  // -------------------------------------------------------------------------
  // Network actions
  // -------------------------------------------------------------------------

  async function fetchChats({ quiet = false } = {}) {
    try {
      const data = await api("/api/chats");
      state.chats = Array.isArray(data && data.chats) ? data.chats : [];
      renderSidebar();
      return true;
    } catch (error) {
      if (!quiet) toast(error && error.message ? error.message : "Could not load chats.", "error");
      return false;
    }
  }

  async function refreshModels(announce = false) {
    if (!state.models) state.modelsLoading = true;
    try {
      const data = await api("/api/chat/models");
      state.models = data;
      state.modelsError = "";
    } catch (error) {
      state.modelsError = error && error.message ? error.message : "Could not load models.";
      if (announce) toast(state.modelsError, "error");
    } finally {
      state.modelsLoading = false;
    }
    if (!state.selected) state.selected = pickDefaultModel();
    if (state.selected && !state.chat && state.models && state.models.backends) {
      // Fresh draft: if the last model is gone but other models exist, use one that exists.
      const available = collectAvailable();
      if (available.length && !available.some((item) => item.provider === state.selected.provider && item.model === state.selected.model)) {
        state.selected = pickDefaultModel();
      }
    }
    renderModelSelect();
    renderHints();
    updateSettingsStatus();
    if (state.serverOpen) populateServerInputs();
    if (announce && !state.modelsError) toast("Model list refreshed.", "info");
  }

  function startDraft(selection) {
    state.chat = null;
    state.loading = false;
    state.selected = selection || pickDefaultModel();
    if (selection) saveLastChoice(selection);
    state.pendingUser = null;
    state.streamText = "";
    state.streamTools = [];
    state.streamNotice = "";
    state.renameOpen = false;
    state.settingsDirty = false;
    state.workspaceOpen = false;
    state.settingsOpen = false;
    state.draftSettings = defaultSettings();
    state.draftWorkspace = null;
    renderAll();
    els.input.focus();
  }

  async function openChat(id) {
    if (state.streaming) {
      toast("Press Stop before you switch chats.", "error");
      return;
    }
    try {
      const data = await api(`/api/chats/${encodeURIComponent(id)}`);
      state.chat = data.chat;
      state.selected = data.chat.provider && data.chat.model
        ? { provider: data.chat.provider, model: data.chat.model }
        : pickDefaultModel();
      state.pendingUser = null;
      state.streamText = "";
      state.streamTools = [];
      state.streamNotice = "";
      state.renameOpen = false;
      state.settingsDirty = false;
      state.loading = false;
      renderAll();
      scrollToBottom();
      els.input.focus();
    } catch (error) {
      state.loading = false;
      toast(error && error.message ? error.message : "Could not open the chat.", "error");
      await fetchChats({ quiet: true });
      startDraft();
    }
  }

  async function initialLoad() {
    state.loading = true;
    renderAll();
    await Promise.all([fetchChats({ quiet: true }), refreshModels(false), refreshLlamaStatus()]);
    const pending = takePendingChoice();
    if (pending) {
      state.loading = false;
      startDraft(pending);
    } else if (state.chats.length) {
      await openChat(state.chats[0].id);
    } else {
      startDraft();
    }
    loadedOnce = true;
  }

  async function onShow() {
    if (!loadedOnce) {
      await initialLoad();
      return;
    }
    if (state.streaming) return;
    await Promise.all([refreshModels(false), fetchChats({ quiet: true }), refreshLlamaStatus()]);
    const pending = takePendingChoice();
    if (pending) {
      state.loading = false;
      startDraft(pending);
      return;
    }
    if (state.chat && !state.chat.provider && !state.chat.model && !state.selected) {
      state.selected = pickDefaultModel();
    }
    renderAll();
  }

  function responseError(response) {
    return response
      .json()
      .then((data) => (data && typeof data.error === "string" ? data.error : `Request failed (${response.status}).`))
      .catch(() => `Request failed (${response.status}).`);
  }

  async function finishStream(chatId, errorMessage, selection) {
    const pending = state.pendingUser;
    state.streaming = false;
    state.abort = null;
    state.pendingUser = null;
    state.streamText = "";
    state.streamTools = [];
    state.streamNotice = "";
    let reloaded = false;
    try {
      const data = await api(`/api/chats/${encodeURIComponent(chatId)}`);
      if (state.chat && state.chat.id === chatId) {
        state.chat = data.chat;
        reloaded = true;
      } else if (!state.chat) {
        state.chat = data.chat;
        reloaded = true;
      }
    } catch {
      // Keep the local view below.
    }
    if (!reloaded && state.chat && state.chat.id === chatId) {
      if (pending) state.chat.messages = [...(state.chat.messages || []), pending];
      if (errorMessage) {
        state.chat.messages.push({
          id: `local-error-${Date.now()}`,
          role: "assistant",
          content: errorMessage,
          createdAt: new Date().toISOString(),
          provider: selection ? selection.provider : null,
          model: selection ? selection.model : null,
          error: true,
        });
      }
    }
    await fetchChats({ quiet: true });
    if (errorMessage) toast(errorMessage, "error");
    announce(errorMessage ? `Reply failed: ${errorMessage}` : "Reply complete.");
    renderAll();
    scrollToBottom();
    els.input.focus();
  }

  async function handleSend() {
    if (state.streaming || state.compacting) return;
    const content = els.input.value.trim();
    if (!content) {
      toast("Type a message first.", "error");
      els.input.focus();
      return;
    }
    if (!state.selected) {
      toast("Pick a model first. Start Ollama or llama-server, or connect an online API with your key in Online.", "error");
      return;
    }
    els.input.value = "";
    autoGrow();

    const selection = { provider: state.selected.provider, model: state.selected.model };
    saveLastChoice(selection);
    state.streaming = true;
    announce("Message sent. Waiting for the reply.");
    state.streamText = "";
    state.streamTools = [];
    state.streamNotice = "";
    state.pendingUser = { id: "pending-user", role: "user", content, createdAt: new Date().toISOString(), provider: selection.provider, model: selection.model };
    renderAll();
    scrollToBottom();

    let chatId = state.chat ? state.chat.id : null;
    if (!chatId) {
      try {
        const created = await api("/api/chats", {
          method: "POST",
          body: {
            provider: selection.provider,
            model: selection.model,
            settings: { ...state.draftSettings },
            workspace: state.draftWorkspace,
          },
        });
        state.chat = created.chat;
        chatId = created.chat.id;
        state.chats = upsertSummary(created.chat);
        state.settingsDirty = false;
        renderSidebar();
        renderHeader();
      } catch (error) {
        state.streaming = false;
        state.pendingUser = null;
        state.streamText = "";
        els.input.value = content;
        autoGrow();
        renderAll();
        toast(error && error.message ? error.message : "Could not start a new chat.", "error");
        return;
      }
    }

    const controller = new AbortController();
    state.abort = controller;
    try {
      const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
        body: JSON.stringify({ content, provider: selection.provider, model: selection.model }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const message = await responseError(response);
        await finishStream(chatId, message, selection);
        return;
      }
      if (!response.body) {
        await finishStream(chatId, "The Hydra LLM Studio server sent an empty reply stream.", selection);
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let streamError = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (!line) continue;
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          if (event.type === "delta" && typeof event.content === "string") {
            state.streamText += event.content;
            updateStreamingContent();
          } else if (event.type === "tool" && typeof event.summary === "string") {
            state.streamTools.push({ name: event.name || "tool", summary: event.summary, ok: event.ok !== false });
            renderMessages();
            scrollToBottom();
          } else if (event.type === "notice" && typeof event.message === "string") {
            state.streamNotice = event.message;
            toast(event.message, "info");
            renderMessages();
            scrollToBottom();
          } else if (event.type === "error") {
            streamError = typeof event.error === "string" ? event.error : "The model stopped with an error.";
          }
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        try {
          const event = JSON.parse(buffer.trim());
          if (event.type === "error") streamError = typeof event.error === "string" ? event.error : streamError;
        } catch {
          // ignore a cut final line
        }
      }
      await finishStream(chatId, streamError, selection);
    } catch (error) {
      if (error && error.name === "AbortError") {
        // Give the server a moment to save the partial reply.
        await sleep(250);
        await finishStream(chatId, "", selection);
      } else {
        await finishStream(chatId, error && error.message ? error.message : "The connection to the Hydra LLM Studio server was lost.", selection);
      }
    }
  }

  async function submitRename() {
    if (!state.chat) return;
    const title = els.renameInput.value.replace(/\s+/g, " ").trim();
    if (!title) {
      toast("Type a title first.", "error");
      return;
    }
    try {
      const data = await api(`/api/chats/${encodeURIComponent(state.chat.id)}`, { method: "PATCH", body: { title } });
      state.chat = data.chat;
      state.chats = upsertSummary(data.chat);
      state.renameOpen = false;
      renderAll();
      toast("Chat renamed.", "info");
    } catch (error) {
      toast(error && error.message ? error.message : "Could not rename the chat.", "error");
    }
  }

  async function removeChat(id) {
    if (state.streaming) {
      toast("Press Stop before you delete a chat.", "error");
      return;
    }
    const summary = state.chats.find((item) => item.id === id) || (state.chat && state.chat.id === id ? state.chat : null);
    const title = summary ? summary.title : "this chat";
    if (!window.confirm(`Delete chat "${title}"? This cannot be undone.`)) return;
    try {
      await api(`/api/chats/${encodeURIComponent(id)}`, { method: "DELETE" });
      const wasActive = Boolean(state.chat && state.chat.id === id);
      toast("Chat deleted.", "info");
      if (wasActive) {
        state.chat = null;
        state.selected = pickDefaultModel();
        state.pendingUser = null;
        state.streamText = "";
        state.renameOpen = false;
      }
      await fetchChats({ quiet: true });
      if (wasActive) startDraft();
      else renderSidebar();
    } catch (error) {
      toast(error && error.message ? error.message : "Could not delete the chat.", "error");
    }
  }

  async function saveChatSettings() {
    let settings;
    try {
      settings = readSettingInputs();
    } catch (error) {
      toast(error.message, "error");
      return;
    }
    els.settingsSave.disabled = true;
    try {
      if (state.chat) {
        const data = await api(`/api/chats/${encodeURIComponent(state.chat.id)}`, { method: "PATCH", body: { settings } });
        state.chat = data.chat;
        state.chats = upsertSummary(data.chat);
        renderSidebar();
        toast("Chat settings saved.", "success");
      } else {
        state.draftSettings = settings;
        toast("Settings saved for this new chat.", "success");
      }
      state.settingsDirty = false;
      renderAll();
    } catch (error) {
      toast(error && error.message ? error.message : "Could not save the chat settings.", "error");
    } finally {
      els.settingsSave.disabled = false;
    }
  }

  function resetChatSettings() {
    const defaults = defaultSettings();
    els.setSystem.value = defaults.systemPrompt;
    els.setTemperature.value = String(defaults.temperature);
    els.setTopP.value = String(defaults.topP);
    els.setTopK.value = String(defaults.topK);
    els.setMaxTokens.value = String(defaults.maxTokens);
    els.setSeed.value = "";
    els.setContext.value = String(defaults.contextSize);
    els.setSteps.value = String(defaults.maxSteps);
    state.settingsDirty = true;
    els.settingsNote.textContent = "Defaults filled in. Press Save settings to apply them.";
    syncSettingOutputs();
  }

  async function compactChat() {
    if (!state.chat || state.streaming || state.compacting) return;
    const eligible = eligibleMessages().length;
    if (eligible < 3) {
      toast("Compact needs at least 3 messages: older ones become a summary, the last 2 stay.", "error");
      return;
    }
    const modelLabel = state.chat.model || (state.selected && state.selected.model) || "the chat model";
    const ok = window.confirm(
      `Compact this chat?\n\nOlder messages are replaced by one model-written summary. The last 2 messages stay. This uses ${modelLabel} and can take a moment.`,
    );
    if (!ok) return;
    state.compacting = true;
    renderHeader();
    try {
      const data = await api(`/api/chats/${encodeURIComponent(state.chat.id)}/compact`, {
        method: "POST",
        body: { keepRecent: 2 },
      });
      state.chat = data.chat;
      state.chats = upsertSummary(data.chat);
      state.settingsDirty = false;
      toast(`Compacted ${data.removed} ${data.removed === 1 ? "message" : "messages"} into a summary.`, "success");
    } catch (error) {
      toast(error && error.message ? error.message : "Could not compact the chat.", "error");
    } finally {
      state.compacting = false;
      renderAll();
      scrollToBottom();
    }
  }

  async function saveServerUrl() {
    const value = els.llamacppInput.value.trim();
    els.llamacppSave.disabled = true;
    try {
      const result = await api("/api/chat/settings", { method: "PUT", body: { llamacppUrl: value } });
      await refreshModels(false);
      await refreshLlamaStatus();
      populateServerInputs();
      updateSettingsStatus();
      if (result && result.llamacppUrlSource === "env") {
        toast("Saved. HYDRA_LLAMACPP_URL is set on the server, so it takes priority.", "info");
      } else {
        toast("Server URL saved.", "info");
      }
    } catch (error) {
      toast(error && error.message ? error.message : "Could not save the server URL.", "error");
    } finally {
      els.llamacppSave.disabled = false;
    }
  }

  async function resetServerUrl() {
    try {
      await api("/api/chat/settings", { method: "PUT", body: { llamacppUrl: "" } });
      await refreshModels(false);
      await refreshLlamaStatus();
      populateServerInputs();
      updateSettingsStatus();
      toast("Server URL reset to default.", "info");
    } catch (error) {
      toast(error && error.message ? error.message : "Could not reset the server URL.", "error");
    }
  }

  async function saveLlamaBin() {
    const value = els.llamaBinInput.value.trim();
    els.llamaBinSave.disabled = true;
    try {
      await api("/api/chat/settings", { method: "PUT", body: { llamaServerBin: value } });
      await refreshLlamaStatus();
      populateServerInputs();
      updateSettingsStatus();
      toast(value ? "llama-server path saved." : "llama-server path reset to automatic detection.", "info");
      if (state.llamaOpen) await openLlamaPanelRefresh();
    } catch (error) {
      toast(error && error.message ? error.message : "Could not save the llama-server path.", "error");
    } finally {
      els.llamaBinSave.disabled = false;
    }
  }

  async function openLlamaPanelRefresh() {
    await Promise.all([refreshLlamaStatus(), refreshLlamaModels()]);
    populateLlamaModels();
    renderLlamaPanel();
  }

  function announce(text) {
    if (els.announcer) els.announcer.textContent = text;
  }

  async function copyText(text, message = "Copied to clipboard.") {
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.top = "-1000px";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.focus();
        area.select();
        copied = typeof document.execCommand === "function" && document.execCommand("copy");
        area.remove();
      } catch {
        copied = false;
      }
    }
    toast(copied ? message : "Could not copy. Select the text and copy it by hand.", copied ? "info" : "error");
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  els.newBtn.addEventListener("click", () => {
    if (state.streaming) {
      toast("Press Stop before you start a new chat.", "error");
      return;
    }
    startDraft();
  });

  els.list.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const deleteBtn = target.closest("[data-chat-delete]");
    if (deleteBtn) {
      event.stopPropagation();
      removeChat(deleteBtn.dataset.chatDelete || "");
      return;
    }
    const openBtn = target.closest("[data-chat-open]");
    if (openBtn) openChat(openBtn.dataset.chatOpen || "");
  });

  els.renameBtn.addEventListener("click", () => {
    if (!state.chat) return;
    state.renameOpen = true;
    renderHeader();
    els.renameInput.value = state.chat.title;
    els.renameInput.focus();
    els.renameInput.select();
  });

  els.renameCancel.addEventListener("click", () => {
    state.renameOpen = false;
    renderHeader();
  });

  els.renameForm.addEventListener("submit", (event) => {
    event.preventDefault();
    submitRename();
  });

  els.deleteBtn.addEventListener("click", () => {
    if (state.chat) removeChat(state.chat.id);
  });

  els.compactBtn.addEventListener("click", () => compactChat());

  els.workspaceToggle.addEventListener("click", () => {
    state.workspaceOpen = !state.workspaceOpen;
    renderWorkspacePanel();
    renderHeader();
    if (state.workspaceOpen) scrollMainTop();
  });
  els.workspaceClose.addEventListener("click", () => {
    state.workspaceOpen = false;
    renderWorkspacePanel();
    renderHeader();
    scrollMainTop();
  });

  els.workspaceChoose.addEventListener("click", () => openWorkspacePicker());
  els.workspaceClear.addEventListener("click", () => saveWorkspace(null));

  els.settingsToggle.addEventListener("click", () => {
    state.settingsOpen = !state.settingsOpen;
    if (state.settingsOpen) {
      state.settingsDirty = false;
      populateSettingInputs();
    }
    renderSettingsPanel();
    renderHeader();
    if (state.settingsOpen) scrollMainTop();
  });
  els.settingsClose.addEventListener("click", () => {
    state.settingsOpen = false;
    renderSettingsPanel();
    renderHeader();
    scrollMainTop();
  });

  els.serverToggle.addEventListener("click", () => {
    state.serverOpen = !state.serverOpen;
    if (state.serverOpen) populateServerInputs();
    renderServerPanel();
    renderHeader();
    if (state.serverOpen) scrollMainTop();
  });
  els.serverClose.addEventListener("click", () => {
    state.serverOpen = false;
    renderServerPanel();
    renderHeader();
    scrollMainTop();
  });

  for (const control of [els.setTemperature, els.setTopP, els.setTopK, els.setContext, els.setSteps]) {
    control.addEventListener("input", () => {
      state.settingsDirty = true;
      syncSettingOutputs();
    });
  }
  for (const control of [els.setSystem, els.setMaxTokens, els.setSeed]) {
    control.addEventListener("input", () => {
      state.settingsDirty = true;
      if (control === els.setSystem) syncSettingOutputs();
    });
  }
  els.settingsSave.addEventListener("click", () => saveChatSettings());
  els.settingsReset.addEventListener("click", () => resetChatSettings());

  els.llamacppSave.addEventListener("click", () => saveServerUrl());
  els.llamacppReset.addEventListener("click", () => resetServerUrl());
  els.llamaBinSave.addEventListener("click", () => saveLlamaBin());

  els.llamaToggle.addEventListener("click", () => openLlamaPanel());
  els.llamaClose.addEventListener("click", () => {
    state.llamaOpen = false;
    renderLlamaPanel();
    renderHeader();
  });
  els.llamaStart.addEventListener("click", () => startLlamaServer());
  els.llamaStop.addEventListener("click", () => stopLlamaServer());

  els.modelSelect.addEventListener("change", async () => {
    const parsed = parseOptionValue(els.modelSelect.value);
    if (!parsed) return;
    const previous = state.selected;
    state.selected = parsed;
    saveLastChoice(parsed);
    renderComposer();
    if (!state.chat) return;
    try {
      const data = await api(`/api/chats/${encodeURIComponent(state.chat.id)}`, {
        method: "PATCH",
        body: { provider: parsed.provider, model: parsed.model },
      });
      state.chat = data.chat;
      state.chats = upsertSummary(data.chat);
      renderSidebar();
      renderHeader();
      renderModelSelect();
      renderComposer();
    } catch (error) {
      state.selected = previous;
      renderModelSelect();
      renderComposer();
      toast(error && error.message ? error.message : "Could not save the model for this chat.", "error");
    }
  });

  els.refreshModels.addEventListener("click", async () => {
    els.refreshModels.disabled = true;
    await refreshModels(true);
    els.refreshModels.disabled = false;
  });

  els.composer.addEventListener("submit", (event) => {
    event.preventDefault();
    handleSend();
  });

  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!(state.settingsOpen || state.workspaceOpen || state.serverOpen || state.llamaOpen || state.renameOpen)) return;
    event.preventDefault();
    state.settingsOpen = false;
    state.workspaceOpen = false;
    state.serverOpen = false;
    state.llamaOpen = false;
    state.renameOpen = false;
    renderAll();
    scrollMainTop();
  });

  els.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      handleSend();
    }
  });

  els.input.addEventListener("input", () => autoGrow());

  els.stop.addEventListener("click", () => {
    if (state.abort) state.abort.abort();
  });

  els.messages.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const codeBtn = target.closest("[data-chat-copy-code]");
    if (codeBtn) {
      const block = codeBtn.closest(".chat-code");
      const code = block ? block.querySelector("code") : null;
      if (code) copyText(code.textContent || "", "Code copied.");
      return;
    }
    const copyBtn = target.closest("[data-chat-copy-message]");
    if (copyBtn) {
      copyText(copyBtn.dataset.chatCopyMessage || "", "Message copied.");
      return;
    }
    const promptBtn = target.closest("[data-chat-prompt]");
    if (promptBtn) {
      els.input.value = promptBtn.dataset.chatPrompt || "";
      autoGrow();
      els.input.focus();
    }
  });

  els.modelHint.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-chat-hint-action]") : null;
    if (!target) return;
    const action = target.dataset.chatHintAction;
    if (action === "llama") {
      if (!state.llamaOpen) void openLlamaPanel();
    } else if (action === "server") {
      if (!state.serverOpen) {
        state.serverOpen = true;
        populateServerInputs();
        renderServerPanel();
        renderHeader();
      }
      els.llamacppInput.focus();
    } else if (action === "retry") {
      target.disabled = true;
      void refreshModels(true).finally(() => {
        if (target.isConnected) target.disabled = false;
      });
    }
  });

  modalRoot.addEventListener("click", (event) => {
    if (!state.picker) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.matches("[data-picker-backdrop]")) {
      closeWorkspacePicker();
      return;
    }
    const enter = target.closest("[data-picker-enter]");
    if (enter) {
      void navigatePicker(enter.dataset.pickerEnter || "");
      return;
    }
    const action = target.closest("[data-picker-action]");
    if (!action) return;
    if (action.dataset.pickerAction === "close") closeWorkspacePicker();
    else if (action.dataset.pickerAction === "select") {
      const path = state.picker.path;
      closeWorkspacePicker();
      if (path) void saveWorkspace(path);
    }
  });

  modalRoot.addEventListener("submit", (event) => {
    if (!state.picker || !event.target || event.target.id !== "workspace-picker-go") return;
    event.preventDefault();
    const input = modalRoot.querySelector("#workspace-picker-path");
    const value = input ? input.value.trim() : "";
    if (value) void navigatePicker(value);
  });

  registerPanel("chat", { onShow: () => onShow() });
  renderAll();
}
