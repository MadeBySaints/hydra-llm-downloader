// Models panel: Hugging Face search, file picker, token and download requests.

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, formatNumber } = hydra;

  const state = {
    query: "",
    ggufOnly: true,
    results: null,
    searched: false,
    searchLoading: false,
    searchError: "",
    detailRepo: "",
    detail: null,
    detailLoading: false,
    detailError: "",
    selected: new Set(),
    priority: false,
    submitting: false,
    token: { loaded: false, configured: false, masked: null, error: "" },
  };

  root.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>Models</h2>
        <p>Search Hugging Face for GGUF models, pick the files you want, and send them to the download queue.</p>
      </div>
    </div>
    <section class="card hf-search-card">
      <form id="hf-search-form" class="hf-search-row" novalidate>
        <input type="search" id="hf-query" name="q" placeholder="Search Hugging Face models, e.g. qwen3 gguf" autocomplete="off" spellcheck="false" maxlength="200" aria-label="Search Hugging Face models">
        <label class="switch hf-gguf-toggle"><input type="checkbox" id="hf-gguf" ${state.ggufOnly ? "checked" : ""}><span>GGUF only</span></label>
        <button type="submit" class="btn btn-primary" id="hf-search-btn">Search</button>
      </form>
      <details class="hf-token-details" id="hf-token-details">
        <summary>Hugging Face token <span class="muted small">(only needed for gated models)</span></summary>
        <div id="hf-token-area" class="hf-token-area"></div>
      </details>
    </section>
    <div id="hf-view" class="hf-view"></div>
  `;

  const form = root.querySelector("#hf-search-form");
  const qInput = root.querySelector("#hf-query");
  const ggufInput = root.querySelector("#hf-gguf");
  const searchBtn = root.querySelector("#hf-search-btn");
  const view = root.querySelector("#hf-view");
  const tokenDetails = root.querySelector("#hf-token-details");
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

  // -------------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------------

  function renderInitial() {
    return `
      <div class="empty-state">
        <h2>Find a model</h2>
        <p>Search for a model name above. Turn on <strong>GGUF only</strong> to see ready-to-run files for llama.cpp, LM Studio and Ollama.</p>
        <p class="muted small">Use <a href="#downloads">Downloads</a> to set bandwidth limits and priority. Files are saved into your <a href="#folders">Hugging Face folder</a>.</p>
      </div>`;
  }

  function renderResults() {
    if (state.searchLoading) {
      return `<div class="card hf-loading-card"><p class="loading">Searching huggingface.co for “${escapeHtml(state.query)}”…</p></div>`;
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
          <p>Nothing matched “${escapeHtml(state.query)}”${state.ggufOnly ? " with the GGUF filter" : ""}. Try a shorter search or turn off “GGUF only”.</p>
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
        <p class="muted small">${state.results.length} ${state.results.length === 1 ? "model" : "models"} for “${escapeHtml(state.query)}”</p>
      </div>
      <div class="hf-results-grid">${cards}</div>`;
  }

  function renderDetail() {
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
    const info = state.detail;
    if (!info) return "";
    const files = Array.isArray(info.files) ? info.files : [];
    const gated = gatedLabel(info.gated);
    const mainGguf = files.filter((file) => file.isGguf && !file.isMmproj);
    const selectedCount = state.selected.size;
    const selectedBytes = selectedTotal();
    const canDownload = selectedCount > 0 && !state.submitting;

    const gatedNotice = info.gated && !state.token.configured
      ? `<div class="notice notice-warn"><strong>This model is gated.</strong> Accept its licence on huggingface.co, then save a Hugging Face token under the search box. Without a token the download is refused.</div>`
      : "";

    const folderNotice = info.targetFolderPersistent === false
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
          <span class="muted small">${files.length} ${files.length === 1 ? "file" : "files"}${info.totalGgufBytes > 0 ? ` · GGUF total ${escapeHtml(formatBytes(info.totalGgufBytes))}` : ""}</span>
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
            <h3 class="hf-detail-title">${escapeHtml(info.repo)}</h3>
            <p class="muted small">Revision <code>${escapeHtml(info.revision)}</code>${info.license ? ` · Licence: <span class="badge badge-muted">${escapeHtml(info.license)}</span>` : " · Licence not listed"}</p>
          </div>
          <div class="hf-detail-badges">
            ${gated ? `<span class="badge badge-warn">${escapeHtml(gated)}</span>` : ""}
            ${mainGguf.length > 0 ? `<span class="badge badge-ok">GGUF ready</span>` : `<span class="badge badge-muted">no GGUF</span>`}
          </div>
        </header>
        ${gatedNotice}
        <p class="muted small hf-target-line">Saves to <code class="path-value">${escapeHtml(info.targetFolder || "")}</code> ${folderNotice}</p>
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
    const token = state.token;
    const status = token.configured
      ? `Saved token: <code>${escapeHtml(token.masked || "••••")}</code>`
      : "No token saved.";
    tokenArea.innerHTML = `
      <p class="muted small">Only needed for gated models. Accept the model licence on huggingface.co first. The token is stored in your local Hydra config and is never shown again in full.</p>
      <div class="hf-token-status" id="hf-token-status">${status}</div>
      <form class="hf-token-row" id="hf-token-form" novalidate>
        <input type="password" id="hf-token-input" name="token" placeholder="hf_..." autocomplete="off" spellcheck="false" maxlength="512" aria-label="Hugging Face token">
        <button type="submit" class="btn btn-primary btn-small" id="hf-token-save">Save token</button>
        <button type="button" class="btn btn-ghost btn-small" id="hf-token-remove" data-token-action="remove" ${token.configured ? "" : "disabled"}>Remove</button>
      </form>
      <p class="form-error" id="hf-token-error" role="alert">${escapeHtml(token.error || "")}</p>`;
  }

  async function loadToken() {
    try {
      const data = await api("/api/providers/huggingface/token");
      state.token = { loaded: true, configured: Boolean(data.configured), masked: data.masked || null, error: "" };
    } catch (error) {
      state.token = { loaded: true, configured: false, masked: null, error: error.message || "Could not read the token state." };
    }
    renderToken();
    if (state.detailRepo) renderView();
  }

  async function saveToken() {
    const input = tokenArea.querySelector("#hf-token-input");
    const value = input ? input.value.trim() : "";
    if (!value) {
      state.token.error = "Paste a token first.";
      renderToken();
      return;
    }
    const save = tokenArea.querySelector("#hf-token-save");
    if (save) save.disabled = true;
    try {
      const data = await api("/api/providers/huggingface/token", { method: "PUT", body: { token: value } });
      state.token = { loaded: true, configured: Boolean(data.configured), masked: data.masked || null, error: "" };
      renderToken();
      if (state.detailRepo) renderView();
      toast("Hugging Face token saved.", "success");
    } catch (error) {
      state.token.error = error.message || "Could not save the token.";
      renderToken();
    }
  }

  async function removeToken() {
    const remove = tokenArea.querySelector("#hf-token-remove");
    if (remove) remove.disabled = true;
    try {
      const data = await api("/api/providers/huggingface/token", { method: "DELETE" });
      state.token = { loaded: true, configured: Boolean(data.configured), masked: data.masked || null, error: "" };
      renderToken();
      if (state.detailRepo) renderView();
      toast("Hugging Face token removed.", "success");
    } catch (error) {
      state.token.error = error.message || "Could not remove the token.";
      renderToken();
    }
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  async function runSearch() {
    const query = qInput.value.trim();
    state.query = query;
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
      const data = await api(`/api/huggingface/search?${params.toString()}`);
      state.results = Array.isArray(data.models) ? data.models : [];
      state.searched = true;
    } catch (error) {
      state.searchError = error.message || "Search failed.";
      state.results = null;
    } finally {
      state.searchLoading = false;
      renderView();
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
    state.detailRepo = repo;
    state.detail = null;
    state.detailError = "";
    state.detailLoading = true;
    state.selected = new Set();
    state.priority = false;
    renderView();
    try {
      const params = new URLSearchParams({ repo });
      const info = await api(`/api/huggingface/model?${params.toString()}`);
      state.detail = info;
      preselect(info);
    } catch (error) {
      state.detailError = error.message || "Could not load model files.";
    } finally {
      state.detailLoading = false;
      renderView();
    }
  }

  async function submitDownload() {
    if (state.submitting || !state.detail || state.selected.size === 0) return;
    state.submitting = true;
    renderView();
    try {
      const result = await api("/api/huggingface/downloads", {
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
      renderView();
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    runSearch();
  });

  ggufInput.addEventListener("change", () => {
    state.ggufOnly = ggufInput.checked;
  });

  tokenDetails.addEventListener("toggle", () => {
    if (tokenDetails.open && !state.token.loaded) loadToken();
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

  renderView();
  renderToken();
  loadToken();
}
