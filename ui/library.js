// Library tab: installed models per provider (Ollama, Hugging Face, llama.cpp,
// ModelScope) with space stats and deletion, default-folder detection, and the
// online Ollama library browser with inline tags and pull progress on cards.

const TABS = [
  { id: "local", label: "Local models" },
  { id: "ollama", label: "Ollama" },
  { id: "huggingface", label: "Hugging Face" },
  { id: "llamacpp", label: "llama.cpp" },
  { id: "modelscope", label: "ModelScope" },
  { id: "library", label: "Ollama library" },
];

const PROVIDER_LABELS = {
  huggingface: "Hugging Face",
  ollama: "Ollama",
  llamacpp: "llama.cpp",
  modelscope: "ModelScope",
};

const PROVIDER_NOTES = {
  huggingface: "GGUF model files in your Hugging Face folder.",
  llamacpp: "GGUF model files in your llama.cpp folder. Files from LM Studio and Jan also work here.",
  modelscope: "GGUF model files in your ModelScope folder.",
};

const ICONS = {
  search: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.4-3.4"/></svg>`,
  folder: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.7-3.9L4 9"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14.7 3.9L20 15"/><path d="M20 20v-5h-5"/></svg>`,
  scan: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7V5a1 1 0 0 1 1-1h2"/><path d="M17 4h2a1 1 0 0 1 1 1v2"/><path d="M20 17v2a1 1 0 0 1-1 1h-2"/><path d="M7 20H5a1 1 0 0 1-1-1v-2"/><circle cx="12" cy="12" r="3.2"/></svg>`,
  box: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 7v10l8 4 8-4V7Z"/><path d="m4 7 8 4 8-4"/><path d="M12 11v10"/></svg>`,
  external: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>`,
};

const FEATURE_LABELS = {
  tools: "Tools",
  vision: "Vision",
  reasoning: "Reasoning",
  thinking: "Thinking",
  code: "Code",
  embeddings: "Embeddings",
  embedding: "Embeddings",
  audio: "Audio",
  cloud: "Cloud",
  completion: "Completion",
};

function featureLabel(value) {
  const key = String(value || "").toLowerCase();
  if (FEATURE_LABELS[key]) return FEATURE_LABELS[key];
  return key ? key.charAt(0).toUpperCase() + key.slice(1) : "";
}

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, formatGB, formatNumber, formatMBps, registerPanel } = hydra;

  root.innerHTML = `
    <div class="panel-head lib-head">
      <div>
        <p class="eyebrow">Model storage</p>
        <h2>Library</h2>
        <p>Every model on this computer, how much space it uses, and where it is stored.</p>
      </div>
      <div class="panel-actions">
        <a class="btn btn-ghost btn-small lib-head-link" href="#folders">${ICONS.folder} Manage folders</a>
      </div>
    </div>
    <div class="lib-tabs-wrap">
      <div class="lib-tabs" id="lib-tabs" role="tablist" aria-label="Library view"></div>
    </div>
    <div id="lib-content" class="lib-content" role="tabpanel" tabindex="-1" aria-label="Local models"></div>
  `;

  const els = {
    tabs: root.querySelector("#lib-tabs"),
    content: root.querySelector("#lib-content"),
  };

  const state = {
    tab: "local",
    snapshot: null,
    localLoading: true,
    localError: "",
    deleting: new Set(),
    // Default-location detection
    detection: null,
    detectionLoaded: false,
    detectLoading: false,
    detectError: "",
    folderBusy: "",
    // Ollama online library
    query: "",
    sort: "popular",
    capability: "",
    installedOnly: false,
    results: null,
    ollamaLoading: false,
    ollamaError: "",
    ollamaLoaded: false,
    selected: null,
    tags: null,
    tagsLoading: false,
    tagsError: "",
    libraryLimit: 48,
    tagLimit: 24,
    // Pulls (Ollama)
    pulling: new Set(),
    pulls: [],
    pullsError: "",
    pullPollTimer: null,
    activePullIds: new Set(),
  };

  let localInFlight = false;

  // -------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------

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

  function plural(count, one, many) {
    return `${count} ${count === 1 ? one : many || `${one}s`}`;
  }

  function providerLabel(provider) {
    return PROVIDER_LABELS[provider] || provider;
  }

  function folderFor(provider) {
    if (!state.snapshot) return null;
    return (state.snapshot.folders || []).find((folder) => folder.provider === provider) || null;
  }

  function filesFor(provider) {
    if (!state.snapshot) return [];
    const files = state.snapshot.files || [];
    return provider ? files.filter((file) => file.provider === provider) : files;
  }

  function ollamaModels() {
    const ollama = state.snapshot && state.snapshot.ollama;
    return ollama && Array.isArray(ollama.models) ? ollama.models : [];
  }

  function installedOllamaSet() {
    return new Set(ollamaModels().map((model) => model.name));
  }

  function normalizeTagRef(tag) {
    const value = String(tag || "").trim();
    if (!value) return "";
    return value.includes(":") ? value : `${value}:latest`;
  }

  function isModelInstalled(name) {
    const set = installedOllamaSet();
    if (!name) return false;
    if (set.has(name) || set.has(`${name}:latest`)) return true;
    for (const installed of set) {
      if (installed.startsWith(`${name}:`)) return true;
    }
    return false;
  }

  function isTagInstalled(tag) {
    const set = installedOllamaSet();
    return set.has(normalizeTagRef(tag));
  }

  // -------------------------------------------------------------------------
  // Tabs
  // -------------------------------------------------------------------------

  function tabCount(id) {
    if (!state.snapshot) return null;
    if (id === "local") {
      const count = filesFor().length + ollamaModels().length;
      return count > 0 ? count : null;
    }
    if (id === "ollama") {
      const count = ollamaModels().length;
      return count > 0 ? count : null;
    }
    if (id === "huggingface" || id === "llamacpp" || id === "modelscope") {
      const count = filesFor(id).length;
      return count > 0 ? count : null;
    }
    return null;
  }

  function renderTabs() {
    els.tabs.innerHTML = TABS.map((tab) => {
      const active = state.tab === tab.id;
      const count = tabCount(tab.id);
      const countHtml = count !== null ? ` <span class="lib-tab-count">${count}</span>` : "";
      return `<button type="button" class="lib-tab${active ? " is-active" : ""}" role="tab" id="lib-tab-${tab.id}" aria-controls="lib-content" aria-selected="${active ? "true" : "false"}" tabindex="${active ? "0" : "-1"}" data-lib-tab="${tab.id}">${escapeHtml(tab.label)}${countHtml}</button>`;
    }).join("");
    els.content.setAttribute("aria-labelledby", `lib-tab-${state.tab}`);
  }

  function focusActiveTab() {
    const active = els.tabs.querySelector(".lib-tab.is-active");
    if (active instanceof HTMLElement) active.focus();
  }

  function switchTab(tabId) {
    if (!TABS.some((tab) => tab.id === tabId) || tabId === state.tab) return;
    state.tab = tabId;
    renderTabs();
    renderContent();
    if (state.tab === "library") {
      if (!state.ollamaLoaded && !state.ollamaLoading) void loadOllama();
      void loadPulls();
    } else if (!state.snapshot && !state.localLoading) {
      void loadLocal({ silent: true });
    }
  }

  // -------------------------------------------------------------------------
  // Local model cards
  // -------------------------------------------------------------------------

  function folderCards() {
    const snapshot = state.snapshot;
    if (!snapshot) return "";
    return (snapshot.folders || []).map((folder) => {
      const missing = folder.exists === false;
      const states = [];
      if (folder.persistent === false) {
        states.push(`<span class="lib-state is-warn"><span class="lib-dot lib-dot-warn"></span>Temporary</span>`);
      }
      if (missing) {
        states.push(`<span class="lib-state"><span class="lib-dot lib-dot-muted"></span>No folder yet</span>`);
      }
      const usedPct = folder.totalGB > 0
        ? Math.min(100, Math.max(0, (1 - folder.freeGB / folder.totalGB) * 100))
        : null;
      const diskHtml = usedPct !== null
        ? `<div class="lib-folder-disk">
             <div class="lib-disk-bar" aria-hidden="true"><span style="width:${usedPct.toFixed(1)}%"></span></div>
             <span class="lib-folder-free">${escapeHtml(formatGB(folder.freeGB))} free of ${escapeHtml(formatGB(folder.totalGB))} on this disk</span>
           </div>`
        : `<span class="lib-folder-free">Disk space unknown</span>`;
      const path = folder.hostPath || folder.path || "";
      return `
        <article class="card lib-folder-card${missing ? " is-missing" : ""}">
          <header class="lib-folder-head">
            <div class="lib-folder-title">
              <span class="provider-dot provider-${escapeHtml(folder.provider)}" aria-hidden="true"></span>
              <h3>${escapeHtml(folder.label)}</h3>
            </div>
            <div class="lib-state-row">${states.join("")}</div>
          </header>
          <div class="lib-folder-total">${escapeHtml(formatBytes(folder.totalBytes || 0))} <span>${plural(folder.fileCount || 0, "file")}</span></div>
          ${diskHtml}
          <code class="lib-card-path" title="${escapeHtml(path)}">${escapeHtml(path)}</code>
        </article>`;
    }).join("");
  }

  function statsCard() {
    const totals = state.snapshot.totals || {};
    return `
      <div class="card lib-summary-card">
        <div class="lib-summary-main">
          <span class="lib-overline">Model space used</span>
          <div class="lib-stat-value">${escapeHtml(formatBytes(totals.totalBytes || 0))}</div>
          <p class="muted small">Combined size of GGUF files and Ollama models on this computer.</p>
        </div>
        <div class="lib-summary-split">
          <div class="lib-summary-stat">
            <span class="lib-overline">GGUF files</span>
            <strong>${escapeHtml(formatBytes(totals.fileBytes || 0))}</strong>
            <span class="muted small">${plural(totals.fileCount || 0, "file")}</span>
          </div>
          <div class="lib-summary-stat">
            <span class="lib-overline">Ollama models</span>
            <strong>${escapeHtml(formatBytes(totals.ollamaBytes || 0))}</strong>
            <span class="muted small">${plural(totals.ollamaCount || 0, "model")}</span>
          </div>
        </div>
      </div>`;
  }

  function fileCard(file) {
    const busy = state.deleting.has(file.key);
    const displayName = file.name && file.name !== file.file ? file.name : file.file;
    const subName = file.name && file.name !== file.file
      ? `<div class="lib-card-subname muted small"><code title="${escapeHtml(file.file)}">${escapeHtml(file.file)}</code></div>`
      : "";
    const badges = [
      `<span class="badge badge-info">${escapeHtml(providerLabel(file.provider))}</span>`,
      file.quant ? `<span class="badge badge-muted">${escapeHtml(file.quant)}</span>` : "",
      file.isMmproj ? `<span class="badge badge-manual">vision projector</span>` : "",
      file.inUse ? `<span class="badge badge-ok">in use by llama-server</span>` : "",
      file.verified === true ? `<span class="badge badge-ok">SHA-256 checked</span>` : file.sha256 ? `<span class="badge badge-warn">not checked</span>` : "",
    ].filter(Boolean).join(" ");
    const source = file.sourceRepo
      ? `<p class="lib-source muted small">From <span class="lib-source-repo">${escapeHtml(file.sourceRepo)}</span>${file.revision ? ` · ${escapeHtml(file.revision)}` : ""}</p>`
      : "";
    const modified = formatDate(file.modifiedAt);
    const path = file.hostPath || file.path || "";
    return `
      <article class="card lib-file-card">
        <header class="lib-card-head">
          <div class="lib-card-title">
            <h4>${escapeHtml(displayName)}</h4>
            ${subName}
          </div>
          <span class="lib-card-size">${escapeHtml(formatBytes(file.sizeBytes))}</span>
        </header>
        <div class="lib-badges">${badges}</div>
        ${source}
        <code class="lib-card-path" title="${escapeHtml(path)}">${escapeHtml(path)}</code>
        <footer class="lib-card-foot">
          <span class="muted small">${modified ? `Modified ${escapeHtml(modified)}` : ""}</span>
          <button type="button" class="btn btn-ghost btn-small lib-delete-btn" data-lib-action="delete-file" data-key="${escapeHtml(file.key)}" data-size="${file.sizeBytes}" data-name="${escapeHtml(displayName)}" ${busy ? "disabled" : ""}>${busy ? "Deleting…" : "Delete"}</button>
        </footer>
      </article>`;
  }

  function ollamaModelCard(model) {
    const details = model.details || {};
    const busy = state.deleting.has(`ollama:${model.name}`);
    const modified = formatDate(model.modifiedAt);
    const badges = [
      `<span class="badge badge-info">Ollama</span>`,
      details.parameterSize ? `<span class="badge badge-muted">${escapeHtml(details.parameterSize)}</span>` : "",
      details.quantizationLevel ? `<span class="badge badge-muted">${escapeHtml(details.quantizationLevel)}</span>` : "",
      details.family ? `<span class="badge badge-muted">${escapeHtml(details.family)}</span>` : "",
    ].filter(Boolean).join(" ");
    const digest = model.digest ? String(model.digest) : "";
    return `
      <article class="card lib-ollama-model-card">
        <header class="lib-card-head">
          <div class="lib-card-title">
            <h4>${escapeHtml(model.name)}</h4>
            ${digest ? `<div class="lib-card-sub muted small"><code title="Digest ${escapeHtml(digest)}">${escapeHtml(digest.slice(0, 12))}</code></div>` : ""}
          </div>
          <span class="lib-card-size">${escapeHtml(formatBytes(model.sizeBytes))}</span>
        </header>
        <div class="lib-badges">${badges}</div>
        <footer class="lib-card-foot">
          <span class="muted small">${modified ? `Updated ${escapeHtml(modified)}` : ""}</span>
          <button type="button" class="btn btn-ghost btn-small lib-delete-btn" data-lib-action="delete-ollama" data-name="${escapeHtml(model.name)}" data-size="${model.sizeBytes}" ${busy ? "disabled" : ""}>${busy ? "Deleting…" : "Delete"}</button>
        </footer>
      </article>`;
  }

  function ollamaUnreachableNotice(ollama) {
    return `
      <div class="notice notice-warn lib-unreachable" role="status">
        <strong>Cannot reach Ollama at <code>${escapeHtml(ollama.url || "")}</code>.</strong>
        <p>${escapeHtml(ollama.error || "Start Ollama to see its installed models here.")}</p>
        <div class="notice-actions">
          <a class="btn btn-small" href="#install">Open Install</a>
          <button type="button" class="btn btn-ghost btn-small" data-lib-action="refresh-local">Retry</button>
        </div>
      </div>`;
  }

  // -------------------------------------------------------------------------
  // Default-location detection
  // -------------------------------------------------------------------------

  function detectedLocationCard(location) {
    const provider = location.provider || "";
    const label = location.label || providerLabel(provider);
    const isOllama = provider === "ollama";
    const files = Array.isArray(location.files) ? location.files : [];
    const models = Array.isArray(location.ollamaModels) ? location.ollamaModels : [];
    const count = Number(location.fileCount) || 0;
    const totalBytes = Number(location.totalBytes) || 0;
    const busy = state.folderBusy === provider || (state.folderBusy === `${provider}:${location.path}`);
    const badges = [
      location.configured ? `<span class="badge badge-ok">In use</span>` : "",
      location.exists === false ? `<span class="badge badge-muted">Not found</span>` : "",
      isOllama ? `<span class="badge badge-muted">Ollama store</span>` : "",
    ].filter(Boolean).join(" ");
    const statLine = count > 0
      ? `${escapeHtml(plural(count, isOllama ? "model" : "GGUF file"))}${totalBytes > 0 ? ` · ${escapeHtml(formatBytes(totalBytes))}` : ""}`
      : "No models found here";
    let sampleHtml = "";
    if (isOllama && models.length > 0) {
      const shown = models.slice(0, 8).map((name) => `<span class="badge badge-muted">${escapeHtml(name)}</span>`).join(" ");
      const more = models.length > 8 ? ` <span class="muted small">+${models.length - 8} more</span>` : "";
      sampleHtml = `<div class="lib-detect-samples">${shown}${more}</div>`;
    } else if (!isOllama && files.length > 0) {
      const shown = files.slice(0, 4).map((file) => `<span class="lib-detect-file"><code>${escapeHtml(baseName(file.name))}</code> <span class="muted small">${escapeHtml(formatBytes(file.sizeBytes || 0))}${file.quant ? ` · ${escapeHtml(file.quant)}` : ""}</span></span>`).join("");
      const more = count > files.length ? `<span class="muted small">+${count - files.length} more</span>` : "";
      sampleHtml = `<div class="lib-detect-samples">${shown}${more}</div>`;
    }
    const canUse = !isOllama && !location.configured && count > 0 && location.exists !== false;
    const useButton = canUse
      ? `<button type="button" class="btn btn-primary btn-small" data-lib-action="use-detected" data-provider="${escapeHtml(provider)}" data-path="${escapeHtml(location.path || "")}" data-label="${escapeHtml(label)}" ${busy ? "disabled" : ""}>${busy ? "Using…" : "Use this folder"}</button>`
      : "";
    const note = location.note ? `<p class="muted small lib-detect-note">${escapeHtml(location.note)}</p>` : "";
    const dotClass = location.exists === false ? "lib-dot-muted" : location.configured ? "lib-dot-ok" : "lib-dot-info";
    return `
      <article class="card lib-detect-loc${location.configured ? " is-configured" : ""}">
        <header class="lib-detect-loc-head">
          <div class="lib-detect-loc-title">
            <span class="lib-dot ${dotClass}" aria-hidden="true"></span>
            <h4>${escapeHtml(label)}</h4>
          </div>
          <div class="lib-badges">${badges}</div>
        </header>
        <code class="lib-card-path" title="${escapeHtml(location.path || "")}">${escapeHtml(location.path || "")}</code>
        <div class="lib-detect-stat">${statLine}</div>
        ${sampleHtml}
        ${note}
        ${useButton ? `<footer class="lib-card-actions">${useButton}</footer>` : ""}
      </article>`;
  }

  function detectResultsHtml(providerFilter) {
    if (state.detectLoading) return `<p class="loading">Checking default model folders…</p>`;
    if (state.detectError) {
      return `
        <div class="notice notice-error" role="alert">
          <strong>Could not check the default model folders.</strong> ${escapeHtml(state.detectError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-lib-action="detect">Try again</button></div>
        </div>`;
    }
    if (!state.detectionLoaded) return "";
    const all = Array.isArray(state.detection) ? state.detection : [];
    const locations = providerFilter ? all.filter((location) => location.provider === providerFilter) : all;
    if (locations.length === 0) {
      const where = providerFilter
        ? `the default ${providerLabel(providerFilter)} locations`
        : "the default Ollama, Hugging Face, ModelScope, LM Studio and Jan locations";
      return `<p class="muted small lib-detect-empty">No model folders were found in ${escapeHtml(where)}. You can set your own folders in <a href="#folders">Folders</a>.</p>`;
    }
    return `<div class="lib-detect-grid">${locations.map(detectedLocationCard).join("")}</div>`;
  }

  function detectCard(providerFilter = null, { hideButton = false } = {}) {
    const loading = state.detectLoading;
    const label = providerFilter ? providerLabel(providerFilter) : "";
    const title = providerFilter ? `Default ${label} locations` : "Models already on this computer";
    const blurb = providerFilter
      ? `Look in the folders that ${label} uses by default. Nothing changes until you choose “Use this folder”.`
      : "Look in the folders that Ollama, Hugging Face, ModelScope, LM Studio and Jan use by default. Nothing changes until you choose “Use this folder”.";
    return `
      <section class="card lib-detect-card">
        <header class="lib-detect-head">
          <div class="lib-detect-title-row">
            <span class="lib-icon-tile" aria-hidden="true">${ICONS.scan}</span>
            <div class="lib-detect-copy">
              <h3>${escapeHtml(title)}</h3>
              <p class="muted small">${escapeHtml(blurb)}</p>
            </div>
          </div>
          ${hideButton ? "" : `<button type="button" class="btn btn-primary btn-small" data-lib-action="detect" ${loading ? "disabled" : ""}>${loading ? "Checking…" : "Detect default locations"}</button>`}
        </header>
        ${state.detectionLoaded || state.detectLoading || state.detectError
          ? `<div class="lib-detect-results">${detectResultsHtml(providerFilter)}</div>`
          : `<p class="muted small lib-detect-hint"><span class="lib-detect-hint-dot" aria-hidden="true"></span>Scan the default folders to see what is already installed. You can point a provider folder at what it finds with one click.</p>`}
      </section>`;
  }

  // -------------------------------------------------------------------------
  // Tab content: local and provider tabs
  // -------------------------------------------------------------------------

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
    const ollama = snapshot.ollama || { reachable: false, models: [], error: "" };
    const ollamaModelsList = Array.isArray(ollama.models) ? ollama.models : [];
    const ggufFiles = snapshot.files || [];
    const folders = snapshot.folders || [];

    const ollamaSection = !ollama.reachable
      ? ollamaUnreachableNotice(ollama)
      : ollamaModelsList.length === 0
        ? `<div class="card lib-empty-card">
             <div class="lib-empty-inline">
               <span class="lib-icon-tile" aria-hidden="true">${ICONS.box}</span>
               <div>
                 <h4>No Ollama models yet</h4>
                 <p class="muted small">Ollama is running at <code>${escapeHtml(ollama.url)}</code>. Pull a model to see it here and use it in Chat.</p>
               </div>
             </div>
             <div class="lib-empty-actions">
               <button type="button" class="btn btn-primary btn-small" data-lib-action="goto-library">Browse Ollama library</button>
             </div>
           </div>`
        : `<div class="lib-card-grid">${ollamaModelsList.map(ollamaModelCard).join("")}</div>`;

    const filesSection = ggufFiles.length
      ? `<div class="lib-card-grid">${ggufFiles.map(fileCard).join("")}</div>`
      : `<div class="card lib-empty-card">
           <div class="lib-empty-inline">
             <span class="lib-icon-tile" aria-hidden="true">${ICONS.folder}</span>
             <div>
               <h4>No GGUF files yet</h4>
               <p class="muted small">Look for models in the default provider folders, or download one to a provider folder.</p>
             </div>
           </div>
           <div class="lib-empty-actions">
             <button type="button" class="btn btn-small" data-lib-action="detect" ${state.detectLoading ? "disabled" : ""}>${state.detectLoading ? "Checking…" : "Detect default locations"}</button>
             <a class="btn btn-ghost btn-small" href="#models">Browse Models</a>
           </div>
         </div>`;

    return `
      <div class="lib-local">
        <section class="lib-section" aria-label="Storage overview">
          <header class="lib-section-head">
            <span class="section-label">Storage</span>
            <span class="section-count">${plural(folders.length, "folder")}</span>
            <span class="section-rule"></span>
            <button type="button" class="btn btn-ghost btn-small lib-section-btn" data-lib-action="refresh-local">${ICONS.refresh} Refresh</button>
          </header>
          ${statsCard()}
          <div class="lib-folder-grid">${folderCards()}</div>
        </section>

        ${detectCard(null)}

        <section class="lib-section" aria-label="Ollama models">
          <header class="lib-section-head">
            <span class="section-label">Ollama models</span>
            <span class="section-count">${ollamaModelsList.length}</span>
            <span class="section-rule"></span>
          </header>
          <p class="muted small lib-section-note">Managed by your Ollama server. Deleting a model frees space in the Ollama store.</p>
          ${ollamaSection}
        </section>

        <section class="lib-section" aria-label="GGUF model files">
          <header class="lib-section-head">
            <span class="section-label">GGUF files</span>
            <span class="section-count">${ggufFiles.length}</span>
            <span class="section-rule"></span>
            <a class="lib-section-link" href="#models">Browse Models</a>
          </header>
          <p class="muted small lib-section-note">Files in your provider folders. They work with llama.cpp, LM Studio and Jan. Deleting removes the file from disk for good.</p>
          ${filesSection}
        </section>
      </div>`;
  }

  function providerFolderLine(folder) {
    if (!folder) return "";
    const place = folder.hostPath || folder.path || "";
    const free = folder.totalGB > 0
      ? `${escapeHtml(formatGB(folder.freeGB))} free of ${escapeHtml(formatGB(folder.totalGB))}`
      : "Disk space unknown";
    const states = [];
    if (folder.persistent === false) states.push(`<span class="badge badge-warn">Temporary</span>`);
    if (folder.exists === false) states.push(`<span class="lib-state"><span class="lib-dot lib-dot-muted"></span>No folder yet</span>`);
    return `
      <div class="lib-folder-meta">
        <span class="lib-folder-meta-label">Folder</span>
        <code class="lib-meta-path" title="${escapeHtml(place)}">${escapeHtml(place)}</code>
        <span class="lib-meta-fact">${free}</span>
        <span class="lib-meta-fact">${escapeHtml(formatBytes(folder.totalBytes || 0))} in ${plural(folder.fileCount || 0, "file")}</span>
        ${states.join("")}
      </div>`;
  }

  function providerTabHtml(provider) {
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
    if (!state.snapshot) return "";
    const folder = folderFor(provider);
    const label = providerLabel(provider);
    const actions = `
      <div class="lib-tab-actions">
        <button type="button" class="btn btn-small" data-lib-action="detect" ${state.detectLoading ? "disabled" : ""}>${state.detectLoading ? "Checking…" : "Detect default locations"}</button>
        <button type="button" class="btn btn-ghost btn-small" data-lib-action="refresh-local">Refresh</button>
      </div>`;

    if (provider === "ollama") {
      const ollama = state.snapshot.ollama || { reachable: false, models: [], error: "" };
      const models = Array.isArray(ollama.models) ? ollama.models : [];
      const status = ollama.reachable
        ? `<span class="lib-state is-ok"><span class="lib-dot lib-dot-ok"></span>Connected</span>`
        : `<span class="lib-state is-warn"><span class="lib-dot lib-dot-warn"></span>Offline</span>`;
      const cards = !ollama.reachable
        ? ollamaUnreachableNotice(ollama)
        : models.length === 0
          ? `<div class="card lib-empty-card">
               <div class="lib-empty-inline">
                 <span class="lib-icon-tile" aria-hidden="true">${ICONS.box}</span>
                 <div>
                   <h4>No Ollama models yet</h4>
                   <p class="muted small">Ollama is running at <code>${escapeHtml(ollama.url)}</code>. Pull a model from the Ollama library to see it here.</p>
                 </div>
               </div>
               <div class="lib-empty-actions">
                 <button type="button" class="btn btn-primary btn-small" data-lib-action="goto-library">Browse Ollama library</button>
                 <button type="button" class="btn btn-ghost btn-small" data-lib-action="refresh-local">Refresh</button>
               </div>
             </div>`
          : `<div class="lib-card-grid">${models.map(ollamaModelCard).join("")}</div>`;
      return `
        <div class="lib-tab-panel">
          <header class="lib-tab-head">
            <div class="lib-tab-title">
              <div class="lib-tab-title-row">
                <h3>${escapeHtml(label)}</h3>
                ${status}
                <span class="lib-count-inline">${plural(models.length, "model")}</span>
              </div>
              <p class="muted small">Installed models from your Ollama server${ollama.reachable ? ` at <code>${escapeHtml(ollama.url)}</code>` : ""}.</p>
            </div>
            ${actions}
          </header>
          ${state.detectionLoaded || state.detectLoading || state.detectError ? detectCard("ollama", { hideButton: true }) : ""}
          ${cards}
        </div>`;
    }

    const files = filesFor(provider);
    const cards = files.length
      ? `<div class="lib-card-grid">${files.map(fileCard).join("")}</div>`
      : `<div class="empty-state lib-empty-state">
           <span class="lib-icon-tile" aria-hidden="true">${ICONS.folder}</span>
           <h2>No ${escapeHtml(label)} models yet</h2>
           <p>${escapeHtml(PROVIDER_NOTES[provider] || "No GGUF files found in this folder.")} Use “Detect default locations” to look in the default install folders, or download a model from Models.</p>
           <div class="empty-actions lib-empty-actions">
             <a class="btn btn-primary btn-small" href="#models">Browse Models</a>
           </div>
         </div>`;
    return `
      <div class="lib-tab-panel">
        <header class="lib-tab-head">
          <div class="lib-tab-title">
            <div class="lib-tab-title-row">
              <h3>${escapeHtml(label)}</h3>
              <span class="lib-count-inline">${plural(files.length, "file")}</span>
            </div>
            <p class="muted small">${escapeHtml(PROVIDER_NOTES[provider] || "")}</p>
            ${providerFolderLine(folder)}
          </div>
          ${actions}
        </header>
        ${state.detectionLoaded || state.detectLoading || state.detectError ? detectCard(provider, { hideButton: true }) : ""}
        ${cards}
      </div>`;
  }

  // -------------------------------------------------------------------------
  // Ollama pull progress
  // -------------------------------------------------------------------------

  function modelPullList(name) {
    return state.pulls.filter((pull) => {
      const model = String(pull.model || "");
      return model === name || model.startsWith(`${name}:`) || (name.endsWith(":latest") && model === name.slice(0, -":latest".length));
    });
  }

  function tagPullList(tag) {
    const wanted = normalizeTagRef(tag);
    return state.pulls.filter((pull) => normalizeTagRef(pull.model) === wanted);
  }

  function isPullRunningForTag(tag) {
    return tagPullList(tag).some((pull) => pull.status === "running");
  }

  function recentFinished(pull) {
    if (!pull || pull.status === "running") return true;
    const stamp = pull.finishedAt || pull.startedAt;
    const time = stamp ? new Date(stamp).getTime() : NaN;
    // Finished pull bars stay on the card for two minutes, then disappear.
    return Number.isFinite(time) && Date.now() - time <= 120_000;
  }

  function pullSlotHtml(pulls, { showName = false } = {}) {
    const list = Array.isArray(pulls) ? pulls.filter(recentFinished) : [];
    if (list.length === 0) return "";
    const running = list.filter((pull) => pull.status === "running");
    const shown = running.length > 0 ? running : [list[list.length - 1]];
    const latest = shown[shown.length - 1] || {};
    let done = 0;
    let total = 0;
    let speed = 0;
    for (const pull of shown) {
      done += Number(pull.bytesDone) || 0;
      total += Number(pull.bytesTotal) || 0;
      speed += Number(pull.speedBps) || 0;
    }
    const status = String(latest.status || "stopped");
    const isRunning = status === "running";
    let percent = null;
    if (status === "done") percent = 100;
    else if (total > 0) percent = Math.min(100, Math.max(0, (done / total) * 100));
    let label = "";
    if (isRunning) {
      const parts = [];
      if (done > 0 || total > 0) {
        parts.push(total > 0 ? `${formatBytes(done)} / ${formatBytes(total)}` : formatBytes(done));
      }
      if (percent !== null) parts.push(`${Math.round(percent)}%`);
      if (speed > 0) parts.push(formatMBps(speed / 1e6));
      const statusText = latest.statusText && latest.statusText !== "success" ? latest.statusText : "";
      if (statusText) parts.push(statusText);
      label = `Pulling${showName && latest.model ? ` ${latest.model}` : ""}${parts.length ? ` · ${parts.join(" · ")}` : ""}`;
    } else if (status === "done") {
      label = `Pulled${showName && latest.model ? ` ${latest.model}` : ""} · ready`;
    } else if (status === "error") {
      label = `Pull failed${latest.error ? `: ${String(latest.error).slice(0, 140)}` : ""}`;
    } else if (status === "aborted") {
      label = "Pull stopped.";
    } else {
      label = latest.statusText ? String(latest.statusText) : "Pull stopped.";
    }
    const fillWidth = percent === null ? "width:35%" : `width:${percent.toFixed(1)}%`;
    const barClass = percent === null ? " is-indeterminate" : "";
    const statusClass = status === "error" ? " is-error" : status === "done" ? " is-done" : status === "aborted" ? " is-stopped" : "";
    return `
      <div class="lib-pull lib-pull-${escapeHtml(status)}${statusClass}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent ?? 0)}" aria-label="${escapeHtml(label)}">
        <div class="lib-bar${barClass}"><span style="${fillWidth}"></span></div>
        <div class="lib-pull-text${status === "error" ? " lib-pull-error" : ""} muted small">${escapeHtml(label)}</div>
      </div>`;
  }

  function updatePullSlots() {
    for (const slot of root.querySelectorAll("[data-pull-model]")) {
      const name = slot.dataset.pullModel || "";
      slot.innerHTML = pullSlotHtml(modelPullList(name), { showName: false });
    }
    for (const slot of root.querySelectorAll("[data-pull-tag]")) {
      const tag = slot.dataset.pullTag || "";
      slot.innerHTML = pullSlotHtml(tagPullList(tag), { showName: false });
    }
  }

  function hasRunningPulls() {
    return state.pulls.some((pull) => pull.status === "running");
  }

  function stopPullPolling() {
    if (state.pullPollTimer) {
      clearTimeout(state.pullPollTimer);
      state.pullPollTimer = null;
    }
  }

  function schedulePullPoll() {
    if (state.pullPollTimer || !hasRunningPulls()) return;
    state.pullPollTimer = setTimeout(() => {
      state.pullPollTimer = null;
      void loadPulls();
    }, 800);
  }

  async function loadPulls() {
    let next;
    try {
      const snapshot = await api("/api/ollama/pulls");
      next = Array.isArray(snapshot && snapshot.pulls) ? snapshot.pulls : [];
      state.pullsError = "";
    } catch (error) {
      state.pullsError = error && error.message ? error.message : "Could not read pull progress.";
      schedulePullPoll();
      return;
    }
    const nextActive = new Set(next.filter((pull) => pull.status === "running").map((pull) => pull.id));
    let finished = false;
    for (const pull of state.pulls) {
      if (!state.activePullIds.has(pull.id) || nextActive.has(pull.id)) continue;
      const updated = next.find((item) => item.id === pull.id) || pull;
      if (updated.status === "done") {
        finished = true;
        toast(`Model "${updated.model}" is ready.`, "success");
      } else if (updated.status === "error") {
        finished = true;
        toast(`Pull failed for "${updated.model}".`, "error");
      }
    }
    state.pulls = next;
    state.activePullIds = nextActive;
    updatePullSlots();
    if (finished) {
      await loadLocal({ silent: true });
    }
    schedulePullPoll();
  }

  // -------------------------------------------------------------------------
  // Ollama online library
  // -------------------------------------------------------------------------

  function capabilityListForResults(results) {
    const values = new Map();
    for (const model of results || []) {
      for (const item of [...(model.capabilities || []), ...(model.features || [])]) {
        const raw = String(item || "").trim();
        if (!raw) continue;
        const key = featureLabel(raw).toLowerCase();
        if (!values.has(key)) values.set(key, raw);
      }
    }
    return [...values.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }

  function filteredResults() {
    const results = Array.isArray(state.results) ? state.results : [];
    return results.filter((model) => {
      if (state.installedOnly && !isModelInstalled(model.name)) return false;
      if (state.capability) {
        const wanted = state.capability.toLowerCase();
        const caps = [...(model.capabilities || []), ...(model.features || [])].map((item) => String(item || "").toLowerCase());
        if (!caps.some((item) => item === wanted || item.includes(wanted) || wanted.includes(item))) return false;
      }
      return true;
    });
  }

  function tagsPanelHtml(name) {
    if (state.tagsLoading) {
      return `<p class="loading">Loading tags for ${escapeHtml(name)}…</p>`;
    }
    if (state.tagsError) {
      return `
        <div class="notice notice-error" role="alert">
          <strong>Could not load tags.</strong> ${escapeHtml(state.tagsError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-lib-action="reload-tags" data-name="${escapeHtml(name)}">Try again</button></div>
        </div>`;
    }
    const tags = Array.isArray(state.tags) ? state.tags : [];
    if (tags.length === 0) {
      return `<p class="muted small">No tags listed for this model.</p>`;
    }
    const visibleTags = tags.slice(0, state.tagLimit);
    const cards = visibleTags.map((tag) => {
      const installed = isTagInstalled(tag.tag);
      const pullingNow = state.pulling.has(tag.tag) || isPullRunningForTag(tag.tag);
      const sizeText = tag.sizeLabel ? tag.sizeLabel : tag.sizeBytes ? formatBytes(tag.sizeBytes) : "Size unknown";
      const digest = tag.digest ? String(tag.digest) : "";
      const facts = [
        `<span class="lib-tag-size">${escapeHtml(sizeText)}</span>`,
        tag.context ? `<span>${escapeHtml(tag.context)}</span>` : "",
        digest ? `<span class="lib-tag-digest" title="Digest ${escapeHtml(digest)}"><code>${escapeHtml(digest)}</code></span>` : "",
      ].filter(Boolean).join("");
      return `
        <article class="card lib-tag-card${installed ? " is-installed" : ""}">
          <header class="lib-card-head">
            <code class="lib-tag-name">${escapeHtml(tag.tag)}</code>
            ${installed ? `<span class="badge badge-ok">Installed</span>` : ""}
          </header>
          <div class="lib-tag-facts muted small">${facts}</div>
          <div class="lib-pull-slot" data-pull-tag="${escapeHtml(tag.tag)}">${pullSlotHtml(tagPullList(tag.tag))}</div>
          <footer class="lib-card-foot">
            <button type="button" class="btn ${installed ? "" : "btn-primary "}btn-small" data-lib-action="pull" data-model="${escapeHtml(tag.tag)}" ${pullingNow ? "disabled" : ""}>${pullingNow ? "Pulling…" : installed ? "Pull again" : "Pull"}</button>
          </footer>
        </article>`;
    }).join("");
    const more =
      tags.length > visibleTags.length
        ? `<div class="lib-tags-more"><span class="muted small">Showing ${visibleTags.length} of ${tags.length} tags</span><button type="button" class="btn btn-small" data-lib-action="more-tags">Show ${Math.min(24, tags.length - visibleTags.length)} more tags</button></div>`
        : "";
    return `<div class="lib-tags-grid">${cards}</div>${more}`;
  }

  function libraryCard(model) {
    const open = state.selected === model.name;
    const installed = isModelInstalled(model.name);
    const latestTag = `${model.name}:latest`;
    const latestPulling = state.pulling.has(latestTag) || isPullRunningForTag(latestTag);
    const pageUrl = model.pageUrl || `https://ollama.com/library/${encodeURIComponent(model.name)}`;
    const featureValues = [];
    const seen = new Set();
    for (const item of [...(model.capabilities || []), ...(model.features || [])]) {
      const raw = String(item || "").trim();
      const key = featureLabel(raw).toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      featureValues.push(raw);
    }
    const featureBadges = featureValues.map((item) => `<span class="badge badge-info">${escapeHtml(featureLabel(item))}</span>`).join(" ");
    const sizes = Array.isArray(model.sizes) ? model.sizes : [];
    const shownSizes = sizes.slice(0, 8).map((size) => `<span class="badge badge-muted">${escapeHtml(size)}</span>`).join(" ");
    const moreSizes = sizes.length > 8 ? `<span class="badge badge-muted">+${sizes.length - 8}</span>` : "";
    const pullsLabel = model.pullLabel || (typeof model.pulls === "number" ? formatNumber(model.pulls) : null);
    const metaParts = [];
    if (pullsLabel) metaParts.push(`${pullsLabel} pulls`);
    if (typeof model.tagsCount === "number") metaParts.push(plural(model.tagsCount, "tag"));
    return `
      <article class="card lib-ollama-lib-card${open ? " is-open" : ""}${installed ? " is-installed" : ""}">
        <header class="lib-ollama-lib-head">
          <h4><a href="${escapeHtml(pageUrl)}" target="_blank" rel="noopener noreferrer" title="Open ${escapeHtml(model.name)} on ollama.com">${escapeHtml(model.name)}${ICONS.external}</a></h4>
          <div class="lib-badges">
            ${installed ? `<span class="badge badge-ok">Installed</span>` : ""}
          </div>
        </header>
        <p class="lib-ollama-desc">${escapeHtml(model.description || "No description on ollama.com.")}</p>
        ${featureBadges ? `<div class="lib-badges lib-ollama-features">${featureBadges}</div>` : ""}
        ${shownSizes ? `<div class="lib-badges lib-ollama-sizes">${shownSizes}${moreSizes}</div>` : ""}
        <div class="lib-ollama-facts muted small"><span>${escapeHtml(metaParts.length ? metaParts.join(" · ") : "Pulls unknown")}</span></div>
        <div class="lib-pull-slot" data-pull-model="${escapeHtml(model.name)}">${pullSlotHtml(modelPullList(model.name), { showName: true })}</div>
        <footer class="lib-card-foot lib-ollama-foot">
          <button type="button" class="btn btn-primary btn-small" data-lib-action="pull" data-model="${escapeHtml(latestTag)}" ${latestPulling ? "disabled" : ""}>${latestPulling ? "Pulling…" : installed ? "Pull latest" : "Pull"}</button>
          <button type="button" class="btn btn-small" data-lib-action="toggle-tags" data-name="${escapeHtml(model.name)}" aria-expanded="${open ? "true" : "false"}">${open ? "Hide tags" : "View tags"}</button>
        </footer>
        ${open ? `
          <div class="lib-tags-panel" data-tags-for="${escapeHtml(model.name)}">
            <header class="lib-tags-head">
              <div>
                <h5>Tags for <span class="lib-tag-model">${escapeHtml(model.name)}</span></h5>
                <p class="muted small">Choose a size and quantization. Pulls go through Ollama, and progress shows on this card.</p>
              </div>
              <button type="button" class="btn btn-ghost btn-small" data-lib-action="close-tags">Close</button>
            </header>
            ${tagsPanelHtml(model.name)}
          </div>` : ""}
      </article>`;
  }

  function libraryHtml() {
    const results = state.results;
    const filtered = filteredResults();
    const capabilities = capabilityListForResults(results);
    if (state.capability && !capabilities.some(([key]) => key === state.capability.toLowerCase())) {
      capabilities.push([state.capability.toLowerCase(), state.capability]);
    }
    const capabilityOptions = [`<option value="">All capabilities</option>`]
      .concat(capabilities.map(([key, label]) => `<option value="${escapeHtml(label)}" ${state.capability.toLowerCase() === key ? "selected" : ""}>${escapeHtml(featureLabel(label))}</option>`))
      .join("");

    let resultsHtml = "";
    if (state.ollamaLoading && !results) {
      resultsHtml = `<p class="loading">Loading the Ollama library…</p>`;
    } else if (state.ollamaError && !results) {
      resultsHtml = `
        <div class="notice notice-error" role="alert">
          <strong>Could not load the Ollama library.</strong> ${escapeHtml(state.ollamaError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-lib-action="refresh-library">Try again</button></div>
        </div>`;
    } else if (!results || results.length === 0) {
      const query = state.query.trim();
      resultsHtml = `
        <div class="empty-state lib-empty-state">
          <span class="lib-icon-tile" aria-hidden="true">${ICONS.search}</span>
          <h2>${query ? `No matches for “${escapeHtml(query)}”` : "No models came back"}</h2>
          <p>${query ? "Try a shorter or different model name." : "ollama.com did not return any models. Try again in a moment."}</p>
          <div class="empty-actions lib-empty-actions">
            ${query ? `<button type="button" class="btn btn-primary btn-small" data-lib-action="clear-search">Clear search</button>` : ""}
            <button type="button" class="btn btn-small" data-lib-action="refresh-library">Try again</button>
          </div>
        </div>`;
    } else if (filtered.length === 0) {
      resultsHtml = `
        <div class="notice notice-info lib-filter-empty" role="status">
          <strong>No models match these filters.</strong> ${plural(results.length, "model")} loaded from ollama.com. Clear the filters to see them again.
          <div class="notice-actions"><button type="button" class="btn btn-small" data-lib-action="clear-filters">Clear filters</button></div>
        </div>`;
    } else {
      const query = state.query.trim();
      const scope = query ? `for “${escapeHtml(query)}”` : "in the Ollama library";
      const visible = filtered.slice(0, state.libraryLimit);
      const filteredNote = filtered.length !== results.length ? ` · ${filtered.length} match` : "";
      const pagingNote = visible.length < filtered.length ? ` · showing ${visible.length}` : "";
      const hasFilters = Boolean(state.capability) || state.installedOnly;
      const moreResults =
        visible.length < filtered.length
          ? `<div class="lib-show-more">
               <span class="muted small">Showing ${visible.length} of ${filtered.length} models</span>
               <button type="button" class="btn btn-small" data-lib-action="more-library">Show ${Math.min(48, filtered.length - visible.length)} more models</button>
             </div>`
          : "";
      resultsHtml = `
        <div class="lib-result-bar">
          <p class="lib-result-count muted small">${plural(results.length, "model")} ${scope}${filteredNote}${pagingNote}</p>
          ${hasFilters ? `<button type="button" class="lib-result-clear" data-lib-action="clear-filters">Clear filters</button>` : ""}
        </div>
        <div class="lib-ollama-lib-grid">${visible.map(libraryCard).join("")}</div>
        ${moreResults}`;
    }

    return `
      <div class="lib-library">
        <section class="card lib-ollama-search" aria-label="Search the Ollama library">
          <form id="lib-ollama-form" class="lib-search-form" novalidate>
            <div class="lib-search-field">
              <span class="lib-search-icon" aria-hidden="true">${ICONS.search}</span>
              <input type="search" id="lib-ollama-query" name="q" placeholder="Search the Ollama library" autocomplete="off" spellcheck="false" maxlength="100" aria-label="Search the Ollama library" value="${escapeHtml(state.query)}">
            </div>
            <select id="lib-ollama-sort" class="hf-sort-select" aria-label="Sort Ollama models">
              <option value="popular" ${state.sort === "popular" ? "selected" : ""}>Most popular</option>
              <option value="newest" ${state.sort === "newest" ? "selected" : ""}>Newest</option>
            </select>
            <select id="lib-ollama-capability" class="hf-sort-select" aria-label="Filter by capability">${capabilityOptions}</select>
            <label class="switch lib-installed-toggle"><input type="checkbox" id="lib-ollama-installed" ${state.installedOnly ? "checked" : ""}><span>Installed only</span></label>
            <button type="submit" class="btn btn-primary" id="lib-ollama-search-btn" ${state.ollamaLoading ? "disabled" : ""}>${state.ollamaLoading ? "Loading…" : state.query.trim() ? "Search" : "Browse"}</button>
          </form>
          <p class="lib-search-note muted small">Browse public pages on ollama.com. Pulls go through your Ollama server; progress shows on each model card and its tags.</p>
        </section>
        <div id="lib-ollama-results" class="lib-ollama-results">${resultsHtml}</div>
      </div>`;
  }

  // -------------------------------------------------------------------------
  // Rendering and loading
  // -------------------------------------------------------------------------

  function renderContent() {
    if (state.tab === "local") els.content.innerHTML = localHtml();
    else if (state.tab === "library") els.content.innerHTML = libraryHtml();
    else els.content.innerHTML = providerTabHtml(state.tab);
  }

  function render() {
    renderTabs();
    renderContent();
  }

  async function loadLocal({ silent = false } = {}) {
    if (localInFlight) return;
    localInFlight = true;
    if (!state.snapshot) {
      state.localLoading = true;
      renderContent();
    }
    try {
      state.snapshot = await api("/api/library");
      state.localError = "";
      state.localLoading = false;
      localInFlight = false;
      render();
      if (!silent) toast("Library refreshed.", "info");
    } catch (error) {
      state.localLoading = false;
      state.localError = error && error.message ? error.message : "Could not load the library.";
      localInFlight = false;
      render();
      if (!silent) toast(state.localError, "error");
    }
  }

  async function loadDetect() {
    if (state.detectLoading) return;
    state.detectLoading = true;
    state.detectError = "";
    renderContent();
    try {
      const data = await api("/api/library/detect");
      state.detection = Array.isArray(data && data.locations) ? data.locations : [];
      state.detectionLoaded = true;
    } catch (error) {
      state.detection = null;
      state.detectionLoaded = true;
      state.detectError = error && error.message ? error.message : "Could not check the default folders.";
      toast(state.detectError, "error");
    }
    state.detectLoading = false;
    renderContent();
  }

  async function useDetectedFolder(button) {
    const provider = button.dataset.provider || "";
    const path = button.dataset.path || "";
    const label = button.dataset.label || providerLabel(provider);
    if (!provider || !path || state.folderBusy) return;
    const ok = window.confirm(`Use "${path}" as the ${label} folder?\n\nNew downloads save there, and the Library scans this folder.`);
    if (!ok) return;
    state.folderBusy = `${provider}:${path}`;
    renderContent();
    try {
      await api(`/api/folders/${encodeURIComponent(provider)}`, { method: "PUT", body: { path } });
      toast(`${label} folder set to ${path}.`, "success");
      state.folderBusy = "";
      await loadLocal({ silent: true });
      await loadDetect();
    } catch (error) {
      state.folderBusy = "";
      renderContent();
      toast(error && error.message ? error.message : "Could not use that folder.", "error");
    }
  }

  async function loadOllama() {
    state.ollamaLoading = true;
    state.ollamaError = "";
    state.selected = null;
    state.tags = null;
    state.tagsError = "";
    state.tagsLoading = false;
    state.libraryLimit = 48;
    state.tagLimit = 24;
    renderContent();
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
    renderContent();
  }

  async function loadTags(name) {
    if (!name) return;
    state.selected = name;
    state.tags = null;
    state.tagsError = "";
    state.tagsLoading = true;
    state.tagLimit = 24;
    renderContent();
    try {
      const data = await api(`/api/ollama/library/${encodeURIComponent(name)}`);
      if (state.selected !== name) return;
      state.tags = Array.isArray(data && data.tags) ? data.tags : [];
    } catch (error) {
      if (state.selected !== name) return;
      state.tagsError = error && error.message ? error.message : "Could not load tags.";
    }
    if (state.selected !== name) return;
    state.tagsLoading = false;
    renderContent();
  }

  function toggleTags(name) {
    if (!name) return;
    if (state.selected === name) {
      state.selected = null;
      state.tags = null;
      state.tagsError = "";
      state.tagsLoading = false;
      renderContent();
      return;
    }
    void loadTags(name);
  }

  async function pullModel(tag) {
    const model = String(tag || "").trim();
    if (!model || state.pulling.has(model)) return;
    state.pulling.add(model);
    renderContent();
    try {
      const result = await api("/api/ollama/pulls", { method: "POST", body: { model } });
      if (result && result.reused) toast(`"${model}" is already being pulled.`, "info");
      else toast(`Pull started for "${model}". Progress shows on the card.`, "success");
      await loadPulls();
    } catch (error) {
      toast(error && error.message ? error.message : "Could not start the pull.", "error");
    }
    state.pulling.delete(model);
    renderContent();
    schedulePullPoll();
  }

  // -------------------------------------------------------------------------
  // Delete actions
  // -------------------------------------------------------------------------

  async function deleteFile(button) {
    const key = button.dataset.key || "";
    const name = button.dataset.name || "this file";
    const size = Number(button.dataset.size) || 0;
    if (!key || state.deleting.has(key)) return;
    const ok = window.confirm(`Delete "${name}"?\n\nThis removes ${formatBytes(size)} from disk. This cannot be undone.`);
    if (!ok) return;
    state.deleting.add(key);
    renderContent();
    try {
      const result = await api("/api/library/files", { method: "DELETE", body: { key } });
      toast(`Deleted "${result.name || name}" and freed ${formatBytes(result.freedBytes || size)}.`, "success");
      state.deleting.delete(key);
      await loadLocal({ silent: true });
    } catch (error) {
      state.deleting.delete(key);
      renderContent();
      toast(error && error.message ? error.message : "Could not delete the file.", "error");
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
    renderContent();
    try {
      await api("/api/ollama/models", { method: "DELETE", body: { name } });
      toast(`Deleted Ollama model "${name}".`, "success");
      state.deleting.delete(marker);
      await loadLocal({ silent: true });
    } catch (error) {
      state.deleting.delete(marker);
      renderContent();
      toast(error && error.message ? error.message : "Could not delete the Ollama model.", "error");
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  root.addEventListener("click", (event) => {
    const tabButton = event.target instanceof Element ? event.target.closest("[data-lib-tab]") : null;
    if (tabButton) {
      switchTab(tabButton.dataset.libTab || "local");
      focusActiveTab();
      return;
    }
    const button = event.target instanceof Element ? event.target.closest("[data-lib-action]") : null;
    if (!button) return;
    const action = button.dataset.libAction || "";
    if (action === "goto-library") {
      event.preventDefault();
      switchTab("library");
    } else if (action === "refresh-local") void loadLocal();
    else if (action === "refresh-library") void loadOllama();
    else if (action === "detect") void loadDetect();
    else if (action === "use-detected") void useDetectedFolder(button);
    else if (action === "delete-file") void deleteFile(button);
    else if (action === "delete-ollama") void deleteOllama(button);
    else if (action === "toggle-tags") toggleTags(button.dataset.name || "");
    else if (action === "reload-tags") void loadTags(button.dataset.name || state.selected || "");
    else if (action === "close-tags") {
      state.selected = null;
      state.tags = null;
      state.tagsError = "";
      state.tagsLoading = false;
      renderContent();
    } else if (action === "pull") void pullModel(button.dataset.model || "");
    else if (action === "more-library") {
      state.libraryLimit += 48;
      renderContent();
      const next = root.querySelector('[data-lib-action="more-library"]')
        || root.querySelector('.lib-ollama-lib-card:last-child [data-lib-action="toggle-tags"]')
        || root.querySelector("#lib-ollama-results");
      if (next instanceof HTMLElement) next.focus();
    } else if (action === "more-tags") {
      state.tagLimit += 24;
      renderContent();
      const next = root.querySelector('[data-lib-action="more-tags"]')
        || root.querySelector('.lib-tags-panel [data-lib-action="close-tags"]')
        || root.querySelector(".lib-tags-panel");
      if (next instanceof HTMLElement) next.focus();
    } else if (action === "clear-filters") {
      state.capability = "";
      state.installedOnly = false;
      state.libraryLimit = 48;
      renderContent();
    } else if (action === "clear-search") {
      state.query = "";
      void loadOllama();
    }
  });

  root.addEventListener("keydown", (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-lib-tab]") : null;
    if (!target) return;
    let nextIndex = TABS.findIndex((tab) => tab.id === state.tab);
    if (nextIndex < 0) nextIndex = 0;
    if (event.key === "ArrowRight") nextIndex = (nextIndex + 1) % TABS.length;
    else if (event.key === "ArrowLeft") nextIndex = (nextIndex - 1 + TABS.length) % TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = TABS.length - 1;
    else return;
    event.preventDefault();
    switchTab(TABS[nextIndex].id);
    focusActiveTab();
  });

  root.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.id !== "lib-ollama-form") return;
    event.preventDefault();
    const input = root.querySelector("#lib-ollama-query");
    state.query = input instanceof HTMLInputElement ? input.value.trim() : "";
    void loadOllama();
  });

  root.addEventListener("input", (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === "lib-ollama-query") {
      // Keep the typed text across progress refreshes without starting a lookup.
      state.query = target.value;
    }
  });

  root.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
    if (target.id === "lib-ollama-sort") {
      state.sort = target.value === "newest" ? "newest" : "popular";
      const input = root.querySelector("#lib-ollama-query");
      state.query = input instanceof HTMLInputElement ? input.value.trim() : state.query.trim();
      void loadOllama();
    } else if (target.id === "lib-ollama-capability") {
      state.capability = target.value || "";
      state.libraryLimit = 48;
      renderContent();
    } else if (target.id === "lib-ollama-installed") {
      state.installedOnly = target.checked;
      state.libraryLimit = 48;
      renderContent();
    }
  });

  registerPanel("library", {
    onShow: () => {
      void loadLocal({ silent: true });
      if (state.tab === "library" || state.tab === "ollama") {
        if (state.tab === "library" && !state.ollamaLoaded && !state.ollamaLoading) void loadOllama();
        void loadPulls();
      }
    },
  });

  render();
  await loadLocal({ silent: true });
  if (state.tab === "library") void loadPulls();
}
