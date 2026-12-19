// Chat harness: separate chats that each remember their last used model.

const LAST_MODEL_KEY = "hydra.chat.lastModel";

function providerName(id) {
  return id === "ollama" ? "Ollama" : id === "llamacpp" ? "llama.cpp server" : String(id || "");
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

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, registerPanel } = hydra;

  root.innerHTML = `
    <div class="chat-shell" id="chat-shell">
      <aside class="chat-sidebar" aria-label="Chats">
        <div class="chat-sidebar-head">
          <button type="button" class="btn btn-primary btn-small chat-new-btn" id="chat-new">+ New chat</button>
        </div>
        <div class="chat-list" id="chat-list">
          <p class="chat-list-empty muted small">Loading chats…</p>
        </div>
        <p class="chat-sidebar-foot muted small">Chats are saved on this computer. Each chat remembers the model it used last.</p>
      </aside>

      <section class="chat-main" aria-label="Conversation">
        <header class="chat-head">
          <div class="chat-title-wrap">
            <h2 id="chat-title">New chat</h2>
            <span class="badge badge-info" id="chat-model-badge" hidden></span>
          </div>
          <div class="chat-head-actions">
            <button type="button" class="btn btn-ghost btn-small" id="chat-rename" hidden>Rename</button>
            <button type="button" class="btn btn-ghost btn-small" id="chat-delete" hidden>Delete</button>
            <button type="button" class="btn btn-ghost btn-small" id="chat-settings-toggle" aria-expanded="false">Server settings</button>
          </div>
        </header>

        <form class="chat-rename-form" id="chat-rename-form" hidden>
          <input type="text" id="chat-rename-input" maxlength="80" aria-label="Chat title" autocomplete="off">
          <button type="submit" class="btn btn-primary btn-small">Save</button>
          <button type="button" class="btn btn-ghost btn-small" id="chat-rename-cancel">Cancel</button>
        </form>

        <div class="chat-settings" id="chat-settings" hidden>
          <label for="chat-llamacpp-url" class="chat-settings-label">llama.cpp / LM Studio / Jan server URL</label>
          <div class="chat-settings-row">
            <input type="url" id="chat-llamacpp-url" placeholder="http://127.0.0.1:8081" spellcheck="false" autocomplete="off">
            <button type="button" class="btn btn-small btn-primary" id="chat-settings-save">Save URL</button>
            <button type="button" class="btn btn-small btn-ghost" id="chat-settings-reset">Reset</button>
          </div>
          <p class="muted small" id="chat-settings-status"></p>
          <p class="muted small">llama.cpp: <code>llama-server -m model.gguf --port 8081</code> · LM Studio: <code>http://127.0.0.1:1234/v1</code> · Jan: <code>http://127.0.0.1:1337/v1</code>. Ollama is found automatically.</p>
        </div>

        <div class="chat-models-bar">
          <label for="chat-model-select" class="chat-model-label">Model</label>
          <select id="chat-model-select" class="chat-model-select" aria-label="Model"></select>
          <button type="button" class="btn btn-ghost btn-small" id="chat-refresh-models">Refresh models</button>
          <a class="chat-install-link" href="#install">Install tools</a>
        </div>
        <div class="chat-model-hint muted small" id="chat-model-hint" hidden></div>

        <div class="chat-messages" id="chat-messages" aria-live="polite"></div>

        <form class="chat-composer" id="chat-composer" novalidate>
          <textarea id="chat-input" rows="2" placeholder="Pick a model, then ask something…" aria-label="Message" maxlength="32000"></textarea>
          <div class="chat-composer-actions">
            <span class="muted small chat-composer-hint">Enter sends · Shift+Enter adds a line</span>
            <button type="submit" class="btn btn-primary" id="chat-send">Send</button>
            <button type="button" class="btn btn-danger" id="chat-stop" hidden>Stop</button>
          </div>
        </form>
      </section>
    </div>
  `;

  const els = {
    sidebar: root.querySelector("#chat-shell"),
    newBtn: root.querySelector("#chat-new"),
    list: root.querySelector("#chat-list"),
    title: root.querySelector("#chat-title"),
    modelBadge: root.querySelector("#chat-model-badge"),
    renameBtn: root.querySelector("#chat-rename"),
    deleteBtn: root.querySelector("#chat-delete"),
    settingsToggle: root.querySelector("#chat-settings-toggle"),
    renameForm: root.querySelector("#chat-rename-form"),
    renameInput: root.querySelector("#chat-rename-input"),
    renameCancel: root.querySelector("#chat-rename-cancel"),
    settings: root.querySelector("#chat-settings"),
    llamacppInput: root.querySelector("#chat-llamacpp-url"),
    settingsSave: root.querySelector("#chat-settings-save"),
    settingsReset: root.querySelector("#chat-settings-reset"),
    settingsStatus: root.querySelector("#chat-settings-status"),
    modelSelect: root.querySelector("#chat-model-select"),
    refreshModels: root.querySelector("#chat-refresh-models"),
    modelHint: root.querySelector("#chat-model-hint"),
    messages: root.querySelector("#chat-messages"),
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
    pendingUser: null,
    abort: null,
    renameOpen: false,
    settingsOpen: false,
    loading: true,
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
      if (parsed && (parsed.provider === "ollama" || parsed.provider === "llamacpp") && typeof parsed.model === "string" && parsed.model) {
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
    const who = role === "user" ? "You" : "Model";
    const modelLine = role === "assistant" && message.model
      ? `<span class="chat-msg-model">${escapeHtml(providerName(message.provider))} · ${escapeHtml(message.model)}</span>`
      : "";
    let body;
    if (role === "assistant" && !isError && !String(message.content || "").trim()) {
      body = `<p class="chat-text chat-thinking">(The model returned an empty reply.)</p>`;
    } else {
      body = renderText(message.content);
    }
    return `
      <article class="chat-msg chat-msg-${role}${isError ? " chat-msg-error" : ""}">
        <header class="chat-msg-head">
          <span class="chat-msg-who">${who}</span>
          ${modelLine}
        </header>
        <div class="chat-msg-body">${body}</div>
      </article>`;
  }

  function emptyStateHtml() {
    return `
      <div class="chat-empty">
        <h3>Chat with your local models</h3>
        <p>Pick a model above, type a message, and press Send. Each chat remembers the model it used last, so you can switch between chats without picking again.</p>
        <ol class="chat-empty-steps">
          <li><strong>Install or start a tool</strong> in <a href="#install">Install</a> (Ollama, llama.cpp, LM Studio or Jan).</li>
          <li><strong>Get a model.</strong> Pull Ollama models in <a href="#downloads">Downloads</a>, or download GGUF files in <a href="#models">Models</a>.</li>
          <li><strong>Start the local server</strong> for llama.cpp, LM Studio or Jan and set its URL in <em>Server settings</em>. Hydra finds Ollama automatically.</li>
        </ol>
        <div class="chat-empty-links">
          <a class="btn btn-primary btn-small" href="#install">Install tools</a>
          <a class="btn btn-ghost btn-small" href="#downloads">Get Ollama models</a>
          <a class="btn btn-ghost btn-small" href="#models">Browse GGUF models</a>
        </div>
      </div>`;
  }

  function streamingHtml() {
    const selection = state.selected;
    const modelLine = selection
      ? `<span class="chat-msg-model">${escapeHtml(providerName(selection.provider))} · ${escapeHtml(selection.model)}</span>`
      : "";
    const text = state.streamText || "Thinking…";
    return `
      <article class="chat-msg chat-msg-assistant chat-msg-streaming">
        <header class="chat-msg-head">
          <span class="chat-msg-who">Model</span>
          ${modelLine}
        </header>
        <div class="chat-msg-body">
          <p class="chat-text${state.streamText ? "" : " chat-thinking"}" id="chat-streaming-content">${escapeHtml(text)}</p>
        </div>
      </article>`;
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  function scrollToBottom() {
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function renderSidebar() {
    if (!state.chats.length) {
      els.list.innerHTML = state.loading
        ? `<p class="chat-list-empty muted small">Loading chats…</p>`
        : `<p class="chat-list-empty muted small">No chats yet. Click <strong>New chat</strong> and send your first message.</p>`;
      return;
    }
    els.list.innerHTML = state.chats
      .map((chat) => {
        const active = Boolean(state.chat && state.chat.id === chat.id);
        const modelLine = chat.model ? `${providerName(chat.provider)} · ${chat.model}` : "No model yet";
        return `
          <div class="chat-item${active ? " is-active" : ""}">
            <button type="button" class="chat-item-main" data-chat-open="${escapeHtml(chat.id)}" title="${escapeHtml(chat.title)}">
              <span class="chat-item-title">${escapeHtml(chat.title)}</span>
              <span class="chat-item-model">${escapeHtml(modelLine)}</span>
            </button>
            <button type="button" class="icon-btn chat-item-del" data-chat-delete="${escapeHtml(chat.id)}" aria-label="Delete chat ${escapeHtml(chat.title)}" title="Delete chat">✕</button>
          </div>`;
      })
      .join("");
  }

  function renderHeader() {
    els.title.textContent = state.chat ? state.chat.title : "New chat";
    const hasChat = Boolean(state.chat);
    els.renameBtn.hidden = !hasChat;
    els.deleteBtn.hidden = !hasChat;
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
    } else {
      els.modelBadge.hidden = true;
      els.modelBadge.textContent = "";
    }
  }

  function renderHints() {
    const hints = [];
    if (state.modelsLoading) hints.push({ kind: "plain", text: "Looking for local chat servers…" });
    if (state.modelsError) hints.push({ kind: "error", text: state.modelsError });
    if (state.models && Array.isArray(state.models.backends)) {
      for (const backend of state.models.backends) {
        if (!backend.reachable) {
          hints.push({ kind: "warn", text: `${backend.label}: ${backend.error || "Not reachable."}` });
        } else if (!backend.models || backend.models.length === 0) {
          const message = backend.id === "ollama"
            ? `Ollama is running at ${backend.url}, but it has no chat models yet. Pull a chat model in Downloads.`
            : `A chat server is running at ${backend.url}, but it lists no models. Start llama-server with a model, for example: llama-server -m model.gguf --port 8081`;
          hints.push({ kind: "warn", text: message });
        }
      }
    }
    els.modelHint.hidden = hints.length === 0;
    els.modelHint.innerHTML = hints
      .map((hint) => {
        const kindClass = hint.kind === "error" ? " chat-hint-error" : hint.kind === "warn" ? " chat-hint-warn" : "";
        return `<div class="chat-hint${kindClass}">${escapeHtml(hint.text)}</div>`;
      })
      .join("");
  }

  function updateSettingsStatus() {
    if (!els.settingsStatus) return;
    if (!state.models) {
      els.settingsStatus.textContent = "";
      return;
    }
    const source = state.models.llamacppUrlSource;
    const note = source === "env"
      ? "set by HYDRA_LLAMACPP_URL on the server, which takes priority"
      : source === "config"
        ? "saved here"
        : "default";
    els.settingsStatus.textContent = `In use now: ${state.models.llamacppUrl} (${note})`;
  }

  function populateSettingsInput() {
    if (!state.models) return;
    const source = state.models.llamacppUrlSource;
    els.llamacppInput.value = source === "config" ? state.models.llamacppUrl : "";
    els.llamacppInput.placeholder = state.models.llamacppUrl || "http://127.0.0.1:8081";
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
      select.innerHTML = `<option value="">No chat models found</option>`;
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
      els.messages.innerHTML = `<p class="loading">Loading chats…</p>`;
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

  function renderAll() {
    renderSidebar();
    renderHeader();
    renderModelSelect();
    renderHints();
    renderMessages();
    renderComposer();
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
    if (state.settingsOpen) populateSettingsInput();
    if (announce && !state.modelsError) toast("Model list refreshed.", "info");
  }

  function startDraft() {
    state.chat = null;
    state.loading = false;
    state.selected = pickDefaultModel();
    state.pendingUser = null;
    state.streamText = "";
    state.renameOpen = false;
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
      state.renameOpen = false;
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
    await Promise.all([fetchChats({ quiet: true }), refreshModels(false)]);
    if (state.chats.length) {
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
    await Promise.all([refreshModels(false), fetchChats({ quiet: true })]);
    if (state.chat && !state.chat.provider && !state.chat.model && !state.selected) {
      state.selected = pickDefaultModel();
    }
    renderModelSelect();
    renderHints();
    renderComposer();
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
    renderAll();
    scrollToBottom();
    els.input.focus();
  }

  async function handleSend() {
    if (state.streaming) return;
    const content = els.input.value.trim();
    if (!content) {
      toast("Type a message first.", "error");
      els.input.focus();
      return;
    }
    if (!state.selected) {
      toast("Pick a model first. If the list is empty, install or start Ollama or llama.cpp in the Install tab.", "error");
      return;
    }
    els.input.value = "";
    autoGrow();

    const selection = { provider: state.selected.provider, model: state.selected.model };
    saveLastChoice(selection);
    state.streaming = true;
    state.streamText = "";
    state.pendingUser = { id: "pending-user", role: "user", content, createdAt: new Date().toISOString(), provider: selection.provider, model: selection.model };
    renderAll();
    scrollToBottom();

    let chatId = state.chat ? state.chat.id : null;
    if (!chatId) {
      try {
        const created = await api("/api/chats", { method: "POST", body: { provider: selection.provider, model: selection.model } });
        state.chat = created.chat;
        chatId = created.chat.id;
        state.chats = upsertSummary(created.chat);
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
        await finishStream(chatId, "The Hydra server sent an empty reply stream.", selection);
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
        await finishStream(chatId, error && error.message ? error.message : "The connection to the Hydra server was lost.", selection);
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

  async function saveSettings() {
    const value = els.llamacppInput.value.trim();
    els.settingsSave.disabled = true;
    try {
      const result = await api("/api/chat/settings", { method: "PUT", body: { llamacppUrl: value } });
      await refreshModels(false);
      populateSettingsInput();
      updateSettingsStatus();
      if (result && result.llamacppUrlSource === "env") {
        toast("Saved. HYDRA_LLAMACPP_URL is set on the server, so it takes priority.", "info");
      } else {
        toast("Server URL saved.", "info");
      }
    } catch (error) {
      toast(error && error.message ? error.message : "Could not save the server URL.", "error");
    } finally {
      els.settingsSave.disabled = false;
    }
  }

  async function resetSettings() {
    try {
      await api("/api/chat/settings", { method: "PUT", body: { llamacppUrl: "" } });
      await refreshModels(false);
      populateSettingsInput();
      updateSettingsStatus();
      toast("Server URL reset to default.", "info");
    } catch (error) {
      toast(error && error.message ? error.message : "Could not reset the server URL.", "error");
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied to clipboard.", "info");
    } catch {
      toast("Could not copy. Select the text and copy it by hand.", "error");
    }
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

  els.settingsToggle.addEventListener("click", () => {
    state.settingsOpen = !state.settingsOpen;
    els.settings.hidden = !state.settingsOpen;
    els.settingsToggle.setAttribute("aria-expanded", state.settingsOpen ? "true" : "false");
    if (state.settingsOpen) {
      populateSettingsInput();
      updateSettingsStatus();
      els.llamacppInput.focus();
    }
  });

  els.settingsSave.addEventListener("click", () => saveSettings());
  els.settingsReset.addEventListener("click", () => resetSettings());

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
    const target = event.target instanceof Element ? event.target.closest("[data-chat-copy-code]") : null;
    if (!target) return;
    const block = target.closest(".chat-code");
    const code = block ? block.querySelector("code") : null;
    if (code) copyText(code.textContent || "");
  });

  registerPanel("chat", { onShow: () => onShow() });
  renderAll();
}
