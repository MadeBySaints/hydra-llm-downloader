// Models panel: Hugging Face / ModelScope search, file picker, tokens and download requests.

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, formatNumber } = hydra;

  const PROVIDERS = {
    huggingface: {
      label: "Hugging Face",
      site: "huggingface.co",
      placeholder: "Search Hugging Face models, or leave empty to browse",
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
      placeholder: "Search ModelScope models, or leave empty to browse",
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
  function emptyToken() {
    return { loaded: false, configured: false, masked: null, error: "" };
  }

  const state = {
    provider: "huggingface",
    query: "",
    ggufOnly: true,
    sort: "downloads",
    results: null,
    searched: false,
    searchLoading: false,
    loadingMore: false,
    searchError: "",
    loadMoreError: "",
    searchSeq: 0,
    nextCursor: null,
    nextPage: 1,
    hasMore: false,
    total: null,
    lookups: null,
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
        <p>Browse or search Hugging Face and ModelScope for GGUF models, pick the files you want, and send them to the download queue. Lookups are rate limited and cached so provider services are not spammed.</p>
      </div>
      <div class="hf-provider-switch" id="hf-provider-switch" role="tablist" aria-label="Model provider">
        <button type="button" class="hf-provider-btn is-active" role="tab" aria-selected="true" data-provider="huggingface">Hugging Face</button>
        <button type="button" class="hf-provider-btn" role="tab" aria-selected="false" data-provider="modelscope">ModelScope</button>
      </div>
    </div>
    <section class="card hf-search-card">
      <form id="hf-search-form" class="hf-search-row" novalidate>
        <input type="search" id="hf-query" name="q" placeholder="Search Hugging Face models, or leave empty to browse" autocomplete="off" spellcheck="false" maxlength="200" aria-label="Search models">
        <select id="hf-sort" class="hf-sort-select" aria-label="Sort models">
          <option value="downloads">Most downloads</option>
          <option value="trending">Trending</option>
          <option value="likes">Most likes</option>
          <option value="recent">Recently updated</option>
        </select>
        <label class="switch hf-gguf-toggle"><input type="checkbox" id="hf-gguf" ${state.ggufOnly ? "checked" : ""}><span>GGUF only</span></label>
        <button type="submit" class="btn btn-primary" id="hf-search-btn">Browse</button>
      </form>
      <p class="muted small hf-lookup-note" id="hf-lookup-note"></p>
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
  const sortSelect = root.querySelector("#hf-sort");
  const lookupNote = root.querySelector("#hf-lookup-note");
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
    const isModelScope = state.provider === "modelscope";
    sortSelect.disabled = isModelScope;
    sortSelect.value = isModelScope ? "downloads" : state.sort;
    sortSelect.title = isModelScope ? "ModelScope lists models in its own default order." : "";
    renderLookupNote();
  }

  function renderLookupNote() {
    const info = providerInfo();
    const entry = state.lookups && state.lookups[state.provider];
    if (!entry) {
      lookupNote.textContent = `Model lookups to ${info.site} are rate limited and cached to avoid spamming the service.`;
      return;
    }
    lookupNote.textContent = `Lookups to ${info.site}: up to ${entry.limitPerMinute} per minute (${entry.available} ready now) · cached lists ${entry.searchCacheMinutes} min, file lists ${entry.modelCacheMinutes} min · cached lookups skip the limit.`;
  }

  async function refreshLookups() {
    try {
      const data = await api("/api/lookups");
      state.lookups = data && data.providers ? data.providers : null;
    } catch {
      // The rate limit note is optional; searches still work without it.
    }
    renderLookupNote();
  }

  // -------------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------------

  function renderResults() {
    const info = providerInfo();
    const query = state.query;
    if (state.searchLoading && !state.loadingMore) {
      const line = query ? `Searching ${escapeHtml(info.site)} for “${escapeHtml(query)}”…` : `Loading models from ${escapeHtml(info.site)}…`;
      return `<div class="card hf-loading-card"><p class="loading">${line}</p></div>`;
    }
    if (state.searchError && (!state.results || state.results.length === 0)) {
      return `
        <div class="notice notice-error" role="alert">
          <strong>${query ? "Search" : "Browse"} failed.</strong> ${escapeHtml(state.searchError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-action="retry-search">Try again</button></div>
        </div>`;
    }
    if (!state.results || state.results.length === 0) {
      if (state.hasMore) {
        return `
          <div class="notice notice-info">
            <strong>No matching models on this page.</strong> ${info.label} filters results after the lookup. Press Load more to check the next page.
          </div>
          <div class="hf-more"><button type="button" class="btn" data-action="load-more" ${state.loadingMore ? "disabled" : ""}>${state.loadingMore ? "Loading more…" : "Load more"}</button></div>`;
      }
      const emptyLine = query
        ? `Nothing matched “${escapeHtml(query)}” on ${escapeHtml(info.label)}${state.ggufOnly ? " with the GGUF filter" : ""}. Try a shorter search or turn off “GGUF only”.`
        : `No models came back from ${escapeHtml(info.label)}${state.ggufOnly ? " with the GGUF filter" : ""}. Press Browse again or turn off “GGUF only”.`;
      return `
        <div class="empty-state">
          <h2>No models found</h2>
          <p>${emptyLine}</p>
        </div>`;
    }
    const list = state.results;
    const cards = list.map((model) => {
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
          <div class="hf-result-tags">${model.pipelineTag ? `<span class="badge badge-info">${escapeHtml(model.pipelineTag)}</span> ` : ""}${tags}</div>
          <footer class="card-actions">
            <button type="button" class="btn btn-primary btn-small" data-action="view-files" data-repo="${escapeHtml(model.id)}">View files</button>
          </footer>
        </article>`;
    }).join("");
    const scope = query
      ? `${list.length} ${list.length === 1 ? "model" : "models"} for “${escapeHtml(query)}” on ${escapeHtml(info.label)}`
      : `Popular models on ${escapeHtml(info.label)}${state.total !== null ? ` (${list.length} shown of ${formatNumber(state.total)})` : ""}`;
    const filterNote = state.provider === "modelscope" && state.ggufOnly
      ? `<p class="muted small">ModelScope's GGUF filter runs after the list load, so a page can show fewer models.</p>`
      : "";
    const moreError = state.loadMoreError
      ? `<div class="notice notice-error" role="alert"><strong>Could not load more.</strong> ${escapeHtml(state.loadMoreError)}</div>`
      : "";
    const moreBlock = state.hasMore
      ? `<div class="hf-more"><button type="button" class="btn" data-action="load-more" ${state.loadingMore ? "disabled" : ""}>${state.loadingMore ? "Loading more…" : "Load more"}</button></div>`
      : `<p class="muted small hf-end-note">End of results.</p>`;
    return `
      <div class="hf-results-head">
        <p class="muted small hf-result-count">${scope}</p>
      </div>
      ${filterNote}
      ${moreError}
      <div class="hf-results-grid">${cards}</div>
      ${moreBlock}`;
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
    searchBtn.textContent = state.searchLoading ? "Loading…" : qInput.value.trim() ? "Search" : "Browse";
    if (state.detailRepo) {
      view.innerHTML = renderDetail();
      return;
    }
    view.innerHTML = renderResults();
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
    state.loadingMore = false;
    state.searchError = "";
    state.loadMoreError = "";
    state.nextCursor = null;
    state.nextPage = 1;
    state.hasMore = false;
    state.total = null;
    state.detailRepo = "";
    state.detail = null;
    state.detailLoading = false;
    state.detailError = "";
    state.selected = new Set();
    state.priority = false;
    state.submitting = false;
    updateChrome();
    renderToken();
    loadToken();
    loadModels();
  }

  /** Load one page of models. An empty query browses popular models; append loads the next page. */
  async function loadModels({ append = false } = {}) {
    const provider = state.provider;
    const info = PROVIDERS[provider];
    if (!append) {
      const query = qInput.value.trim();
      state.query = query;
      state.detailSeq++;
      state.detailRepo = "";
      state.detail = null;
      state.detailError = "";
      state.selected = new Set();
    } else {
      if (state.loadingMore || state.searchLoading) return;
      if (provider === "huggingface" && !state.nextCursor) return;
      if (provider === "modelscope" && !state.hasMore) return;
    }
    const seq = ++state.searchSeq;
    const query = state.query;
    if (append) {
      state.loadingMore = true;
    } else {
      state.searchLoading = true;
      state.loadingMore = false;
      state.results = null;
      state.searched = false;
      state.nextCursor = null;
      state.nextPage = 1;
      state.hasMore = false;
      state.total = null;
    }
    state.searchError = "";
    state.loadMoreError = "";
    renderView();
    try {
      let data;
      if (provider === "huggingface") {
        const params = new URLSearchParams({ q: query, gguf: state.ggufOnly ? "1" : "0", limit: "20", sort: state.sort });
        if (append && state.nextCursor) params.set("cursor", state.nextCursor);
        data = await api(`${info.searchPath}?${params.toString()}`);
      } else {
        // ModelScope filters GGUF after the lookup, so ask for a larger raw page.
        const params = new URLSearchParams({ q: query, gguf: state.ggufOnly ? "1" : "0", limit: "50" });
        if (append) params.set("page", String(state.nextPage));
        data = await api(`${info.searchPath}?${params.toString()}`);
      }
      if (seq !== state.searchSeq || provider !== state.provider) return;
      const models = Array.isArray(data.models) ? data.models : [];
      if (append) {
        const existing = state.results || [];
        const seen = new Set(existing.map((model) => model.id));
        state.results = existing.concat(models.filter((model) => !seen.has(model.id)));
      } else {
        state.results = models;
      }
      state.searched = true;
      if (provider === "huggingface") {
        state.nextCursor = typeof data.nextCursor === "string" && data.nextCursor ? data.nextCursor : null;
        state.hasMore = Boolean(state.nextCursor);
        state.total = null;
      } else {
        const page = Number(data.page) || (append ? state.nextPage : 1);
        state.nextPage = page + 1;
        state.hasMore = Boolean(data.hasMore);
        state.total = typeof data.total === "number" ? data.total : null;
      }
    } catch (error) {
      if (seq !== state.searchSeq || provider !== state.provider) return;
      const message = error.message || "Lookup failed.";
      if (append) state.loadMoreError = message;
      else {
        state.searchError = message;
        state.results = null;
        state.hasMore = false;
      }
    } finally {
      if (seq === state.searchSeq && provider === state.provider) {
        state.searchLoading = false;
        state.loadingMore = false;
        renderView();
        refreshLookups();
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
        refreshLookups();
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
    loadModels();
  });

  qInput.addEventListener("input", () => {
    searchBtn.textContent = qInput.value.trim() ? "Search" : "Browse";
  });

  ggufInput.addEventListener("change", () => {
    state.ggufOnly = ggufInput.checked;
  });

  sortSelect.addEventListener("change", () => {
    if (state.provider !== "huggingface") return;
    state.sort = sortSelect.value || "downloads";
    if (!state.detailRepo) loadModels();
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
    } else if (action === "retry-search") loadModels();
    else if (action === "load-more") loadModels({ append: true });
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
  refreshLookups();
  loadModels();
}
