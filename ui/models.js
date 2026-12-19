// Models panel: Hugging Face / ModelScope search, file picker, tokens and download requests.

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, formatNumber } = hydra;

  const PROVIDERS = {
    huggingface: {
      label: "Hugging Face",
      site: "huggingface.co",
      placeholder: "Search Hugging Face models, e.g. qwen3 gguf",
      tokenPlaceholder: "hf_...",
      tokenHint: "(only needed for gated models)",
      tokenSummary: "Only needed for gated models. Accept the model licence on huggingface.co first. The token is stored in your local Hydra config and is never shown again in full.",
      gatedNotice: (configured) =>
        configured
          ? ""
          : `<div class="notice notice-warn"><strong>This model is gated.</strong> Accept its licence on huggingface.co, then save a Hugging Face token under the search box. Without a token the download is refused.</div>`,
      searchPath: "/api/huggingface/search",
      modelPath: "/api/huggingface/model",
      downloadsPath: "/api/huggingface/downloads",
      tokenPath: "/api/providers/huggingface/token",
    },
    modelscope: {
      label: "ModelScope",
      site: "modelscope.cn",
      placeholder: "Search ModelScope models, e.g. Qwen gguf",
      tokenPlaceholder: "ModelScope access token",
      tokenHint: "(only needed for private models)",
      tokenSummary: "Only needed for private or restricted models. Create an access token in your ModelScope account settings first. The token is stored in your local Hydra config and is never shown again in full.",
      gatedNotice: (configured) =>
        configured
          ? ""
          : `<div class="notice notice-warn"><strong>This model needs access.</strong> Make sure your ModelScope account can access it, then save a ModelScope token under the search box. Without a token the download may be refused.</div>`,
      searchPath: "/api/modelscope/search",
      modelPath: "/api/modelscope/model",
      downloadsPath: "/api/modelscope/downloads",
      tokenPath: "/api/providers/modelscope/token",
    },
  };
  const PROVIDER_IDS = ["huggingface", "modelscope"];

  function emptyToken() {
    return { loaded: false, configured: false, masked: null, error: "" };
  }

  const state = {
    provider: "huggingface",
    query: "",
    ggufOnly: true,
    results: null,
    searched: false,
    searchLoading: false,
    searchError: "",
    searchSeq: 0,
    detailRepo: "",
    detail: null,
    detailLoading: false,
    detailError: "",
    detailSeq: 0,
    selected: new Set(),
    priority: false,
    submitting: false,
    tokens: { huggingface: emptyToken(), modelscope: emptyToken() },
  };

  function providerInfo() {
    return PROVIDERS[state.provider];
  }

  function token() {
    return state.tokens[state.provider];
  }

  root.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>Models</h2>
        <p>Search Hugging Face or ModelScope for GGUF models, pick the files you want, and send them to the download queue.</p>
      </div>
      <div class="hf-provider-switch" id="hf-provider-switch" role="tablist" aria-label="Model provider">
        <button type="button" class="hf-provider-btn is-active" role="tab" aria-selected="true" data-provider="huggingface">Hugging Face</button>
        <button type="button" class="hf-provider-btn" role="tab" aria-selected="false" data-provider="modelscope">ModelScope</button>
      </div>
    </div>
    <section class="card hf-search-card">
      <form id="hf-search-form" class="hf-search-row" novalidate>
        <input type="search" id="hf-query" name="q" placeholder="Search Hugging Face models, e.g. qwen3 gguf" autocomplete="off" spellcheck="false" maxlength="200" aria-label="Search models">
        <label class="switch hf-gguf-toggle"><input type="checkbox" id="hf-gguf" ${state.ggufOnly ? "checked" : ""}><span>GGUF only</span></label>
        <button type="submit" class="btn btn-primary" id="hf-search-btn">Search</button>
      </form>
      <details class="hf-token-details" id="hf-token-details">
        <summary><span id="hf-token-label">Hugging Face token</span> <span class="muted small" id="hf-token-hint">(only needed for gated models)</span></summary>
        <div id="hf-token-area" class="hf-token-area"></div>
      </details>
    </section>
    <div id="hf-view" class="hf-view"></div>
  `;

  const providerSwitch = root.querySelector("#hf-provider-switch");
  const form = root.querySelector("#hf-search-form");
  const qInput = root.querySelector("#hf-query");
  const ggufInput = root.querySelector("#hf-gguf");
  const searchBtn = root.querySelector("#hf-search-btn");
  const view = root.querySelector("#hf-view");
  const tokenDetails = root.querySelector("#hf-token-details");
  const tokenLabel = root.querySelector("#hf-token-label");
  const tokenHint = root.querySelector("#hf-token-hint");
  const tokenArea = root.querySelector("#hf-token-area");

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  function baseName(path) {
    const parts = String(path).split("/");
    return parts[parts.length - 1] || String(path);
  }

  function gatedLabel(gated) {
    if (gated === true) return "gated";
    if (typeof gated === "string") return `gated (${gated})`;
    return "";
  }

  function fileTypeBadges(file) {
    const badges = [];
    if (file.isGguf && !file.isMmproj) {
      badges.push(`<span class="badge badge-ok">GGUF</span>`);
      if (file.quant) badges.push(`<span class="badge badge-info">${escapeHtml(file.quant)}</span>`);
    } else if (file.isMmproj) {
      badges.push(`<span class="badge badge-manual">vision projector</span>`);
    } else {
      const name = baseName(file.path);
      const dot = name.lastIndexOf(".");
      const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "file";
      badges.push(`<span class="badge badge-muted">${escapeHtml(ext)}</span>`);
    }
    if (file.sha256) badges.push(`<span class="badge badge-muted" title="SHA-256: ${escapeHtml(file.sha256)}">SHA-256</span>`);
    return badges.join(" ");
  }

  function selectedTotal() {
    const files = state.detail && Array.isArray(state.detail.files) ? state.detail.files : [];
    let total = 0;
    for (const file of files) {
      if (state.selected.has(file.path)) total += Number(file.size) || 0;
    }
    return total;
  }

  function updateChrome() {
    const info = providerInfo();
    for (const button of providerSwitch.querySelectorAll("[data-provider]")) {
      const active = button.dataset.provider === state.provider;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    }
    qInput.placeholder = info.placeholder;
    qInput.setAttribute("aria-label", `Search ${info.label} models`);
    tokenLabel.textContent = `${info.label} token`;
    tokenHint.textContent = info.tokenHint;
  }

  // -------------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------------

  function renderInitial() {
    const info = providerInfo();
    return `
      <div class="empty-state">
        <h2>Find a model</h2>
        <p>Search for a model name above. Turn on <strong>GGUF only</strong> to see ready-to-run files for llama.cpp, LM Studio and Ollama.</p>
        <p class="muted small">Use <a href="#downloads">Downloads</a> to set bandwidth limits and priority. Files are saved into your <a href="#folders">${escapeHtml(info.label)} folder</a>.</p>
      </div>`;
  }

  function renderResults() {
    const info = providerInfo();
    if (state.searchLoading) {
      return `<div class="card hf-loading-card"><p class="loading">Searching ${escapeHtml(info.site)} for “${escapeHtml(state.query)}”…</p></div>`;
    }
    if (state.searchError) {
      return `
        <div class="notice notice-error" role="alert">
          <strong>Search failed.</strong> ${escapeHtml(state.searchError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-action="retry-search">Try again</button></div>
        </div>`;
    }
    if (!state.results || state.results.length === 0) {
      return `
        <div class="empty-state">
          <h2>No models found</h2>
          <p>Nothing matched “${escapeHtml(state.query)}” on ${escapeHtml(info.label)}${state.ggufOnly ? " with the GGUF filter" : ""}. Try a shorter search or turn off “GGUF only”.</p>
        </div>`;
    }
    const cards = state.results.map((model) => {
      const gated = gatedLabel(model.gated);
      const tags = (model.tags || []).slice(0, 4).map((tag) => `<span class="badge badge-muted">${escapeHtml(tag)}</span>`).join(" ");
      return `
        <article class="card hf-result-card">
          <header class="hf-result-head">
            <h3 class="hf-result-name">${escapeHtml(model.id)}</h3>
            ${gated ? `<span class="badge badge-warn">${escapeHtml(gated)}</span>` : ""}
          </header>
          <p class="muted small hf-result-meta">
            ${formatNumber(model.downloads)} downloads · ${formatNumber(model.likes)} likes${model.lastModified ? ` · updated ${escapeHtml(String(model.lastModified).slice(0, 10))}` : ""}
          </p>
          <div class="hf-result-tags">${tags}</div>
          <footer class="card-actions">
            <button type="button" class="btn btn-primary btn-small" data-action="view-files" data-repo="${escapeHtml(model.id)}">View files</button>
          </footer>
        </article>`;
    }).join("");
    return `
      <div class="hf-results-head">
        <p class="muted small">${state.results.length} ${state.results.length === 1 ? "model" : "models"} for “${escapeHtml(state.query)}” on ${escapeHtml(info.label)}</p>
      </div>
      <div class="hf-results-grid">${cards}</div>`;
  }

  function renderDetail() {
    const info = providerInfo();
    if (state.detailLoading) {
      return `
        <div class="hf-detail-bar"><button type="button" class="btn btn-ghost btn-small" data-action="back">← Back to results</button></div>
        <div class="card hf-loading-card"><p class="loading">Loading files for ${escapeHtml(state.detailRepo)}…</p></div>`;
    }
    if (state.detailError) {
      return `
        <div class="hf-detail-bar"><button type="button" class="btn btn-ghost btn-small" data-action="back">← Back to results</button></div>
        <div class="notice notice-error" role="alert">
          <strong>Could not load ${escapeHtml(state.detailRepo)}.</strong> ${escapeHtml(state.detailError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-action="retry-detail">Try again</button></div>
        </div>`;
    }
    const detail = state.detail;
    if (!detail) return "";
    const files = Array.isArray(detail.files) ? detail.files : [];
    const gated = gatedLabel(detail.gated);
    const mainGguf = files.filter((file) => file.isGguf && !file.isMmproj);
    const selectedCount = state.selected.size;
    const selectedBytes = selectedTotal();
    const canDownload = selectedCount > 0 && !state.submitting;

    const gatedNotice = detail.gated ? info.gatedNotice(token().configured) : "";

    const folderNotice = detail.targetFolderPersistent === false
      ? `<span class="badge badge-warn">temporary</span> <span class="muted small">This folder is outside a host mount. Files saved there are lost when the container is rebuilt.</span>`
      : "";

    const rows = files.map((file) => {
      const checked = state.selected.has(file.path);
      return `
        <tr class="${checked ? "is-selected" : ""}">
          <td class="hf-check-cell"><input type="checkbox" data-file="${escapeHtml(file.path)}" ${checked ? "checked" : ""} aria-label="Select ${escapeHtml(file.path)}"></td>
          <td>
            <div class="hf-file-name">${escapeHtml(baseName(file.path))}</div>
            ${file.path.includes("/") ? `<div class="hf-file-sub muted small"><code>${escapeHtml(file.path)}</code></div>` : ""}
          </td>
          <td class="hf-type-cell">${fileTypeBadges(file)}</td>
          <td class="hf-size-cell">${file.size > 0 ? escapeHtml(formatBytes(file.size)) : `<span class="muted">unknown</span>`}</td>
        </tr>`;
    }).join("");

    const filesBlock = files.length === 0
      ? `<div class="notice notice-warn">This repository lists no downloadable files. It may use a format Hydra does not handle yet.</div>`
      : `
        <div class="hf-files-toolbar">
          <div class="hf-select-actions">
            <button type="button" class="btn btn-ghost btn-small" data-action="select-all">Select all</button>
            ${mainGguf.length > 0 ? `<button type="button" class="btn btn-ghost btn-small" data-action="select-gguf">Select GGUF files</button>` : ""}
            <button type="button" class="btn btn-ghost btn-small" data-action="select-none">Clear</button>
          </div>
          <span class="muted small">${files.length} ${files.length === 1 ? "file" : "files"}${detail.totalGgufBytes > 0 ? ` · GGUF total ${escapeHtml(formatBytes(detail.totalGgufBytes))}` : ""}</span>
        </div>
        <div class="hf-files-wrap">
          <table class="hf-files">
            <thead><tr><th></th><th>File</th><th>Type</th><th class="hf-size-cell">Size</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <div class="hf-download-bar">
          <div class="hf-selection muted small">
            <strong>${selectedCount}</strong> selected · <strong>${escapeHtml(formatBytes(selectedBytes))}</strong>
          </div>
          <label class="switch hf-priority-toggle">
            <input type="checkbox" id="hf-priority" ${state.priority ? "checked" : ""}>
            <span>Priority download</span>
          </label>
          <button type="button" class="btn btn-primary" data-action="download" ${canDownload ? "" : "disabled"}>
            ${state.submitting ? "Queueing…" : `Download selected${selectedCount > 0 ? ` (${selectedCount})` : ""}`}
          </button>
        </div>
        <p class="muted small">Priority jobs start first and use the priority rate (2× the per-download rate by default). Change limits in <a href="#downloads">Downloads</a>.</p>`;

    return `
      <div class="hf-detail-bar">
        <button type="button" class="btn btn-ghost btn-small" data-action="back">← Back to results</button>
        <button type="button" class="btn btn-ghost btn-small" data-action="retry-detail">Refresh files</button>
      </div>
      <section class="card hf-detail-card">
        <header class="hf-detail-head">
          <div>
            <h3 class="hf-detail-title">${escapeHtml(detail.repo)}</h3>
            <p class="muted small">Revision <code>${escapeHtml(detail.revision)}</code>${detail.license ? ` · Licence: <span class="badge badge-muted">${escapeHtml(detail.license)}</span>` : " · Licence not listed"}</p>
          </div>
          <div class="hf-detail-badges">
            ${gated ? `<span class="badge badge-warn">${escapeHtml(gated)}</span>` : ""}
            ${mainGguf.length > 0 ? `<span class="badge badge-ok">GGUF ready</span>` : `<span class="badge badge-muted">no GGUF</span>`}
          </div>
        </header>
        ${gatedNotice}
        <p class="muted small hf-target-line">Saves to <code class="path-value">${escapeHtml(detail.targetFolder || "")}</code> ${folderNotice}</p>
        ${filesBlock}
      </section>`;
  }

  function renderView() {
    searchBtn.disabled = state.searchLoading;
    searchBtn.textContent = state.searchLoading ? "Searching…" : "Search";
    if (state.detailRepo) {
      view.innerHTML = renderDetail();
      return;
    }
    if (state.searchLoading || state.searchError || state.results || state.searched) {
      view.innerHTML = renderResults();
      return;
    }
    view.innerHTML = renderInitial();
  }

  // -------------------------------------------------------------------------
  // Tokens
  // -------------------------------------------------------------------------

  function renderToken() {
    const info = providerInfo();
    const current = token();
    const status = current.configured
      ? `Saved token: <code>${escapeHtml(current.masked || "••••")}</code>`
      : "No token saved.";
    tokenArea.innerHTML = `
      <p class="muted small">${escapeHtml(info.tokenSummary)}</p>
      <div class="hf-token-status" id="hf-token-status">${status}</div>
      <form class="hf-token-row" id="hf-token-form" novalidate>
        <input type="password" id="hf-token-input" name="token" placeholder="${escapeHtml(info.tokenPlaceholder)}" autocomplete="off" spellcheck="false" maxlength="512" aria-label="${escapeHtml(info.label)} token">
        <button type="submit" class="btn btn-primary btn-small" id="hf-token-save">Save token</button>
        <button type="button" class="btn btn-ghost btn-small" id="hf-token-remove" data-token-action="remove" ${current.configured ? "" : "disabled"}>Remove</button>
      </form>
      <p class="form-error" id="hf-token-error" role="alert">${escapeHtml(current.error || "")}</p>`;
  }

  async function loadToken() {
    const provider = state.provider;
    const info = PROVIDERS[provider];
    let next;
    try {
      const data = await api(info.tokenPath);
      next = { loaded: true, configured: Boolean(data.configured), masked: data.masked || null, error: "" };
    } catch (error) {
      next = { loaded: true, configured: false, masked: null, error: error.message || "Could not read the token state." };
    }
    state.tokens[provider] = next;
    if (state.provider !== provider) return;
    renderToken();
    if (state.detailRepo) renderView();
  }

  async function saveToken() {
    const provider = state.provider;
    const info = PROVIDERS[provider];
    const input = tokenArea.querySelector("#hf-token-input");
    const value = input ? input.value.trim() : "";
    if (!value) {
      state.tokens[provider].error = "Paste a token first.";
      renderToken();
      return;
    }
    const save = tokenArea.querySelector("#hf-token-save");
    if (save) save.disabled = true;
    try {
      const data = await api(info.tokenPath, { method: "PUT", body: { token: value } });
      state.tokens[provider] = { loaded: true, configured: Boolean(data.configured), masked: data.masked || null, error: "" };
      toast(`${info.label} token saved.`, "success");
    } catch (error) {
      state.tokens[provider].error = error.message || "Could not save the token.";
    }
    if (state.provider === provider) {
      renderToken();
      if (state.detailRepo) renderView();
    }
  }

  async function removeToken() {
    const provider = state.provider;
    const info = PROVIDERS[provider];
    const remove = tokenArea.querySelector("#hf-token-remove");
    if (remove) remove.disabled = true;
    try {
      const data = await api(info.tokenPath, { method: "DELETE" });
      state.tokens[provider] = { loaded: true, configured: Boolean(data.configured), masked: data.masked || null, error: "" };
      toast(`${info.label} token removed.`, "success");
    } catch (error) {
      state.tokens[provider].error = error.message || "Could not remove the token.";
    }
    if (state.provider === provider) {
      renderToken();
      if (state.detailRepo) renderView();
    }
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  function switchProvider(provider) {
    if (!PROVIDERS[provider] || provider === state.provider) return;
    state.provider = provider;
    state.searchSeq++;
    state.detailSeq++;
    state.results = null;
    state.searched = false;
    state.searchLoading = false;
    state.searchError = "";
    state.detailRepo = "";
    state.detail = null;
    state.detailLoading = false;
    state.detailError = "";
    state.selected = new Set();
    state.priority = false;
    state.submitting = false;
    updateChrome();
    renderView();
    renderToken();
    loadToken();
  }

  async function runSearch() {
    const provider = state.provider;
    const info = PROVIDERS[provider];
    const seq = ++state.searchSeq;
    const query = qInput.value.trim();
    state.query = query;
    state.detailSeq++;
    state.detailRepo = "";
    state.detail = null;
    state.detailError = "";
    state.selected = new Set();
    if (!query) {
      state.searchError = 'Enter a search term, for example "qwen gguf".';
      state.results = null;
      state.searched = false;
      renderView();
      return;
    }
    state.searchLoading = true;
    state.searchError = "";
    renderView();
    try {
      const params = new URLSearchParams({ q: query, gguf: state.ggufOnly ? "1" : "0", limit: "20" });
      const data = await api(`${info.searchPath}?${params.toString()}`);
      if (seq !== state.searchSeq || provider !== state.provider) return;
      state.results = Array.isArray(data.models) ? data.models : [];
      state.searched = true;
    } catch (error) {
      if (seq !== state.searchSeq || provider !== state.provider) return;
      state.searchError = error.message || "Search failed.";
      state.results = null;
    } finally {
      if (seq === state.searchSeq && provider === state.provider) {
        state.searchLoading = false;
        renderView();
      }
    }
  }

  function preselect(info) {
    const files = Array.isArray(info.files) ? info.files : [];
    const mainGguf = files.filter((file) => file.isGguf && !file.isMmproj);
    const pick = new Set();
    if (mainGguf.length === 1) {
      pick.add(mainGguf[0].path);
    } else if (mainGguf.length > 1) {
      const q4 = mainGguf.find((file) => file.quant === "Q4_K_M");
      if (q4) pick.add(q4.path);
    }
    state.selected = pick;
  }

  async function openDetail(repo) {
    const provider = state.provider;
    const info = PROVIDERS[provider];
    const seq = ++state.detailSeq;
    state.detailRepo = repo;
    state.detail = null;
    state.detailError = "";
    state.detailLoading = true;
    state.selected = new Set();
    state.priority = false;
    renderView();
    try {
      const params = new URLSearchParams({ repo });
      const detail = await api(`${info.modelPath}?${params.toString()}`);
      if (seq !== state.detailSeq || provider !== state.provider) return;
      state.detail = detail;
      preselect(detail);
    } catch (error) {
      if (seq !== state.detailSeq || provider !== state.provider) return;
      state.detailError = error.message || "Could not load model files.";
    } finally {
      if (seq === state.detailSeq && provider === state.provider) {
        state.detailLoading = false;
        renderView();
      }
    }
  }

  async function submitDownload() {
    if (state.submitting || !state.detail || state.selected.size === 0) return;
    const provider = state.provider;
    const info = PROVIDERS[provider];
    state.submitting = true;
    renderView();
    try {
      const result = await api(info.downloadsPath, {
        method: "POST",
        body: {
          repo: state.detail.repo,
          revision: state.detail.revision,
          files: Array.from(state.selected),
          priority: state.priority,
        },
      });
      const count = Array.isArray(result.jobs) ? result.jobs.length : 0;
      toast(`Added ${count} ${count === 1 ? "download" : "downloads"} to the queue.`, "success");
      for (const warning of result.warnings || []) toast(warning, "info");
      state.selected = new Set();
      location.hash = "#downloads";
    } catch (error) {
      toast(error.message || "Could not start the download.", "error");
    } finally {
      state.submitting = false;
      if (state.provider === provider) renderView();
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  providerSwitch.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-provider]") : null;
    if (button) switchProvider(button.dataset.provider || "");
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    runSearch();
  });

  ggufInput.addEventListener("change", () => {
    state.ggufOnly = ggufInput.checked;
  });

  tokenDetails.addEventListener("toggle", () => {
    if (tokenDetails.open && !token().loaded) loadToken();
  });

  tokenArea.addEventListener("submit", (event) => {
    if (event.target && event.target.id === "hf-token-form") {
      event.preventDefault();
      saveToken();
    }
  });

  tokenArea.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-token-action]") : null;
    if (button && button.dataset.tokenAction === "remove") removeToken();
  });

  view.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-action]") : null;
    if (!button) return;
    const action = button.dataset.action;
    if (action === "view-files") openDetail(button.dataset.repo || "");
    else if (action === "back") {
      state.searchSeq++;
      state.detailSeq++;
      state.detailRepo = "";
      state.detail = null;
      state.detailError = "";
      state.selected = new Set();
      renderView();
    } else if (action === "retry-search") runSearch();
    else if (action === "retry-detail") openDetail(state.detailRepo);
    else if (action === "select-all") {
      state.selected = new Set((state.detail?.files || []).map((file) => file.path));
      renderView();
    } else if (action === "select-gguf") {
      state.selected = new Set((state.detail?.files || []).filter((file) => file.isGguf && !file.isMmproj).map((file) => file.path));
      renderView();
    } else if (action === "select-none") {
      state.selected = new Set();
      renderView();
    } else if (action === "download") submitDownload();
  });

  view.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.dataset.file) {
      const path = target.dataset.file;
      if (target.checked) state.selected.add(path);
      else state.selected.delete(path);
      renderView();
    } else if (target.id === "hf-priority") {
      state.priority = target.checked;
    }
  });

  // -------------------------------------------------------------------------
  // Start
  // -------------------------------------------------------------------------

  updateChrome();
  renderView();
  renderToken();
  loadToken();
}
