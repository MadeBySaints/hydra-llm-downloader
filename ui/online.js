// Online panel: OpenRouter, FreeLLMAPI, Claude (Anthropic) and OpenAI keys,
// model browsers, detected local APIs, and install/update links for CLI tools.

const FEATURE_LABELS = {
  tools: "Tools",
  vision: "Vision",
  reasoning: "Reasoning",
  code: "Code",
  embeddings: "Embeddings",
  audio: "Audio",
};

const STATE_LABELS = {
  connected: "Connected",
  "key-needed": "Key needed",
  unreachable: "Not reachable",
  error: "Error",
};

const STATE_BADGES = {
  connected: "badge-ok",
  "key-needed": "badge-warn",
  unreachable: "badge-muted",
  error: "badge-danger",
};

const PAGE_SIZE = 60;
const TOOL_IDS = ["claude-code", "codex-cli", "freellmapi"];
const PENDING_CHAT_KEY = "hydra.chat.pendingModel";
const LOCAL_API_HINT =
  "Start a local model server on this computer, then scan again. Hydra checks Ollama, llama.cpp, LM Studio, Jan, vLLM and FreeLLMAPI.";
const LOCAL_API_PORTS =
  "Ollama 11434 · llama.cpp 8081 · LM Studio 1234 · Jan 1337 · vLLM 8000 · FreeLLMAPI 3001";

const ICON_ATTRS =
  'viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"';

const ICONS = {
  refresh: `<svg class="online-icon" ${ICON_ATTRS}><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/></svg>`,
  install: `<svg class="online-icon" ${ICON_ATTRS}><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 19h14"/></svg>`,
  server: `<svg class="online-icon online-glyph-icon" ${ICON_ATTRS}><rect x="4" y="5" width="16" height="6" rx="2"/><rect x="4" y="13" width="16" height="6" rx="2"/><path d="M8 8h.01M8 16h.01"/></svg>`,
  terminal: `<svg class="online-icon online-glyph-icon" ${ICON_ATTRS}><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m7 10 3 2-3 2"/><path d="M12.5 14H17"/></svg>`,
  route: `<svg class="online-icon online-glyph-icon" ${ICON_ATTRS}><circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h3a4 4 0 0 0 4-4V8"/></svg>`,
  spark: `<svg class="online-icon online-glyph-icon" ${ICON_ATTRS}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.7 5.7l2.8 2.8M15.5 15.5l2.8 2.8M18.3 5.7l-2.8 2.8M8.5 15.5l-2.8 2.8"/></svg>`,
  orbit: `<svg class="online-icon online-glyph-icon" ${ICON_ATTRS}><circle cx="12" cy="12" r="3"/><path d="M12 3a9 9 0 0 1 7.8 4.5M12 21a9 9 0 0 1-7.8-4.5M20.8 16.5A9 9 0 0 1 4.2 7.5"/></svg>`,
  search: `<svg class="online-icon online-search-icon" ${ICON_ATTRS}><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>`,
  cube: `<svg class="online-icon" ${ICON_ATTRS}><path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/></svg>`,
  radar: `<svg class="online-icon" ${ICON_ATTRS}><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/><path d="M12 12 18 6"/></svg>`,
  chevron: `<svg class="online-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m5 6.5 3 3 3-3"/></svg>`,
};

const PROVIDER_GLYPHS = {
  openrouter: ICONS.route,
  freellmapi: ICONS.server,
  anthropic: ICONS.spark,
  openai: ICONS.orbit,
};

function glyphTile(icon, extraClass = "") {
  return `<span class="online-glyph${extraClass ? ` ${extraClass}` : ""}" aria-hidden="true">${icon}</span>`;
}

function providerGlyph(id) {
  return glyphTile(PROVIDER_GLYPHS[id] || ICONS.server);
}

function detectedGlyph(id) {
  if (id === "ollama") return glyphTile(ICONS.cube, "online-glyph-local");
  if (id === "freellmapi") return glyphTile(ICONS.server, "online-glyph-local");
  return glyphTile(ICONS.terminal, "online-glyph-local");
}

function toolGlyph(id) {
  if (id === "claude-code") return glyphTile(ICONS.spark, "online-glyph-tool");
  if (id === "codex-cli") return glyphTile(ICONS.terminal, "online-glyph-tool");
  return glyphTile(ICONS.server, "online-glyph-tool");
}

function safeUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return raw;
  } catch {
    // not a valid URL
  }
  return "";
}

function contextLabel(tokens) {
  const number = Number(tokens);
  if (!Number.isFinite(number) || number <= 0) return "";
  if (number >= 1_000_000) {
    const millions = number / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (number >= 1000) {
    const thousands = number / 1000;
    return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(1)}K`;
  }
  return String(Math.round(number));
}

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatNumber, registerPanel } = hydra;
  root.classList.add("online-root");

  const state = {
    snapshot: null,
    install: null,
    installError: "",
    loading: true,
    error: "",
    detecting: false,
    filters: {},
    keyDrafts: {},
    urlDrafts: {},
    formErrors: {},
    toolJobs: {},
    jobOutputOpen: {},
  };

  // -------------------------------------------------------------------------
  // State helpers
  // -------------------------------------------------------------------------

  function defaultModelFilters(provider) {
    return {
      query: "",
      freeOnly: provider.id === "openrouter",
      feature: "all",
      sort: "name",
      limit: PAGE_SIZE,
    };
  }

  function filterFor(provider) {
    if (!state.filters[provider.id]) state.filters[provider.id] = defaultModelFilters(provider);
    return state.filters[provider.id];
  }

  function hasActiveModelFilters(provider) {
    const filter = filterFor(provider);
    const base = defaultModelFilters(provider);
    return filter.query.trim() !== "" || filter.freeOnly !== base.freeOnly || filter.feature !== "all";
  }

  function stateBadgeHtml(stateKey) {
    return `<span class="badge ${STATE_BADGES[stateKey]} online-state-badge"><span class="online-dot" aria-hidden="true"></span>${escapeHtml(STATE_LABELS[stateKey])}</span>`;
  }

  function sectionHeadHtml(id, label, count, sub) {
    return `
      <header class="online-section-top">
        <div class="section-head">
          <h3 class="section-label" id="${escapeHtml(id)}">${escapeHtml(label)}</h3>
          ${count ? `<span class="section-count">${escapeHtml(count)}</span>` : ""}
          <span class="section-rule" aria-hidden="true"></span>
        </div>
        ${sub ? `<p class="online-section-sub muted small">${escapeHtml(sub)}</p>` : ""}
      </header>`;
  }

  function syncFilterToolbar(providerId) {
    const provider = providerById(providerId);
    if (!provider) return;
    const filter = filterFor(provider);
    const card = root.querySelector(`#online-provider-${providerId}`);
    if (!card) return;
    const query = card.querySelector('[data-online-filter="query"]');
    if (query instanceof HTMLInputElement) query.value = filter.query;
    const free = card.querySelector('[data-online-filter="freeOnly"]');
    if (free instanceof HTMLInputElement) free.checked = filter.freeOnly;
    const feature = card.querySelector('[data-online-filter="feature"]');
    if (feature instanceof HTMLSelectElement) feature.value = filter.feature;
    const sort = card.querySelector('[data-online-filter="sort"]');
    if (sort instanceof HTMLSelectElement) sort.value = filter.sort;
  }

  function clearFormError(providerId, kind) {
    const key = `${providerId}:${kind}`;
    if (!state.formErrors[key]) return;
    delete state.formErrors[key];
    const form = root.querySelector(`form[data-online-form="${kind}"][data-provider="${providerId}"]`);
    if (!form) return;
    const errorNode = form.querySelector(".online-form-error");
    if (errorNode) errorNode.textContent = "";
    const input = form.querySelector("input");
    if (input instanceof HTMLInputElement) input.removeAttribute("aria-invalid");
  }

  function providerById(id) {
    if (!state.snapshot || !Array.isArray(state.snapshot.providers)) return null;
    return state.snapshot.providers.find((provider) => provider.id === id) || null;
  }

  function normalizeSnapshot(data) {
    const providers = data && Array.isArray(data.providers) ? data.providers : [];
    const detected = data && Array.isArray(data.detected) ? data.detected : [];
    const clean = providers.filter((provider) => provider && typeof provider.id === "string");
    for (const provider of clean) {
      if (!Array.isArray(provider.models)) provider.models = [];
      if (!provider.status || typeof provider.status !== "object") {
        provider.status = { state: "error", message: "", modelCount: 0 };
      }
      filterFor(provider);
    }
    return { providers: clean, detected: Array.isArray(detected) ? detected : [] };
  }

  // -------------------------------------------------------------------------
  // Header, loading and errors
  // -------------------------------------------------------------------------

  function headerHtml() {
    const busy = state.loading || state.detecting;
    const detectedCount = state.snapshot && Array.isArray(state.snapshot.detected) ? state.snapshot.detected.length : 0;
    const detectPrimary = !state.snapshot || detectedCount === 0;
    const detectIcon = ICONS.refresh.replace('class="online-icon"', `class="online-icon${state.detecting ? " online-spin" : ""}"`);
    return `
      <div class="panel-head online-head">
        <div>
          <p class="eyebrow">Online &amp; local APIs</p>
          <h2>Online models</h2>
          <p>Connect Claude, OpenAI, OpenRouter and FreeLLMAPI with your own keys. Keys stay on this computer and are shown only as a mask.</p>
        </div>
        <div class="panel-actions online-head-actions">
          <button type="button" class="btn btn-small ${detectPrimary ? "btn-primary" : ""}" data-online-action="detect" ${busy ? "disabled" : ""}>${detectIcon}<span>${state.detecting ? "Detecting…" : "Detect again"}</span></button>
          <button type="button" class="btn btn-ghost btn-small" data-online-action="open-install">${ICONS.install}<span>Install tools</span></button>
        </div>
      </div>`;
  }

  // -------------------------------------------------------------------------
  // Detected local APIs
  // -------------------------------------------------------------------------

  function detectedHtml() {
    const detected = state.snapshot && Array.isArray(state.snapshot.detected) ? state.snapshot.detected : [];
    if (detected.length === 0) {
      return `
        <div class="empty-state online-empty-state" role="status">
          <span class="empty-icon online-empty-icon" aria-hidden="true">${ICONS.radar}</span>
          <div class="online-empty-copy">
            <h4>No local API answered</h4>
            <p>${escapeHtml(LOCAL_API_HINT)}</p>
            <p class="online-empty-ports muted small">Checks: ${escapeHtml(LOCAL_API_PORTS)}</p>
            <div class="empty-actions online-empty-actions">
              <button type="button" class="btn btn-primary btn-small" data-online-action="detect">${ICONS.refresh}<span>Detect again</span></button>
              <button type="button" class="btn btn-small" data-online-action="open-install">Install a local server</button>
              <a class="btn btn-ghost btn-small" href="#chat">Open Chat</a>
            </div>
          </div>
        </div>`;
    }
    const cards = detected
      .map((item) => {
        const models = Array.isArray(item.models) ? item.models : [];
        const shown = models.slice(0, 6);
        const chips = shown.map((name) => `<span class="online-chip" title="${escapeHtml(name)}">${escapeHtml(name)}</span>`).join("");
        const rest = models.length - shown.length;
        const extra = rest > 0
          ? `<span class="online-chip online-chip-more" title="${escapeHtml(models.slice(shown.length).join(", "))}">+${rest} more</span>`
          : "";
        const chipsHtml = models.length
          ? `<div class="online-chips">${chips}${extra}</div>`
          : `<p class="online-api-nomodels muted small">No models are loaded in this API yet.</p>`;
        const externalUrl = safeUrl(item.url);
        const count = Number(item.modelCount) || models.length || 0;
        const countLabel = `${formatNumber(count)} ${count === 1 ? "model" : "models"}`;
        const freeLlmProvider = item.chatProvider === "freellmapi" ? providerById("freellmapi") : null;
        const freeLlmReady = Boolean(freeLlmProvider && freeLlmProvider.keyConfigured && freeLlmProvider.status && freeLlmProvider.status.state === "connected");
        const stateBadge = item.chatProvider === "freellmapi" && !freeLlmReady
          ? `<span class="badge badge-warn online-state-badge"><span class="online-dot" aria-hidden="true"></span>Needs key</span>`
          : `<span class="badge badge-ok online-state-badge"><span class="online-dot" aria-hidden="true"></span>Reachable</span>`;
        const actions = [];
        if (item.chatProvider === "llamacpp") {
          const chatUrl = safeUrl(item.chatUrl || item.url);
          actions.push(
            `<button type="button" class="btn btn-primary btn-small" data-online-action="use-detected" data-provider="llamacpp" data-model="${escapeHtml(models[0] || "")}" data-url="${escapeHtml(chatUrl)}" data-label="${escapeHtml(item.label || "this server")}" ${chatUrl ? "" : "disabled"} ${chatUrl ? "" : 'title="This server did not report a usable address."'}>Use in Chat</button>`,
          );
        } else if (item.chatProvider === "ollama") {
          actions.push(`<a class="btn btn-primary btn-small" href="#chat" data-online-action="open-chat">Open Chat</a>`);
        } else if (item.chatProvider === "freellmapi") {
          if (freeLlmReady) {
            actions.push(
              `<button type="button" class="btn btn-primary btn-small" data-online-action="use-detected" data-provider="freellmapi" data-model="${escapeHtml(models[0] || "auto")}" data-url="" data-label="${escapeHtml(item.label || "FreeLLMAPI")}">Use in Chat</button>`,
            );
          } else {
            actions.push(
              `<button type="button" class="btn btn-primary btn-small" data-online-action="focus-provider" data-provider="freellmapi">Configure key</button>`,
            );
          }
        }
        const externalLink = externalUrl
          ? `<a class="btn btn-ghost btn-small online-external-link" href="${escapeHtml(externalUrl)}" target="_blank" rel="noopener noreferrer">Open ↗</a>`
          : "";
        return `
          <article class="card online-api-card" data-detected-api="${escapeHtml(item.id || "")}">
            <header class="online-api-head">
              <div class="online-api-id">
                ${detectedGlyph(item.id)}
                <div class="online-api-titles">
                  <h3>${escapeHtml(item.label || item.id || "Local API")}</h3>
                  <p class="online-api-count muted small">${escapeHtml(countLabel)}</p>
                </div>
              </div>
              ${stateBadge}
            </header>
            <code class="online-api-url">${escapeHtml(item.url || "")}</code>
            ${chipsHtml}
            ${item.hint ? `<p class="online-hint muted small">${escapeHtml(item.hint)}</p>` : ""}
            <footer class="online-api-actions">${actions.join("")}${externalLink}</footer>
          </article>`;
      })
      .join("");
    return `<div class="online-detected-grid">${cards}</div>`;
  }

  // -------------------------------------------------------------------------
  // Provider model browser
  // -------------------------------------------------------------------------

  function filteredModels(provider) {
    const filter = filterFor(provider);
    const all = Array.isArray(provider.models) ? provider.models : [];
    let list = all.slice();
    if (filter.freeOnly) list = list.filter((model) => model.free === true);
    if (filter.feature && filter.feature !== "all") {
      list = list.filter((model) => Array.isArray(model.features) && model.features.includes(filter.feature));
    }
    const query = filter.query.trim().toLowerCase();
    if (query) {
      list = list.filter((model) => `${model.name || ""} ${model.id || ""}`.toLowerCase().includes(query));
    }
    const byName = (a, b) => String(a.name || a.id || "").localeCompare(String(b.name || b.id || ""), undefined, { sensitivity: "base" });
    if (filter.sort === "context") {
      list.sort((a, b) => (Number(b.contextLength) || 0) - (Number(a.contextLength) || 0) || byName(a, b));
    } else if (filter.sort === "free") {
      list.sort((a, b) => (b.free === true ? 1 : 0) - (a.free === true ? 1 : 0) || byName(a, b));
    } else {
      list.sort(byName);
    }
    return { all, list, visible: list.slice(0, filter.limit), filter };
  }

  function modelCountText(provider) {
    const { all, list } = filteredModels(provider);
    if (all.length === 0) return "";
    if (list.length === all.length) return `${formatNumber(all.length)} ${all.length === 1 ? "model" : "models"}`;
    return `${formatNumber(list.length)} of ${formatNumber(all.length)} models`;
  }

  function modelCardHtml(provider, model) {
    const features = Array.isArray(model.features) ? model.features : [];
    const pills = features.length
      ? features.map((feature) => `<span class="online-feature-pill">${escapeHtml(FEATURE_LABELS[feature] || feature)}</span>`).join("")
      : `<span class="online-feature-pill is-muted">Features not listed</span>`;
    const pageUrl = safeUrl(model.pageUrl);
    const context = contextLabel(model.contextLength);
    const statusKey = provider.status && provider.status.state ? provider.status.state : "error";
    const canChat = provider.keyConfigured === true && statusKey === "connected";
    const chatHint = provider.keyConfigured
      ? statusKey === "error" ? "Key not verified" : "Not connected"
      : "Save a key to chat";
    return `
      <article class="online-model-card">
        <header class="online-model-head">
          <h4 class="online-model-name" title="${escapeHtml(model.id || "")}">${escapeHtml(model.name || model.id || "Model")}</h4>
          ${model.free === true ? `<span class="badge badge-ok online-free-badge">Free</span>` : ""}
        </header>
        <code class="online-model-id">${escapeHtml(model.id || "")}</code>
        <div class="online-feature-pills">${pills}</div>
        <p class="online-model-meta muted small">${context ? `${escapeHtml(context)} context` : "Context size not listed"}</p>
        <footer class="online-model-actions">
          ${pageUrl ? `<a class="btn btn-ghost btn-small online-model-link" href="${escapeHtml(pageUrl)}" target="_blank" rel="noopener noreferrer">Open page ↗</a>` : ""}
          ${canChat
            ? `<button type="button" class="btn btn-primary btn-small online-model-use" data-online-action="use-chat" data-provider="${escapeHtml(provider.id)}" data-model="${escapeHtml(model.id || "")}">Use in Chat</button>`
            : `<span class="online-model-hint muted small">${escapeHtml(chatHint)}</span>`}
        </footer>
      </article>`;
  }

  function modelResultsHtml(provider) {
    const { all, list, visible } = filteredModels(provider);
    if (all.length === 0) return "";
    if (list.length === 0) {
      return `
        <div class="online-empty-models">
          <p><strong>No models match your filters.</strong> <span class="muted small">Try a different search or clear the filters.</span></p>
          <button type="button" class="btn btn-small" data-online-action="clear-filters" data-provider="${escapeHtml(provider.id)}">Clear filters</button>
        </div>`;
    }
    const cards = visible.map((model) => modelCardHtml(provider, model)).join("");
    const remaining = list.length - visible.length;
    const more = remaining > 0
      ? `<div class="online-more"><button type="button" class="btn btn-ghost btn-small" data-online-action="show-more" data-provider="${escapeHtml(provider.id)}">Show ${Math.min(PAGE_SIZE, remaining)} more ${remaining === 1 ? "model" : "models"}</button></div>`
      : "";
    return `<div class="online-models-grid">${cards}</div>${more}`;
  }

  function updateModelResults(providerId) {
    const provider = providerById(providerId);
    if (!provider) return;
    const body = root.querySelector(`#online-models-body-${providerId}`);
    if (body) body.innerHTML = modelResultsHtml(provider);
    const count = root.querySelector(`#online-models-count-${providerId}`);
    if (count) count.textContent = modelCountText(provider);
    const clear = root.querySelector(`[data-online-filter-clear="${providerId}"]`);
    if (clear instanceof HTMLElement) clear.hidden = !hasActiveModelFilters(provider);
  }

  function modelsSectionHtml(provider) {
    const filter = filterFor(provider);
    const models = Array.isArray(provider.models) ? provider.models : [];
    const status = provider.status || { state: "error", message: "", modelCount: 0 };
    const stateKey = STATE_LABELS[status.state] ? status.state : "error";
    const hasFree = models.some((model) => model.free === true);
    const hasPaid = models.some((model) => model.free !== true);
    const showFreeToggle = provider.id === "openrouter" || (hasFree && hasPaid);
    const refreshButton = `<button type="button" class="btn btn-ghost btn-small online-models-refresh" data-online-action="refresh-models" data-provider="${escapeHtml(provider.id)}">${ICONS.refresh}<span>Refresh models</span></button>`;

    if (models.length === 0) {
      let message;
      if (stateKey === "key-needed") {
        message = provider.id === "freellmapi"
          ? "Start FreeLLMAPI and paste its unified key to load models."
          : "Add your API key to load models.";
      } else if (stateKey === "unreachable") {
        message = provider.id === "freellmapi"
          ? "Models will load here once FreeLLMAPI is running. Start it, then press Refresh models."
          : "Models will load here once the provider answers. Check the message above, then press Refresh models.";
      } else if (stateKey === "error") {
        message = provider.keyConfigured
          ? "Models will load here once the key is accepted. Check the message above, then press Refresh models."
          : "Models will load here once the provider answers. Check the message above, then press Refresh models.";
      } else {
        message = "No models to show yet. Press Refresh models to try again.";
      }
      return `
        <div class="online-models-head">
          <div class="online-models-heading">
            <h4 class="online-models-title">Models</h4>
          </div>
          ${refreshButton}
        </div>
        <div class="online-models-empty">
          <span class="online-models-empty-icon" aria-hidden="true">${ICONS.cube}</span>
          <div class="online-models-empty-copy">
            <strong>No models loaded yet</strong>
            <p class="muted small">${escapeHtml(message)}</p>
          </div>
        </div>`;
    }

    const options = Object.entries(FEATURE_LABELS)
      .map(([key, label]) => `<option value="${key}" ${filter.feature === key ? "selected" : ""}>${escapeHtml(label)}</option>`)
      .join("");
    const showClear = hasActiveModelFilters(provider);
    return `
      <div class="online-models-head">
        <div class="online-models-heading">
          <h4 class="online-models-title">Models</h4>
          <span class="online-models-count muted small" id="online-models-count-${escapeHtml(provider.id)}">${escapeHtml(modelCountText(provider))}</span>
        </div>
        ${refreshButton}
      </div>
      <div class="online-models-toolbar">
        <div class="online-search-field">
          ${ICONS.search}
          <input type="search" data-online-filter="query" data-provider="${escapeHtml(provider.id)}" value="${escapeHtml(filter.query)}" placeholder="Search models" autocomplete="off" spellcheck="false" maxlength="120" aria-label="Search ${escapeHtml(provider.label)} models">
        </div>
        ${showFreeToggle ? `<label class="switch online-free-toggle"><input type="checkbox" data-online-filter="freeOnly" data-provider="${escapeHtml(provider.id)}" ${filter.freeOnly ? "checked" : ""}><span>Free only</span></label>` : ""}
        <select data-online-filter="feature" data-provider="${escapeHtml(provider.id)}" aria-label="Filter ${escapeHtml(provider.label)} models by feature">
          <option value="all" ${filter.feature === "all" ? "selected" : ""}>All features</option>
          ${options}
        </select>
        <select data-online-filter="sort" data-provider="${escapeHtml(provider.id)}" aria-label="Sort ${escapeHtml(provider.label)} models">
          <option value="name" ${filter.sort === "name" ? "selected" : ""}>Name A–Z</option>
          <option value="context" ${filter.sort === "context" ? "selected" : ""}>Context size</option>
          <option value="free" ${filter.sort === "free" ? "selected" : ""}>Free first</option>
        </select>
        <button type="button" class="btn btn-ghost btn-small online-clear-filters" data-online-filter-clear="${escapeHtml(provider.id)}" data-online-action="clear-filters" data-provider="${escapeHtml(provider.id)}" ${showClear ? "" : "hidden"}>Clear filters</button>
      </div>
      <div id="online-models-body-${escapeHtml(provider.id)}">${modelResultsHtml(provider)}</div>`;
  }

  // -------------------------------------------------------------------------
  // Provider cards
  // -------------------------------------------------------------------------

  function providerCardHtml(provider) {
    const status = provider.status || { state: "error", message: "", modelCount: 0 };
    const stateKey = STATE_LABELS[status.state] ? status.state : "error";
    const siteUrl = safeUrl(provider.siteUrl);
    const keysUrl = safeUrl(provider.keysUrl);
    const localUrl = provider.id === "freellmapi" ? safeUrl(provider.url) : "";
    const links = [
      siteUrl ? `<a href="${escapeHtml(siteUrl)}" target="_blank" rel="noopener noreferrer">Website ↗</a>` : "",
      keysUrl
        ? `<a href="${escapeHtml(keysUrl)}" target="_blank" rel="noopener noreferrer">${provider.id === "freellmapi" ? "Install / downloads ↗" : "Get API key ↗"}</a>`
        : "",
      localUrl ? `<a href="${escapeHtml(localUrl)}" target="_blank" rel="noopener noreferrer">Open dashboard ↗</a>` : "",
    ].filter(Boolean).join("");

    const keyDraft = state.keyDrafts[provider.id] ?? "";
    const keyError = state.formErrors[`${provider.id}:key`] || "";
    const keyPlaceholder = provider.keyConfigured
      ? "Paste a new key to replace it"
      : provider.id === "freellmapi"
        ? "Paste the unified key"
        : "Paste your API key";
    const keyPrimary = !provider.keyConfigured || stateKey === "error";
    const keyNoteId = `online-key-note-${escapeHtml(provider.id)}`;
    const keyErrorId = `online-key-error-${escapeHtml(provider.id)}`;
    const savedKey = provider.keyConfigured
      ? `<span class="online-saved-key" title="Saved key (shown masked)"><span class="online-dot" aria-hidden="true"></span><span>Saved</span><code>${escapeHtml(provider.keyMasked || "••••")}</code></span>`
      : `<span class="online-key-state muted small">No key saved</span>`;
    const keyForm = `
      <form class="online-key-form online-form-panel" data-online-form="key" data-provider="${escapeHtml(provider.id)}" novalidate>
        <div class="online-form-head">
          <label class="online-form-label" for="online-key-${escapeHtml(provider.id)}">API key</label>
          ${savedKey}
        </div>
        <div class="online-form-row">
          <input type="password" id="online-key-${escapeHtml(provider.id)}" data-online-key-input data-provider="${escapeHtml(provider.id)}" placeholder="${escapeHtml(keyPlaceholder)}" value="${escapeHtml(keyDraft)}" autocomplete="off" spellcheck="false" maxlength="512" aria-label="${escapeHtml(provider.label)} API key" aria-describedby="${keyNoteId} ${keyErrorId}" ${keyError ? 'aria-invalid="true"' : ""}>
          <button type="submit" class="btn btn-small ${keyPrimary ? "btn-primary" : ""}">${provider.keyConfigured ? "Replace key" : "Save key"}</button>
          ${provider.keyConfigured ? `<button type="button" class="btn btn-ghost btn-small online-remove-key" data-online-action="remove-key" data-provider="${escapeHtml(provider.id)}">Remove key</button>` : ""}
        </div>
        <p class="online-form-note muted small" id="${keyNoteId}">${provider.keyConfigured ? "Only a short mask is used for display. Hydra never shows the full key." : "Stored in this app's config on your computer and masked after saving."}</p>
        <p class="online-form-error" id="${keyErrorId}" role="alert">${escapeHtml(keyError)}</p>
      </form>`;

    let urlForm = "";
    if (provider.urlEditable) {
      const urlDraft = state.urlDrafts[provider.id] ?? provider.url ?? "";
      const urlError = state.formErrors[`${provider.id}:url`] || "";
      const urlPrimary = stateKey === "unreachable" && provider.keyConfigured === true;
      const urlNoteId = `online-url-note-${escapeHtml(provider.id)}`;
      const urlErrorId = `online-url-error-${escapeHtml(provider.id)}`;
      urlForm = `
        <form class="online-url-form online-form-panel" data-online-form="url" data-provider="${escapeHtml(provider.id)}" novalidate>
          <div class="online-form-head">
            <label class="online-form-label" for="online-url-${escapeHtml(provider.id)}">FreeLLMAPI address</label>
            <span class="online-key-state muted small">Local router</span>
          </div>
          <div class="online-form-row">
            <input type="url" id="online-url-${escapeHtml(provider.id)}" data-online-url-input data-provider="${escapeHtml(provider.id)}" value="${escapeHtml(urlDraft)}" placeholder="http://127.0.0.1:3001" autocomplete="off" spellcheck="false" maxlength="500" aria-label="FreeLLMAPI address" aria-describedby="${urlNoteId} ${urlErrorId}" ${urlError ? 'aria-invalid="true"' : ""}>
            <button type="submit" class="btn btn-small ${urlPrimary ? "btn-primary" : ""}">Save URL</button>
            <button type="button" class="btn btn-ghost btn-small" data-online-action="reset-url" data-provider="${escapeHtml(provider.id)}">Reset URL</button>
          </div>
          <p class="online-form-note muted small" id="${urlNoteId}">Runs on this computer. Default address: <code>http://127.0.0.1:3001</code>.</p>
          <p class="online-form-error" id="${urlErrorId}" role="alert">${escapeHtml(urlError)}</p>
        </form>`;
    }

    const kindBadge = provider.kind === "local"
      ? `<span class="badge badge-manual">Local router</span>`
      : `<span class="badge badge-info">Cloud API</span>`;
    const errorText = provider.error || status.message || "";
    let statusBlock = "";
    if (errorText && (stateKey === "error" || stateKey === "unreachable")) {
      statusBlock = `<p class="online-provider-notice ${stateKey === "error" ? "is-error" : "is-unreachable"}" role="${stateKey === "error" ? "alert" : "status"}">${escapeHtml(errorText)}</p>`;
    } else if (status.message && (stateKey !== "connected" || (Array.isArray(provider.models) && provider.models.length === 0))) {
      statusBlock = `<p class="online-provider-note muted small">${escapeHtml(status.message)}</p>`;
    }

    return `
      <article class="card online-provider-card" id="online-provider-${escapeHtml(provider.id)}" data-online-provider="${escapeHtml(provider.id)}">
        <header class="online-card-head online-provider-head">
          <div class="online-provider-id">
            ${providerGlyph(provider.id)}
            <div class="online-title-row">
              <h3>${escapeHtml(provider.label || provider.id)}</h3>
              ${kindBadge}
            </div>
          </div>
          ${stateBadgeHtml(stateKey)}
        </header>
        <p class="online-provider-desc">${escapeHtml(provider.description || "")}</p>
        ${links ? `<div class="online-links">${links}</div>` : ""}
        ${statusBlock}
        ${keyForm}
        ${urlForm}
        <div class="online-models-section">${modelsSectionHtml(provider)}</div>
      </article>`;
  }

  // -------------------------------------------------------------------------
  // CLI tools section
  // -------------------------------------------------------------------------

  function toolPrimaryMethod(tool, methods) {
    const runnable = methods.filter((method) => method && method.runnable === true);
    const isUpdate = (method) => /update/i.test(`${method.id || ""} ${method.label || ""}`);
    const updates = runnable.filter(isUpdate);
    const installs = runnable.filter((method) => !isUpdate(method));
    const primary = tool.installed ? updates[0] || installs[0] : installs[0] || updates[0];
    if (!primary) return null;
    return { method: primary, label: isUpdate(primary) ? "Update" : "Install" };
  }

  function jobStatusBadge(job) {
    if (job.status === "done") return `<span class="badge badge-ok online-state-badge"><span class="online-dot" aria-hidden="true"></span>Done</span>`;
    if (job.status === "error") return `<span class="badge badge-danger online-state-badge"><span class="online-dot" aria-hidden="true"></span>Failed</span>`;
    return `<span class="badge badge-info online-state-badge"><span class="online-dot" aria-hidden="true"></span>Running…</span>`;
  }

  function startToolPolling(toolId, jobId) {
    const tick = async () => {
      const current = state.toolJobs[toolId];
      if (!current || current.id !== jobId) return;
      try {
        const data = await api(`/api/install/jobs/${encodeURIComponent(jobId)}`);
        const latest = state.toolJobs[toolId];
        if (!latest || latest.id !== jobId) return;
        const job = data && data.job ? data.job : null;
        if (!job) throw new Error("Install job not found.");
        latest.status = job.status;
        latest.output = typeof job.output === "string" ? job.output : "";
        latest.exitCode = job.exitCode;
        latest.failures = 0;
        if (job.status === "running") {
          render();
          setTimeout(tick, 800);
          return;
        }
        if (job.status === "done") toast(`${job.toolName || "Tool"} install finished. Check the output below.`, "success");
        else toast(`${job.toolName || "Tool"} install failed (exit code ${job.exitCode ?? "?"}). Read the output below.`, "error");
        try {
          state.install = await api("/api/install");
          state.installError = "";
        } catch {
          // Keep the last catalog; the job output stays visible.
        }
        render();
      } catch (error) {
        const latest = state.toolJobs[toolId];
        if (!latest || latest.id !== jobId) return;
        latest.failures = (latest.failures || 0) + 1;
        if (latest.failures >= 5) {
          latest.status = "error";
          latest.output += `\nLost connection to the Hydra server: ${error && error.message ? error.message : "unknown error"}\n`;
          render();
          toast("Lost contact with the install job. Check the output below.", "error");
          return;
        }
        setTimeout(tick, 1200);
      }
    };
    setTimeout(tick, 500);
  }

  function toolsHtml() {
    const tools = state.install && Array.isArray(state.install.tools)
      ? state.install.tools.filter((tool) => tool && TOOL_IDS.includes(tool.id))
      : [];
    const installedCount = tools.filter((tool) => tool.installed).length;
    const count = tools.length ? `${installedCount} of ${tools.length} installed` : "";
    let body;
    if (tools.length === 0) {
      const message = state.installError
        ? `Could not read the install list: ${state.installError}`
        : "Tool install options are not available right now.";
      body = `
        <div class="online-tools-empty" role="status">
          <span class="online-models-empty-icon" aria-hidden="true">${ICONS.terminal}</span>
          <div class="online-tools-empty-copy">
            <strong>Tool list unavailable</strong>
            <p class="muted small">${escapeHtml(message)}</p>
          </div>
          <button type="button" class="btn btn-small" data-online-action="open-install">Open Install</button>
        </div>`;
    } else {
      body = `
        <div class="online-tools-grid">
          ${tools
            .map((tool) => {
              const methods = Array.isArray(tool.methods) ? tool.methods : [];
              const gui = methods.filter((method) => safeUrl(method.url)).slice(0, 2);
              const links = gui
                .map((method) => `<a class="btn btn-ghost btn-small" href="${escapeHtml(safeUrl(method.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(method.label || "Open download page")} ↗</a>`)
                .join("");
              const primary = toolPrimaryMethod(tool, methods);
              const job = state.toolJobs[tool.id];
              const running = Boolean(job && job.status === "running");
              const runButton = primary
                ? `<button type="button" class="btn btn-primary btn-small online-tool-run" data-online-action="run-tool" data-tool="${escapeHtml(tool.id)}" data-method="${escapeHtml(primary.method.id || "")}" ${running ? "disabled" : ""}>${running ? `<span class="online-spinner online-spinner-xs" aria-hidden="true"></span><span>Running…</span>` : escapeHtml(primary.label)}</button>`
                : "";
              const isOpen = state.jobOutputOpen[tool.id] !== false;
              const jobHtml = job
                ? `<details class="online-tool-job" data-online-job="${escapeHtml(tool.id)}" ${isOpen ? "open" : ""}>
                    <summary class="online-tool-job-head">
                      <span class="online-tool-job-chevron" aria-hidden="true">${ICONS.chevron}</span>
                      <span class="online-tool-job-status" role="status">${jobStatusBadge(job)}</span>
                      <span class="online-tool-job-label">${escapeHtml(job.label || "Install output")}</span>
                      ${job.exitCode != null && job.status !== "running" ? `<span class="online-tool-exit muted small">Exit ${escapeHtml(job.exitCode)}</span>` : ""}
                    </summary>
                    <pre class="online-tool-output" tabindex="0" aria-label="Install output for ${escapeHtml(tool.name || tool.id)}">${escapeHtml(job.output ? job.output.slice(-4000) : job.status === "running" ? "Starting…" : "No output.")}</pre>
                  </details>`
                : "";
              return `
                <article class="card online-tool-card" data-online-tool="${escapeHtml(tool.id)}">
                  <header class="online-card-head online-tool-head">
                    <div class="online-provider-id">
                      ${toolGlyph(tool.id)}
                      <div class="online-title-row">
                        <h3>${escapeHtml(tool.name || tool.id)}</h3>
                      </div>
                    </div>
                    <span class="badge ${tool.installed ? "badge-ok" : "badge-muted"} online-state-badge"><span class="online-dot" aria-hidden="true"></span>${tool.installed ? "Installed" : "Not found"}</span>
                  </header>
                  <p class="online-tool-summary">${escapeHtml(tool.summary || "")}</p>
                  ${tool.installed && tool.foundAt ? `<div class="online-found"><span class="online-found-label">Found at</span><code class="path-value online-path">${escapeHtml(tool.foundAt)}</code></div>` : ""}
                  ${tool.portHint ? `<p class="online-tool-hint muted small">${escapeHtml(tool.portHint)}</p>` : ""}
                  <footer class="online-tool-actions">
                    ${runButton}
                    ${links}
                    <button type="button" class="btn btn-ghost btn-small online-tool-more" data-online-action="open-install">More options</button>
                  </footer>
                  ${jobHtml}
                </article>`;
            })
            .join("")}
        </div>`;
    }
    return `
      <section class="online-section" aria-labelledby="online-tools-title">
        ${sectionHeadHtml("online-tools-title", "Tools", count, "Install or update Claude Code, Codex CLI and FreeLLMAPI. Hydra runs fixed commands and shows the output here.")}
        ${body}
      </section>`;
  }

  // -------------------------------------------------------------------------
  // Full render
  // -------------------------------------------------------------------------

  function render() {
    if (state.loading && !state.snapshot) {
      root.innerHTML = `
        ${headerHtml()}
        <div class="online-loading card" role="status" aria-live="polite">
          <span class="online-spinner" aria-hidden="true"></span>
          <div>
            <strong>Checking local APIs and provider keys…</strong>
            <p class="muted small">Hydra checks local ports and online providers. This takes a moment.</p>
          </div>
        </div>`;
      return;
    }
    if (state.error && !state.snapshot) {
      root.innerHTML = `
        ${headerHtml()}
        <div class="notice notice-error online-error" role="alert">
          <div class="online-error-copy">
            <strong>Could not load online providers.</strong>
            <p>${escapeHtml(state.error)}</p>
          </div>
          <div class="notice-actions"><button type="button" class="btn btn-small" data-online-action="retry">Try again</button></div>
        </div>`;
      return;
    }
    if (!state.snapshot) {
      root.innerHTML = `${headerHtml()}<p class="loading">Loading online models and local APIs…</p>`;
      return;
    }

    const providers = state.snapshot.providers;
    const detected = state.snapshot.detected || [];
    const providerCards = providers.length
      ? `<div class="online-provider-grid">${providers.map(providerCardHtml).join("")}</div>`
      : `<div class="empty-state online-empty-state"><span class="empty-icon online-empty-icon" aria-hidden="true">${ICONS.server}</span><div class="online-empty-copy"><h4>No online providers</h4><p>The server did not list any online providers.</p></div></div>`;
    const refreshError = state.error
      ? `<div class="notice notice-error online-error" role="alert"><div class="online-error-copy"><strong>Refresh failed.</strong><p>${escapeHtml(state.error)}</p></div></div>`
      : "";

    root.innerHTML = `
      ${headerHtml()}
      ${refreshError}
      <section class="online-section" aria-labelledby="online-local-title">
        ${sectionHeadHtml("online-local-title", "Running on this machine", detected.length ? `${detected.length} reachable` : "None found", "Local model APIs that answer right now. Pick one in Chat with the buttons below.")}
        ${detectedHtml()}
      </section>
      <section class="online-section" aria-labelledby="online-providers-title">
        ${sectionHeadHtml("online-providers-title", "Online providers", providers.length ? `${providers.length} services` : "", "Bring your own key. Keys stay in your local config and are shown only as a short mask.")}
        ${providerCards}
      </section>
      ${toolsHtml()}`;
  }

  // -------------------------------------------------------------------------
  // Data loading
  // -------------------------------------------------------------------------

  async function loadAll() {
    state.loading = true;
    state.error = "";
    render();
    const [onlineResult, installResult] = await Promise.allSettled([api("/api/online"), api("/api/install")]);
    if (onlineResult.status === "fulfilled") {
      state.snapshot = normalizeSnapshot(onlineResult.value);
    } else {
      state.error = onlineResult.reason && onlineResult.reason.message ? onlineResult.reason.message : "Could not load online providers.";
    }
    if (installResult.status === "fulfilled") {
      state.install = installResult.value;
      state.installError = "";
    } else {
      state.install = null;
      state.installError = installResult.reason && installResult.reason.message ? installResult.reason.message : "Could not load the install list.";
    }
    state.loading = false;
    render();
  }

  async function reloadSnapshot() {
    const data = await api("/api/online");
    state.snapshot = normalizeSnapshot(data);
    state.error = "";
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  async function submitKeyForm(providerId, form) {
    const provider = providerById(providerId);
    if (!provider) return;
    const input = form.querySelector("[data-online-key-input]");
    const value = input instanceof HTMLInputElement ? input.value.trim() : "";
    const errorNode = form.querySelector(".online-form-error");
    if (!value) {
      state.formErrors[`${providerId}:key`] = "Paste an API key first.";
      if (errorNode) errorNode.textContent = state.formErrors[`${providerId}:key`];
      if (input instanceof HTMLInputElement) input.focus();
      return;
    }
    const submit = form.querySelector("button[type=submit]");
    if (submit instanceof HTMLButtonElement) submit.disabled = true;
    try {
      await api(`/api/online/${encodeURIComponent(providerId)}`, { method: "PUT", body: { key: value } });
      state.keyDrafts[providerId] = "";
      state.formErrors[`${providerId}:key`] = "";
      toast(`${provider.label} key saved.`, "success");
      await reloadSnapshot();
      render();
    } catch (error) {
      state.keyDrafts[providerId] = value;
      state.formErrors[`${providerId}:key`] = error && error.message ? error.message : "Could not save the key.";
      render();
      const inputAfter = root.querySelector(`#online-key-${providerId}`);
      if (inputAfter instanceof HTMLInputElement) inputAfter.focus();
    }
  }

  async function submitUrlForm(providerId, form) {
    const provider = providerById(providerId);
    if (!provider) return;
    const input = form.querySelector("[data-online-url-input]");
    const value = input instanceof HTMLInputElement ? input.value.trim() : "";
    const errorNode = form.querySelector(".online-form-error");
    if (!value) {
      state.formErrors[`${providerId}:url`] = "Enter a URL, or press Reset URL.";
      if (errorNode) errorNode.textContent = state.formErrors[`${providerId}:url`];
      if (input instanceof HTMLInputElement) input.focus();
      return;
    }
    const submit = form.querySelector("button[type=submit]");
    if (submit instanceof HTMLButtonElement) submit.disabled = true;
    try {
      await api(`/api/online/${encodeURIComponent(providerId)}`, { method: "PUT", body: { url: value } });
      state.urlDrafts[providerId] = "";
      state.formErrors[`${providerId}:url`] = "";
      toast(`${provider.label} address saved.`, "success");
      await reloadSnapshot();
      render();
    } catch (error) {
      state.urlDrafts[providerId] = value;
      state.formErrors[`${providerId}:url`] = error && error.message ? error.message : "Could not save the URL.";
      render();
      const inputAfter = root.querySelector(`#online-url-${providerId}`);
      if (inputAfter instanceof HTMLInputElement) inputAfter.focus();
    }
  }

  async function removeKey(providerId, button) {
    const provider = providerById(providerId);
    if (!provider) return;
    if (button instanceof HTMLButtonElement) button.disabled = true;
    try {
      await api(`/api/online/${encodeURIComponent(providerId)}/key`, { method: "DELETE" });
      state.keyDrafts[providerId] = "";
      state.formErrors[`${providerId}:key`] = "";
      toast(`${provider.label} key removed.`, "success");
      await reloadSnapshot();
      render();
    } catch (error) {
      state.formErrors[`${providerId}:key`] = error && error.message ? error.message : "Could not remove the key.";
      render();
    }
  }

  async function resetUrl(providerId, button) {
    const provider = providerById(providerId);
    if (!provider) return;
    if (button instanceof HTMLButtonElement) button.disabled = true;
    try {
      await api(`/api/online/${encodeURIComponent(providerId)}`, { method: "PUT", body: { url: "" } });
      state.urlDrafts[providerId] = "";
      state.formErrors[`${providerId}:url`] = "";
      toast(`${provider.label} address reset to the default.`, "success");
      await reloadSnapshot();
      render();
    } catch (error) {
      state.formErrors[`${providerId}:url`] = error && error.message ? error.message : "Could not reset the URL.";
      render();
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  root.addEventListener("submit", (event) => {
    const form = event.target instanceof Element ? event.target.closest("form[data-online-form]") : null;
    if (!form) return;
    event.preventDefault();
    const providerId = form.getAttribute("data-provider") || "";
    const kind = form.getAttribute("data-online-form") || "";
    if (kind === "key") void submitKeyForm(providerId, form);
    else if (kind === "url") void submitUrlForm(providerId, form);
  });

  root.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.matches("[data-online-key-input]")) {
      const providerId = target.getAttribute("data-provider") || "";
      if (target instanceof HTMLInputElement) state.keyDrafts[providerId] = target.value;
      clearFormError(providerId, "key");
      return;
    }
    if (target.matches("[data-online-url-input]")) {
      const providerId = target.getAttribute("data-provider") || "";
      if (target instanceof HTMLInputElement) state.urlDrafts[providerId] = target.value;
      clearFormError(providerId, "url");
      return;
    }
    if (target.matches('[data-online-filter="query"]')) {
      if (!(target instanceof HTMLInputElement)) return;
      const providerId = target.getAttribute("data-provider") || "";
      const provider = providerById(providerId);
      if (!provider) return;
      const filter = filterFor(provider);
      filter.query = target.value;
      filter.limit = PAGE_SIZE;
      updateModelResults(providerId);
    }
  });

  root.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLSelectElement)) return;
    const kind = target.getAttribute("data-online-filter");
    if (!kind) return;
    const providerId = target.getAttribute("data-provider") || "";
    const provider = providerById(providerId);
    if (!provider) return;
    const filter = filterFor(provider);
    if (kind === "freeOnly" && target instanceof HTMLInputElement) filter.freeOnly = target.checked;
    else if (kind === "feature") filter.feature = target.value || "all";
    else if (kind === "sort") filter.sort = target.value || "name";
    else return;
    filter.limit = PAGE_SIZE;
    updateModelResults(providerId);
  });

  root.addEventListener("click", async (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-online-action]") : null;
    if (!target) return;
    if (target instanceof HTMLButtonElement && target.disabled) return;
    const action = target.getAttribute("data-online-action") || "";
    const providerId = target.getAttribute("data-provider") || "";

    if (action === "open-install") {
      location.hash = "#install";
      return;
    }

    if (action === "retry") {
      void loadAll();
      return;
    }

    if (action === "detect") {
      if (state.detecting) return;
      state.detecting = true;
      render();
      try {
        const [onlineResult, installResult] = await Promise.allSettled([api("/api/online"), api("/api/install")]);
        let onlineOk = false;
        if (onlineResult.status === "fulfilled") {
          state.snapshot = normalizeSnapshot(onlineResult.value);
          state.error = "";
          onlineOk = true;
        } else {
          const message = onlineResult.reason && onlineResult.reason.message ? onlineResult.reason.message : "Could not check providers.";
          toast(message, "error");
        }
        if (installResult.status === "fulfilled") {
          state.install = installResult.value;
          state.installError = "";
        } else {
          state.install = null;
          state.installError = installResult.reason && installResult.reason.message ? installResult.reason.message : "Could not load the install list.";
        }
        if (onlineOk) toast("Checked local APIs and providers.", "success");
      } finally {
        state.detecting = false;
        render();
      }
      return;
    }

    if (action === "use-detected") {
      const url = safeUrl(target.getAttribute("data-url") || "");
      const provider = target.getAttribute("data-provider") || "llamacpp";
      const model = target.getAttribute("data-model") || "";
      const label = target.getAttribute("data-label") || "this server";
      if (!url && !model) return;
      if (target instanceof HTMLButtonElement) target.disabled = true;
      try {
        if (url) await api("/api/chat/settings", { method: "PUT", body: { llamacppUrl: url } });
        if (model) {
          try {
            localStorage.setItem(PENDING_CHAT_KEY, JSON.stringify({ provider, model }));
          } catch {
            // Chat opens anyway; the user can pick the model there.
          }
          toast(`Opening Chat with ${model} on ${label}.`, "success");
          location.hash = "#chat";
        } else {
          toast(`Chat now uses ${label} at ${url}. Open Chat and pick a model.`, "success");
        }
      } catch (error) {
        toast(error && error.message ? error.message : "Could not set the chat server URL.", "error");
      } finally {
        if (target instanceof HTMLButtonElement) target.disabled = false;
      }
      return;
    }

    if (action === "run-tool") {
      const toolId = target.getAttribute("data-tool") || "";
      const methodId = target.getAttribute("data-method") || "";
      const tools = state.install && Array.isArray(state.install.tools) ? state.install.tools : [];
      const tool = tools.find((item) => item && item.id === toolId);
      const methods = tool && Array.isArray(tool.methods) ? tool.methods : [];
      const method = methods.find((item) => item && item.id === methodId && item.runnable === true);
      const existing = state.toolJobs[toolId];
      if (!tool || !method || (existing && existing.status === "running")) return;
      const command = method.command || "";
      const ok = window.confirm(`Run this on your computer?\n\n${tool.name}: ${method.label}\n${command}\n\nHydra starts this fixed command and shows its output below.`);
      if (!ok) return;
      if (target instanceof HTMLButtonElement) target.disabled = true;
      try {
        const data = await api("/api/install/run", { method: "POST", body: { tool: tool.id, method: method.id } });
        const job = data && data.job ? data.job : null;
        if (!job || !job.id) throw new Error("The server did not return an install job.");
        state.toolJobs[toolId] = {
          id: job.id,
          status: job.status || "running",
          label: job.label || `${tool.name}: ${method.label}`,
          output: typeof job.output === "string" ? job.output : "",
          exitCode: job.exitCode ?? null,
          failures: 0,
        };
        state.jobOutputOpen[toolId] = true;
        toast(`${tool.name} started. Output shows in the Tools section.`, "info");
        render();
        startToolPolling(toolId, job.id);
      } catch (error) {
        toast(error && error.message ? error.message : "Could not start the install.", "error");
        render();
      }
      return;
    }

    if (action === "open-chat") {
      // Anchor links change the hash on their own.
      return;
    }

    if (action === "focus-provider") {
      const card = root.querySelector(`#online-provider-${providerId}`);
      if (!card) return;
      card.scrollIntoView({ behavior: "smooth", block: "start" });
      const keyInput = card.querySelector("[data-online-key-input]");
      if (keyInput instanceof HTMLInputElement) keyInput.focus({ preventScroll: true });
      return;
    }

    if (action === "clear-filters") {
      const provider = providerById(providerId);
      if (!provider) return;
      state.filters[providerId] = defaultModelFilters(provider);
      syncFilterToolbar(providerId);
      updateModelResults(providerId);
      return;
    }

    if (action === "show-more") {
      const provider = providerById(providerId);
      if (!provider) return;
      const filter = filterFor(provider);
      filter.limit += PAGE_SIZE;
      updateModelResults(providerId);
      return;
    }

    if (action === "use-chat") {
      const model = target.getAttribute("data-model") || "";
      if (!providerId || !model) return;
      try {
        localStorage.setItem(PENDING_CHAT_KEY, JSON.stringify({ provider: providerId, model }));
      } catch {
        // Chat opens anyway; the user can pick the model there.
      }
      toast(`Opening Chat with ${model}.`, "info");
      location.hash = "#chat";
      return;
    }

    if (action === "remove-key") {
      void removeKey(providerId, target);
      return;
    }

    if (action === "reset-url") {
      void resetUrl(providerId, target);
      return;
    }

    if (action === "refresh-models") {
      const provider = providerById(providerId);
      if (!provider) return;
      if (target instanceof HTMLButtonElement) target.disabled = true;
      try {
        const data = await api(`/api/online/${encodeURIComponent(providerId)}/models`);
        provider.models = data && Array.isArray(data.models) ? data.models : [];
        if (data && data.status && typeof data.status === "object") provider.status = data.status;
        provider.error = data && typeof data.error === "string" ? data.error : null;
        if (provider.error) toast(provider.error, "error");
        else toast(`${provider.label} models refreshed.`, "success");
      } catch (error) {
        toast(error && error.message ? error.message : "Could not refresh models.", "error");
      }
      render();
    }
  });

  root.addEventListener(
    "toggle",
    (event) => {
      const details = event.target instanceof Element && event.target.matches("details[data-online-job]") ? event.target : null;
      if (!details) return;
      const toolId = details.getAttribute("data-online-job") || "";
      if (toolId && details instanceof HTMLDetailsElement) state.jobOutputOpen[toolId] = details.open;
    },
    true,
  );

  // Refresh quietly when the user opens the Online tab again.
  registerPanel("online", {
    onShow: async () => {
      if (state.loading || state.detecting) return;
      const [onlineResult, installResult] = await Promise.allSettled([api("/api/online"), api("/api/install")]);
      if (onlineResult.status === "fulfilled") {
        state.snapshot = normalizeSnapshot(onlineResult.value);
        state.error = "";
      }
      if (installResult.status === "fulfilled") {
        state.install = installResult.value;
        state.installError = "";
      }
      render();
    },
  });

  // -------------------------------------------------------------------------
  // Start
  // -------------------------------------------------------------------------

  await loadAll();
}
