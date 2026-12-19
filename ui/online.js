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
  "No local model APIs answered right now. Hydra checks Ollama (11434), llama.cpp (8081), LM Studio (1234), Jan (1337), vLLM (8000) and FreeLLMAPI (3001). Start one, then press Detect again.";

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
  };

  // -------------------------------------------------------------------------
  // State helpers
  // -------------------------------------------------------------------------

  function filterFor(provider) {
    if (!state.filters[provider.id]) {
      state.filters[provider.id] = {
        query: "",
        freeOnly: provider.id === "openrouter",
        feature: "all",
        sort: "name",
        limit: PAGE_SIZE,
      };
    }
    return state.filters[provider.id];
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
    return `
      <div class="panel-head online-head">
        <div>
          <h2>Online models</h2>
          <p>Connect online APIs and CLI tools with your own keys. Keys stay on this computer and are never shown in full.</p>
        </div>
        <div class="online-head-actions">
          <button type="button" class="btn btn-primary" data-online-action="detect" ${busy ? "disabled" : ""}>${state.detecting ? "Detecting…" : "Detect again"}</button>
          <button type="button" class="btn btn-ghost" data-online-action="open-install">Install tools</button>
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
        <div class="notice notice-info online-detected-empty" role="status">
          <strong>Nothing detected right now.</strong> ${escapeHtml(LOCAL_API_HINT)}
          <div class="notice-actions">
            <button type="button" class="btn btn-small" data-online-action="open-install">Install a local server</button>
          </div>
        </div>`;
    }
    const cards = detected
      .map((item) => {
        const models = Array.isArray(item.models) ? item.models : [];
        const chips = models.slice(0, 8).map((name) => `<span class="online-chip" title="${escapeHtml(name)}">${escapeHtml(name)}</span>`).join("");
        const extra = models.length > 8 ? `<span class="online-chip online-chip-more">+${models.length - 8} more</span>` : "";
        const chipsHtml = models.length
          ? `<div class="online-chips">${chips}${extra}</div>`
          : `<p class="muted small">No models are loaded in this API yet.</p>`;
        const externalUrl = safeUrl(item.url);
        const actions = [];
        if (item.chatProvider === "llamacpp") {
          const chatUrl = safeUrl(item.chatUrl || item.url);
          actions.push(
            `<button type="button" class="btn btn-primary btn-small" data-online-action="use-detected" data-provider="llamacpp" data-model="${escapeHtml(models[0] || "")}" data-url="${escapeHtml(chatUrl)}" data-label="${escapeHtml(item.label || "this server")}" ${chatUrl ? "" : "disabled"}>Use in Chat</button>`,
          );
        } else if (item.chatProvider === "ollama") {
          actions.push(`<a class="btn btn-primary btn-small" href="#chat" data-online-action="open-chat">Open Chat</a>`);
        } else if (item.chatProvider === "freellmapi") {
          const configured = providerById("freellmapi");
          const ready = Boolean(configured && configured.keyConfigured && configured.status && configured.status.state === "connected");
          if (ready) {
            actions.push(
              `<button type="button" class="btn btn-primary btn-small" data-online-action="use-detected" data-provider="freellmapi" data-model="${escapeHtml(models[0] || "auto")}" data-url="" data-label="${escapeHtml(item.label || "FreeLLMAPI")}">Use in Chat</button>`,
            );
          } else {
            actions.push(
              `<button type="button" class="btn btn-primary btn-small" data-online-action="focus-provider" data-provider="freellmapi">Configure key</button>`,
            );
          }
        }
        if (externalUrl) {
          actions.push(
            `<a class="btn btn-ghost btn-small" href="${escapeHtml(externalUrl)}" target="_blank" rel="noopener noreferrer">Open ↗</a>`,
          );
        }
        return `
          <article class="card online-detected-card">
            <header class="online-card-head">
              <h3>${escapeHtml(item.label || item.id || "Local API")}</h3>
              <span class="badge badge-ok">Reachable</span>
            </header>
            <p class="online-api-meta muted small">
              <code class="path-value">${escapeHtml(item.url || "")}</code>
              <span>${escapeHtml(formatNumber(item.modelCount || models.length || 0))} ${(item.modelCount || models.length) === 1 ? "model" : "models"}</span>
            </p>
            ${chipsHtml}
            ${item.hint ? `<p class="online-hint muted small">${escapeHtml(item.hint)}</p>` : ""}
            <footer class="card-actions">${actions.join("")}</footer>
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
    const canChat = provider.keyConfigured === true && Boolean(provider.status && provider.status.state === "connected");
    return `
      <article class="online-model-card">
        <header class="online-model-head">
          <h4 class="online-model-name" title="${escapeHtml(model.id || "")}">${escapeHtml(model.name || model.id || "Model")}</h4>
          ${model.free === true ? `<span class="badge badge-ok">Free</span>` : ""}
        </header>
        <code class="online-model-id">${escapeHtml(model.id || "")}</code>
        <div class="online-feature-pills">${pills}</div>
        <p class="online-model-meta muted small">${context ? `${escapeHtml(context)} context` : "Context size not listed"}</p>
        <footer class="online-model-actions">
          ${pageUrl ? `<a class="btn btn-ghost btn-small" href="${escapeHtml(pageUrl)}" target="_blank" rel="noopener noreferrer">Open page ↗</a>` : ""}
          ${canChat
            ? `<button type="button" class="btn btn-primary btn-small" data-online-action="use-chat" data-provider="${escapeHtml(provider.id)}" data-model="${escapeHtml(model.id || "")}">Use in Chat</button>`
            : `<span class="muted small">${provider.keyConfigured ? "Key not verified" : "Save a key to chat"}</span>`}
        </footer>
      </article>`;
  }

  function modelResultsHtml(provider) {
    const { all, list, visible, filter } = filteredModels(provider);
    if (all.length === 0) return "";
    if (list.length === 0) {
      return `<p class="online-empty-models muted small">No models match the current filters.</p>`;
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
  }

  function modelsSectionHtml(provider) {
    const filter = filterFor(provider);
    const models = Array.isArray(provider.models) ? provider.models : [];
    const status = provider.status || { state: "error", message: "", modelCount: 0 };
    const hasFree = models.some((model) => model.free === true);
    const hasPaid = models.some((model) => model.free !== true);
    const showFreeToggle = provider.id === "openrouter" || (hasFree && hasPaid);
    const refreshButton = `<button type="button" class="btn btn-ghost btn-small" data-online-action="refresh-models" data-provider="${escapeHtml(provider.id)}">Refresh models</button>`;

    if (models.length === 0) {
      let message;
      if (status.state === "key-needed") {
        message = provider.id === "freellmapi"
          ? "Start FreeLLMAPI and paste its unified key to load models."
          : "Add your API key to load models.";
      } else {
        message = provider.error || status.message || "No models to show yet.";
      }
      return `
        <div class="online-models-head">
          <h4>Models</h4>
          ${refreshButton}
        </div>
        <p class="online-empty-models muted small">${escapeHtml(message)}</p>`;
    }

    const options = Object.entries(FEATURE_LABELS)
      .map(([key, label]) => `<option value="${key}" ${filter.feature === key ? "selected" : ""}>${escapeHtml(label)}</option>`)
      .join("");
    return `
      <div class="online-models-head">
        <div>
          <h4>Models</h4>
          <p class="online-models-count muted small" id="online-models-count-${escapeHtml(provider.id)}">${escapeHtml(modelCountText(provider))}</p>
        </div>
        ${refreshButton}
      </div>
      <div class="online-models-toolbar">
        <input type="search" data-online-filter="query" data-provider="${escapeHtml(provider.id)}" value="${escapeHtml(filter.query)}" placeholder="Search models" autocomplete="off" spellcheck="false" maxlength="120" aria-label="Search ${escapeHtml(provider.label)} models">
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
    const keyPlaceholder = provider.keyConfigured && provider.keyMasked ? `Saved: ${provider.keyMasked}` : "Paste API key";
    const keyForm = `
      <form class="online-key-form" data-online-form="key" data-provider="${escapeHtml(provider.id)}" novalidate>
        <label class="online-form-label" for="online-key-${escapeHtml(provider.id)}">API key</label>
        <div class="online-form-row">
          <input type="password" id="online-key-${escapeHtml(provider.id)}" data-online-key-input data-provider="${escapeHtml(provider.id)}" placeholder="${escapeHtml(keyPlaceholder)}" value="${escapeHtml(keyDraft)}" autocomplete="off" spellcheck="false" maxlength="512" aria-label="${escapeHtml(provider.label)} API key">
          <button type="submit" class="btn btn-primary btn-small">Save key</button>
          ${provider.keyConfigured ? `<button type="button" class="btn btn-ghost btn-small" data-online-action="remove-key" data-provider="${escapeHtml(provider.id)}">Remove key</button>` : ""}
        </div>
        <span class="online-form-note muted small">${provider.keyConfigured ? `Key saved (${escapeHtml(provider.keyMasked || "••••")}). It is never shown in full.` : "Your key stays in your local config and is never shown in full."}</span>
        <p class="online-form-error" role="alert">${escapeHtml(keyError)}</p>
      </form>`;

    let urlForm = "";
    if (provider.urlEditable) {
      const urlDraft = state.urlDrafts[provider.id] ?? provider.url ?? "";
      const urlError = state.formErrors[`${provider.id}:url`] || "";
      urlForm = `
        <form class="online-url-form" data-online-form="url" data-provider="${escapeHtml(provider.id)}" novalidate>
          <label class="online-form-label" for="online-url-${escapeHtml(provider.id)}">FreeLLMAPI address</label>
          <div class="online-form-row">
            <input type="url" id="online-url-${escapeHtml(provider.id)}" data-online-url-input data-provider="${escapeHtml(provider.id)}" value="${escapeHtml(urlDraft)}" placeholder="http://127.0.0.1:3001" autocomplete="off" spellcheck="false" maxlength="500">
            <button type="submit" class="btn btn-primary btn-small">Save URL</button>
            <button type="button" class="btn btn-ghost btn-small" data-online-action="reset-url" data-provider="${escapeHtml(provider.id)}">Reset URL</button>
          </div>
          <span class="online-form-note muted small">FreeLLMAPI runs on this computer. Default address: http://127.0.0.1:3001.</span>
          <p class="online-form-error" role="alert">${escapeHtml(urlError)}</p>
        </form>`;
    }

    const kindBadge = provider.kind === "local"
      ? `<span class="badge badge-manual">Local router</span>`
      : `<span class="badge badge-info">Cloud API</span>`;
    const statusMessage = status.message ? `<span class="muted small">${escapeHtml(status.message)}</span>` : "";
    const errorLine = provider.error
      ? `<p class="online-provider-error" role="alert">${escapeHtml(provider.error)}</p>`
      : "";

    return `
      <article class="card online-provider-card" id="online-provider-${escapeHtml(provider.id)}" data-online-provider="${escapeHtml(provider.id)}">
        <header class="online-card-head">
          <div class="online-title-row">
            <h3>${escapeHtml(provider.label || provider.id)}</h3>
            ${kindBadge}
            <span class="badge ${STATE_BADGES[stateKey]}">${escapeHtml(STATE_LABELS[stateKey])}</span>
          </div>
        </header>
        <p class="online-provider-desc muted small">${escapeHtml(provider.description || "")}</p>
        ${links ? `<div class="online-links">${links}</div>` : ""}
        <div class="online-status-line">
          <span class="badge ${STATE_BADGES[stateKey]}">${escapeHtml(STATE_LABELS[stateKey])}</span>
          ${statusMessage}
        </div>
        ${errorLine}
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
    if (job.status === "done") return `<span class="badge badge-ok">Done</span>`;
    if (job.status === "error") return `<span class="badge badge-danger">Failed</span>`;
    return `<span class="badge badge-info">Running…</span>`;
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
    let body;
    if (tools.length === 0) {
      const message = state.installError
        ? `Could not read the install list: ${escapeHtml(state.installError)}`
        : "Tool install options are not available right now.";
      body = `<p class="online-tools-empty muted small">${message} <button type="button" class="btn btn-ghost btn-small" data-online-action="open-install">Open Install</button></p>`;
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
                ? `<button type="button" class="btn btn-primary btn-small" data-online-action="run-tool" data-tool="${escapeHtml(tool.id)}" data-method="${escapeHtml(primary.method.id || "")}" ${running ? "disabled" : ""}>${running ? "Running…" : escapeHtml(primary.label)}</button>`
                : "";
              const jobHtml = job
                ? `<div class="online-tool-job">
                    <div class="online-tool-job-head">
                      ${jobStatusBadge(job)}
                      <span class="muted small">${escapeHtml(job.label || "")}</span>
                    </div>
                    <pre class="online-tool-output" aria-label="Install output for ${escapeHtml(tool.name || tool.id)}">${escapeHtml(job.output ? job.output.slice(-4000) : job.status === "running" ? "Starting…" : "No output.")}</pre>
                  </div>`
                : "";
              return `
                <article class="card online-tool-card">
                  <header class="online-card-head">
                    <div class="online-title-row">
                      <h3>${escapeHtml(tool.name || tool.id)}</h3>
                      ${tool.installed ? `<span class="badge badge-ok">Installed</span>` : `<span class="badge badge-muted">Not found</span>`}
                    </div>
                  </header>
                  <p class="muted small">${escapeHtml(tool.summary || "")}</p>
                  ${tool.installed && tool.foundAt ? `<p class="online-found muted small">Found: <code class="path-value">${escapeHtml(tool.foundAt)}</code></p>` : ""}
                  ${tool.portHint ? `<p class="muted small">${escapeHtml(tool.portHint)}</p>` : ""}
                  <footer class="online-tool-actions">
                    ${runButton}
                    ${links}
                    <button type="button" class="btn btn-ghost btn-small" data-online-action="open-install">More options</button>
                  </footer>
                  ${jobHtml}
                </article>`;
            })
            .join("")}
        </div>`;
    }
    return `
      <section class="online-section" aria-labelledby="online-tools-title">
        <div class="online-section-head">
          <div>
            <h3 id="online-tools-title">Claude Code, Codex CLI and FreeLLMAPI</h3>
            <p class="muted small">Install or update these tools here with fixed commands, or open the Install tab for every method and copyable commands.</p>
          </div>
        </div>
        ${body}
      </section>`;
  }

  // -------------------------------------------------------------------------
  // Full render
  // -------------------------------------------------------------------------

  function render() {
    if (state.loading && !state.snapshot) {
      root.innerHTML = `${headerHtml()}<p class="loading">Loading online models and local APIs…</p>`;
      return;
    }
    if (state.error && !state.snapshot) {
      root.innerHTML = `
        ${headerHtml()}
        <div class="notice notice-error" role="alert">
          <strong>Could not load online providers.</strong> ${escapeHtml(state.error)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-online-action="retry">Try again</button></div>
        </div>`;
      return;
    }
    if (!state.snapshot) {
      root.innerHTML = `${headerHtml()}<p class="loading">Loading online models and local APIs…</p>`;
      return;
    }

    const providers = state.snapshot.providers;
    const providerCards = providers.length
      ? `<div class="online-provider-grid">${providers.map(providerCardHtml).join("")}</div>`
      : `<div class="empty-state"><h2>No online providers</h2><p>The server did not list any online providers.</p></div>`;
    const refreshError = state.error
      ? `<div class="notice notice-error" role="alert"><strong>Refresh failed.</strong> ${escapeHtml(state.error)}</div>`
      : "";

    root.innerHTML = `
      ${headerHtml()}
      ${refreshError}
      <section class="online-section" aria-labelledby="online-local-title">
        <div class="online-section-head">
          <div>
            <h3 id="online-local-title">Running on this machine</h3>
            <p class="muted small">Local model APIs that answer right now. Pick one in Chat with the buttons below.</p>
          </div>
        </div>
        ${detectedHtml()}
      </section>
      <section class="online-section" aria-labelledby="online-providers-title">
        <div class="online-section-head">
          <div>
            <h3 id="online-providers-title">Online providers (BYOK)</h3>
            <p class="muted small">Save your own API keys, browse models, and use any model in Chat. Saved keys are shown only as a short mask.</p>
          </div>
        </div>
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
      return;
    }
    if (target.matches("[data-online-url-input]")) {
      const providerId = target.getAttribute("data-provider") || "";
      if (target instanceof HTMLInputElement) state.urlDrafts[providerId] = target.value;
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
