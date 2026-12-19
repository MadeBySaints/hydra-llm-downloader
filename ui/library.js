// Library tab: local models (Ollama + GGUF files) with space stats and delete,
// plus the online Ollama model library browser with Pull.

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, formatGB, formatNumber, registerPanel } = hydra;

  root.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>Library</h2>
        <p>See every model on this computer, how much space it uses, and free space on each model disk. Delete models you no longer need. Browse the online Ollama library to pull new models.</p>
      </div>
      <div class="hf-provider-switch" id="lib-tabs" role="tablist" aria-label="Library view">
        <button type="button" class="hf-provider-btn is-active" role="tab" aria-selected="true" data-lib-tab="local">Local models</button>
        <button type="button" class="hf-provider-btn" role="tab" aria-selected="false" data-lib-tab="ollama">Ollama library</button>
      </div>
    </div>
    <div id="lib-local"></div>
    <div id="lib-ollama" hidden></div>
  `;

  const els = {
    tabs: root.querySelector("#lib-tabs"),
    local: root.querySelector("#lib-local"),
    ollama: root.querySelector("#lib-ollama"),
  };

  const state = {
    tab: "local",
    snapshot: null,
    localLoading: true,
    localError: "",
    deleting: new Set(),
    // Ollama online library
    query: "",
    sort: "popular",
    results: null,
    ollamaLoading: false,
    ollamaError: "",
    ollamaLoaded: false,
    selected: null,
    tags: null,
    tagsLoading: false,
    tagsError: "",
    pulling: new Set(),
  };

  function formatDate(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  function baseName(path) {
    const parts = String(path || "").split("/");
    return parts[parts.length - 1] || String(path || "");
  }

  // -------------------------------------------------------------------------
  // Local models
  // -------------------------------------------------------------------------

  function folderCards() {
    const snapshot = state.snapshot;
    if (!snapshot) return "";
    return snapshot.folders
      .map((folder) => {
        const badges = [
          folder.persistent ? "" : `<span class="badge badge-warn">temporary</span>`,
          folder.exists ? "" : `<span class="badge badge-muted">no folder yet</span>`,
        ].join(" ");
        const free = folder.totalGB > 0
          ? `${escapeHtml(formatGB(folder.freeGB))} free of ${escapeHtml(formatGB(folder.totalGB))} on this disk`
          : "Disk space unknown";
        return `
          <article class="card lib-folder-card">
            <header class="card-head">
              <h3>${escapeHtml(folder.label)}</h3>
              ${badges}
            </header>
            <div class="lib-folder-stat">${escapeHtml(formatBytes(folder.totalBytes))} <span class="muted small">in ${folder.fileCount} ${folder.fileCount === 1 ? "file" : "files"}</span></div>
            <p class="muted small">${escapeHtml(free)}</p>
            <code class="path-value">${escapeHtml(folder.hostPath || folder.path)}</code>
          </article>`;
      })
      .join("");
  }

  function localFileRow(file) {
    const busy = state.deleting.has(file.key);
    const badges = [
      `<span class="badge badge-info">${escapeHtml(file.provider)}</span>`,
      file.quant ? `<span class="badge badge-muted">${escapeHtml(file.quant)}</span>` : "",
      file.isMmproj ? `<span class="badge badge-manual">vision projector</span>` : "",
      file.inUse ? `<span class="badge badge-ok">in use by llama-server</span>` : "",
      file.verified === true ? `<span class="badge badge-ok">SHA-256 checked</span>` : file.sha256 ? `<span class="badge badge-warn">not checked</span>` : "",
    ].filter(Boolean).join(" ");
    const source = file.sourceRepo ? `<div class="muted small">From ${escapeHtml(file.sourceRepo)}${file.revision ? ` · ${escapeHtml(file.revision)}` : ""}</div>` : "";
    const modified = formatDate(file.modifiedAt);
    return `
      <article class="lib-model-row">
        <div class="lib-model-main">
          <div class="lib-model-name">${escapeHtml(file.file)}</div>
          <div class="lib-model-meta">${badges}</div>
          ${source}
          <div class="muted small lib-model-path"><code>${escapeHtml(file.hostPath || file.path)}</code>${modified ? ` · ${escapeHtml(modified)}` : ""}</div>
        </div>
        <div class="lib-model-side">
          <span class="lib-model-size">${escapeHtml(formatBytes(file.sizeBytes))}</span>
          <button type="button" class="btn btn-ghost btn-small" data-lib-action="delete-file" data-key="${escapeHtml(file.key)}" data-size="${file.sizeBytes}" data-name="${escapeHtml(file.file)}" ${busy ? "disabled" : ""}>${busy ? "Deleting…" : "Delete"}</button>
        </div>
      </article>`;
  }

  function localHtml() {
    if (state.localLoading && !state.snapshot) {
      return `<p class="loading">Checking local models and disks…</p>`;
    }
    if (state.localError && !state.snapshot) {
      return `
        <div class="notice notice-error" role="alert">
          <strong>Could not load the local library.</strong> ${escapeHtml(state.localError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-lib-action="refresh-local">Try again</button></div>
        </div>`;
    }
    const snapshot = state.snapshot;
    if (!snapshot) return "";
    const totals = snapshot.totals;
    const ggufFiles = snapshot.files || [];
    const ollama = snapshot.ollama || { reachable: false, models: [], error: "" };

    const ollamaHtml = !ollama.reachable
      ? `<div class="notice notice-warn" role="status"><strong>Ollama is not reachable at <code>${escapeHtml(ollama.url || "")}</code>.</strong> ${escapeHtml(ollama.error || "Start Ollama to see its installed models here.")}</div>`
      : ollama.models.length === 0
        ? `<p class="muted small">Ollama is running at <code>${escapeHtml(ollama.url)}</code>, but it has no models yet. Pull one from the <strong>Ollama library</strong> tab.</p>`
        : ollama.models
            .map((model) => {
              const details = model.details || {};
              const badges = [
                details.parameterSize ? `<span class="badge badge-muted">${escapeHtml(details.parameterSize)}</span>` : "",
                details.quantizationLevel ? `<span class="badge badge-info">${escapeHtml(details.quantizationLevel)}</span>` : "",
                details.family ? `<span class="badge badge-muted">${escapeHtml(details.family)}</span>` : "",
              ].filter(Boolean).join(" ");
              const busy = state.deleting.has(`ollama:${model.name}`);
              const modified = formatDate(model.modifiedAt);
              return `
                <article class="lib-model-row">
                  <div class="lib-model-main">
                    <div class="lib-model-name">${escapeHtml(model.name)}</div>
                    <div class="lib-model-meta">${badges}</div>
                    ${modified ? `<div class="muted small">Updated ${escapeHtml(modified)}</div>` : ""}
                  </div>
                  <div class="lib-model-side">
                    <span class="lib-model-size">${escapeHtml(formatBytes(model.sizeBytes))}</span>
                    <button type="button" class="btn btn-ghost btn-small" data-lib-action="delete-ollama" data-name="${escapeHtml(model.name)}" data-size="${model.sizeBytes}" ${busy ? "disabled" : ""}>${busy ? "Deleting…" : "Delete"}</button>
                  </div>
                </article>`;
            })
            .join("");

    return `
      <div class="lib-stats-row">
        <section class="card lib-stat-card">
          <div class="muted small">Model space used</div>
          <div class="lib-stat-value">${escapeHtml(formatBytes(totals.totalBytes))}</div>
          <p class="muted small">${totals.fileCount} GGUF ${totals.fileCount === 1 ? "file" : "files"} · ${totals.ollamaCount} Ollama ${totals.ollamaCount === 1 ? "model" : "models"}</p>
          <p class="muted small">GGUF files: ${escapeHtml(formatBytes(totals.fileBytes))} · Ollama: ${escapeHtml(formatBytes(totals.ollamaBytes))}</p>
        </section>
        ${folderCards()}
      </div>

      <section class="card lib-section">
        <header class="card-head">
          <div>
            <h3>Ollama models</h3>
            <p class="muted small">Models stored by your Ollama server. Deleting a model frees its space on the Ollama disk.</p>
          </div>
        </header>
        <div class="lib-list">${ollamaHtml}</div>
      </section>

      <section class="card lib-section">
        <header class="card-head">
          <div>
            <h3>GGUF model files</h3>
            <p class="muted small">Files found in your provider folders. These work with llama.cpp, LM Studio and Jan. Deleting a file removes it from disk for good.</p>
          </div>
          <button type="button" class="btn btn-ghost btn-small" data-lib-action="refresh-local">Refresh</button>
        </header>
        <div class="lib-list">
          ${ggufFiles.length ? ggufFiles.map(localFileRow).join("") : `<p class="muted small">No GGUF files found in your provider folders yet. Browse <a href="#models">Models</a> to download one.</p>`}
        </div>
      </section>`;
  }

  function renderLocal() {
    els.local.innerHTML = localHtml();
  }

  async function loadLocal({ silent = false } = {}) {
    if (!state.snapshot) {
      state.localLoading = true;
      renderLocal();
    }
    try {
      state.snapshot = await api("/api/library");
      state.localError = "";
      state.localLoading = false;
      renderLocal();
      if (!silent) toast("Library refreshed.", "info");
    } catch (error) {
      state.localLoading = false;
      state.localError = error && error.message ? error.message : "Could not load the library.";
      renderLocal();
      if (!silent) toast(state.localError, "error");
    }
  }

  // -------------------------------------------------------------------------
  // Ollama online library
  // -------------------------------------------------------------------------

  function ollamaCard(model) {
    const capabilities = (model.capabilities || []).map((cap) => `<span class="badge badge-info">${escapeHtml(cap)}</span>`).join(" ");
    const sizes = (model.sizes || []).slice(0, 8).map((size) => `<span class="badge badge-muted">${escapeHtml(size)}</span>`).join(" ");
    const pulls = model.pullLabel || (typeof model.pulls === "number" ? formatNumber(model.pulls) : null);
    const selected = state.selected === model.name;
    return `
      <article class="card lib-ollama-card${selected ? " is-selected" : ""}">
        <header class="lib-ollama-head">
          <h3>${escapeHtml(model.name)}</h3>
          <a class="muted small" href="https://ollama.com/library/${encodeURIComponent(model.name)}" target="_blank" rel="noopener noreferrer">ollama.com ↗</a>
        </header>
        <p class="lib-ollama-desc">${escapeHtml(model.description || "No description on ollama.com.")}</p>
        <div class="lib-ollama-badges">${capabilities}</div>
        <p class="muted small lib-ollama-meta">
          ${pulls ? `${escapeHtml(pulls)} pulls` : "Pulls unknown"}${typeof model.tagsCount === "number" ? ` · ${model.tagsCount} ${model.tagsCount === 1 ? "tag" : "tags"}` : ""}
        </p>
        ${sizes ? `<div class="lib-ollama-badges">${sizes}</div>` : ""}
        <footer class="card-actions">
          <button type="button" class="btn btn-primary btn-small" data-lib-action="view-tags" data-name="${escapeHtml(model.name)}">${selected ? "Hide tags" : "View tags"}</button>
        </footer>
      </article>`;
  }

  function tagsHtml() {
    if (!state.selected) return "";
    if (state.tagsLoading) {
      return `<section class="card lib-section"><p class="loading">Loading tags for ${escapeHtml(state.selected)}…</p></section>`;
    }
    if (state.tagsError) {
      return `
        <section class="card lib-section">
          <header class="card-head"><h3>Tags for ${escapeHtml(state.selected)}</h3></header>
          <div class="notice notice-error" role="alert">${escapeHtml(state.tagsError)}</div>
        </section>`;
    }
    const tags = state.tags || [];
    if (tags.length === 0) return "";
    return `
      <section class="card lib-section">
        <header class="card-head">
          <div>
            <h3>Tags for ${escapeHtml(state.selected)}</h3>
            <p class="muted small">Pick a size that fits your disk and memory, then pull it through Ollama. Pull progress shows in <a href="#downloads">Downloads</a>.</p>
          </div>
          <button type="button" class="btn btn-ghost btn-small" data-lib-action="close-tags">Close</button>
        </header>
        <div class="lib-list">
          ${tags
            .map((tag) => {
              const pulling = state.pulling.has(tag.tag);
              return `
                <article class="lib-model-row">
                  <div class="lib-model-main">
                    <div class="lib-model-name"><code>${escapeHtml(tag.tag)}</code></div>
                    <div class="muted small">${tag.context ? `${escapeHtml(tag.context)} context` : "Context unknown"}${tag.digest ? ` · ${escapeHtml(tag.digest)}` : ""}</div>
                  </div>
                  <div class="lib-model-side">
                    <span class="lib-model-size">${tag.sizeLabel ? escapeHtml(tag.sizeLabel) : tag.sizeBytes ? escapeHtml(formatBytes(tag.sizeBytes)) : "Size unknown"}</span>
                    <button type="button" class="btn btn-primary btn-small" data-lib-action="pull" data-model="${escapeHtml(tag.tag)}" ${pulling ? "disabled" : ""}>${pulling ? "Starting…" : "Pull"}</button>
                  </div>
                </article>`;
            })
            .join("")}
        </div>
      </section>`;
  }

  function ollamaShellHtml() {
    const results = state.results;
    let resultsHtml = "";
    if (state.ollamaLoading && !results) {
      resultsHtml = `<p class="loading">Loading the Ollama library…</p>`;
    } else if (state.ollamaError && !results) {
      resultsHtml = `
        <div class="notice notice-error" role="alert">
          <strong>Could not load the Ollama library.</strong> ${escapeHtml(state.ollamaError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-lib-action="search-ollama">Try again</button></div>
        </div>`;
    } else if (!results || results.length === 0) {
      resultsHtml = `
        <div class="empty-state">
          <h2>No models found</h2>
          <p>${state.query ? `Nothing matched “${escapeHtml(state.query)}” on ollama.com. Try a shorter search.` : "No models came back from ollama.com. Press Browse to try again."}</p>
        </div>`;
    } else {
      resultsHtml = `
        <p class="muted small lib-result-count">${results.length} ${results.length === 1 ? "model" : "models"} ${state.query ? `for “${escapeHtml(state.query)}”` : "in the Ollama library"}</p>
        <div class="lib-ollama-grid">${results.map(ollamaCard).join("")}</div>`;
    }
    return `
      <section class="card hf-search-card">
        <form id="lib-ollama-form" class="hf-search-row" novalidate>
          <input type="search" id="lib-ollama-query" name="q" placeholder="Search the Ollama library, or leave empty to browse" autocomplete="off" spellcheck="false" maxlength="100" aria-label="Search the Ollama library" value="${escapeHtml(state.query)}">
          <select id="lib-ollama-sort" class="hf-sort-select" aria-label="Sort Ollama models">
            <option value="popular" ${state.sort === "popular" ? "selected" : ""}>Most popular</option>
            <option value="newest" ${state.sort === "newest" ? "selected" : ""}>Newest</option>
          </select>
          <button type="submit" class="btn btn-primary" id="lib-ollama-search-btn" ${state.ollamaLoading ? "disabled" : ""}>${state.ollamaLoading ? "Loading…" : state.query ? "Search" : "Browse"}</button>
        </form>
        <p class="muted small">This reads the public pages on ollama.com. Pulls go through your Ollama server from the Downloads tab.</p>
      </section>
      ${tagsHtml()}
      <div id="lib-ollama-results">${resultsHtml}</div>`;
  }

  function renderOllama() {
    els.ollama.innerHTML = ollamaShellHtml();
    const form = els.ollama.querySelector("#lib-ollama-form");
    if (form) {
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        state.query = (els.ollama.querySelector("#lib-ollama-query")?.value || "").trim();
        void loadOllama();
      });
    }
    const sort = els.ollama.querySelector("#lib-ollama-sort");
    if (sort) {
      sort.addEventListener("change", () => {
        state.sort = sort.value === "newest" ? "newest" : "popular";
        state.query = (els.ollama.querySelector("#lib-ollama-query")?.value || "").trim();
        void loadOllama();
      });
    }
  }

  async function loadOllama() {
    state.ollamaLoading = true;
    state.ollamaError = "";
    state.selected = null;
    state.tags = null;
    state.tagsError = "";
    renderOllama();
    try {
      const params = new URLSearchParams({ q: state.query, sort: state.sort });
      const data = await api(`/api/ollama/library?${params.toString()}`);
      state.results = Array.isArray(data && data.models) ? data.models : [];
      state.ollamaLoaded = true;
    } catch (error) {
      state.ollamaError = error && error.message ? error.message : "Could not load the Ollama library.";
      state.results = null;
    }
    state.ollamaLoading = false;
    renderOllama();
  }

  async function toggleTags(name) {
    if (!name) return;
    if (state.selected === name) {
      state.selected = null;
      state.tags = null;
      renderOllama();
      return;
    }
    state.selected = name;
    state.tags = null;
    state.tagsError = "";
    state.tagsLoading = true;
    renderOllama();
    try {
      const data = await api(`/api/ollama/library/${encodeURIComponent(name)}`);
      if (state.selected !== name) return;
      state.tags = Array.isArray(data && data.tags) ? data.tags : [];
    } catch (error) {
      if (state.selected !== name) return;
      state.tagsError = error && error.message ? error.message : "Could not load tags.";
    }
    state.tagsLoading = false;
    renderOllama();
  }

  async function pullModel(tag) {
    if (!tag || state.pulling.has(tag)) return;
    state.pulling.add(tag);
    renderOllama();
    try {
      const result = await api("/api/ollama/pulls", { method: "POST", body: { model: tag } });
      if (result && result.reused) toast(`"${tag}" is already being pulled.`, "info");
      else toast(`Pull started for "${tag}". Watch progress in Downloads.`, "success");
    } catch (error) {
      toast(error && error.message ? error.message : "Could not start the pull.", "error");
    }
    state.pulling.delete(tag);
    renderOllama();
  }

  // -------------------------------------------------------------------------
  // Shared actions
  // -------------------------------------------------------------------------

  async function deleteFile(button) {
    const key = button.dataset.key || "";
    const name = button.dataset.name || "this file";
    const size = Number(button.dataset.size) || 0;
    if (!key || state.deleting.has(key)) return;
    const ok = window.confirm(`Delete "${name}"?\n\nThis removes ${formatBytes(size)} from disk. This cannot be undone.`);
    if (!ok) return;
    state.deleting.add(key);
    renderLocal();
    try {
      const result = await api("/api/library/files", { method: "DELETE", body: { key } });
      toast(`Deleted "${result.name || name}" and freed ${formatBytes(result.freedBytes || size)}.`, "success");
      await loadLocal({ silent: true });
    } catch (error) {
      toast(error && error.message ? error.message : "Could not delete the file.", "error");
    } finally {
      state.deleting.delete(key);
      renderLocal();
    }
  }

  async function deleteOllama(button) {
    const name = button.dataset.name || "";
    const size = Number(button.dataset.size) || 0;
    const marker = `ollama:${name}`;
    if (!name || state.deleting.has(marker)) return;
    const ok = window.confirm(`Delete Ollama model "${name}"?\n\nThis removes it from the Ollama server${size > 0 ? ` and frees about ${formatBytes(size)}` : ""}. This cannot be undone.`);
    if (!ok) return;
    state.deleting.add(marker);
    renderLocal();
    try {
      await api("/api/ollama/models", { method: "DELETE", body: { name } });
      toast(`Deleted Ollama model "${name}".`, "success");
      await loadLocal({ silent: true });
    } catch (error) {
      toast(error && error.message ? error.message : "Could not delete the Ollama model.", "error");
    } finally {
      state.deleting.delete(marker);
      renderLocal();
    }
  }

  function switchTab(tab) {
    state.tab = tab === "ollama" ? "ollama" : "local";
    for (const button of els.tabs.querySelectorAll("[data-lib-tab]")) {
      const active = button.dataset.libTab === state.tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    }
    els.local.hidden = state.tab !== "local";
    els.ollama.hidden = state.tab !== "ollama";
    if (state.tab === "local") void loadLocal({ silent: true });
    else if (!state.ollamaLoaded && !state.ollamaLoading) void loadOllama();
    else renderOllama();
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  els.tabs.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-lib-tab]") : null;
    if (button) switchTab(button.dataset.libTab || "local");
  });

  els.local.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-lib-action]") : null;
    if (!button) return;
    const action = button.dataset.libAction;
    if (action === "refresh-local") void loadLocal();
    else if (action === "delete-file") void deleteFile(button);
    else if (action === "delete-ollama") void deleteOllama(button);
  });

  els.ollama.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-lib-action]") : null;
    if (!button) return;
    const action = button.dataset.libAction;
    if (action === "search-ollama") {
      const input = els.ollama.querySelector("#lib-ollama-query");
      state.query = (input?.value || "").trim();
      void loadOllama();
    } else if (action === "view-tags") void toggleTags(button.dataset.name || "");
    else if (action === "close-tags") {
      state.selected = null;
      state.tags = null;
      renderOllama();
    } else if (action === "pull") void pullModel(button.dataset.model || "");
  });

  registerPanel("library", {
    onShow: () => {
      if (state.tab === "local") void loadLocal({ silent: true });
      else if (!state.ollamaLoaded) void loadOllama();
    },
  });

  renderLocal();
  renderOllama();
  await loadLocal({ silent: true });
}
