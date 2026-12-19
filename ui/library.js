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
    <div class="panel-head">
      <div>
        <h2>Library</h2>
        <p>See every model on this computer, how much space it uses, and free space on each model disk. Detect models in the default provider folders, delete models you no longer need, and browse the online Ollama library to pull new models.</p>
      </div>
    </div>
    <div class="lib-tabs-wrap">
      <div class="lib-tabs" id="lib-tabs" role="tablist" aria-label="Library view"></div>
    </div>
    <div id="lib-content" class="lib-content"></div>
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
      return `<button type="button" class="lib-tab${active ? " is-active" : ""}" role="tab" aria-selected="${active ? "true" : "false"}" data-lib-tab="${tab.id}">${escapeHtml(tab.label)}${countHtml}</button>`;
    }).join("");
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
      const badges = [
        folder.persistent ? "" : `<span class="badge badge-warn">temporary</span>`,
        folder.exists ? "" : `<span class="badge badge-muted">no folder yet</span>`,
      ].filter(Boolean).join(" ");
      const free = folder.totalGB > 0
        ? `${escapeHtml(formatGB(folder.freeGB))} free of ${escapeHtml(formatGB(folder.totalGB))} on this disk`
        : "Disk space unknown";
      return `
        <article class="card lib-folder-card">
          <header class="card-head">
            <h3>${escapeHtml(folder.label)}</h3>
            <div class="lib-badges">${badges}</div>
          </header>
          <div class="lib-folder-stat">${escapeHtml(formatBytes(folder.totalBytes))} <span class="muted small">in ${plural(folder.fileCount, "file")}</span></div>
          <p class="muted small">${escapeHtml(free)}</p>
          <code class="path-value lib-card-path">${escapeHtml(folder.hostPath || folder.path)}</code>
        </article>`;
    }).join("");
  }

  function statsCard() {
    const totals = state.snapshot.totals || {};
    return `
      <article class="card lib-stat-card">
        <div class="muted small lib-overline">Model space used</div>
        <div class="lib-stat-value">${escapeHtml(formatBytes(totals.totalBytes || 0))}</div>
        <p class="muted small">${plural(totals.fileCount || 0, "GGUF file")} · ${plural(totals.ollamaCount || 0, "Ollama model")}</p>
        <p class="muted small">GGUF files: ${escapeHtml(formatBytes(totals.fileBytes || 0))} · Ollama: ${escapeHtml(formatBytes(totals.ollamaBytes || 0))}</p>
      </article>`;
  }

  function fileCard(file) {
    const busy = state.deleting.has(file.key);
    const displayName = file.name && file.name !== file.file ? file.name : file.file;
    const subName = file.name && file.name !== file.file ? `<div class="muted small lib-card-subname"><code>${escapeHtml(file.file)}</code></div>` : "";
    const badges = [
      `<span class="badge badge-info">${escapeHtml(providerLabel(file.provider))}</span>`,
      file.quant ? `<span class="badge badge-muted">${escapeHtml(file.quant)}</span>` : "",
      file.isMmproj ? `<span class="badge badge-manual">vision projector</span>` : "",
      file.inUse ? `<span class="badge badge-ok">in use by llama-server</span>` : "",
      file.verified === true ? `<span class="badge badge-ok">SHA-256 checked</span>` : file.sha256 ? `<span class="badge badge-warn">not checked</span>` : "",
    ].filter(Boolean).join(" ");
    const source = file.sourceRepo
      ? `<div class="muted small">From ${escapeHtml(file.sourceRepo)}${file.revision ? ` · ${escapeHtml(file.revision)}` : ""}</div>`
      : "";
    const modified = formatDate(file.modifiedAt);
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
        <code class="path-value lib-card-path" title="${escapeHtml(file.hostPath || file.path)}">${escapeHtml(file.hostPath || file.path)}</code>
        ${modified ? `<div class="muted small">${escapeHtml(modified)}</div>` : ""}
        <footer class="card-actions lib-card-actions">
          <button type="button" class="btn btn-ghost btn-small" data-lib-action="delete-file" data-key="${escapeHtml(file.key)}" data-size="${file.sizeBytes}" data-name="${escapeHtml(displayName)}" ${busy ? "disabled" : ""}>${busy ? "Deleting…" : "Delete"}</button>
        </footer>
      </article>`;
  }

  function ollamaModelCard(model) {
    const details = model.details || {};
    const busy = state.deleting.has(`ollama:${model.name}`);
    const modified = formatDate(model.modifiedAt);
    const badges = [
      details.parameterSize ? `<span class="badge badge-muted">${escapeHtml(details.parameterSize)}</span>` : "",
      details.quantizationLevel ? `<span class="badge badge-info">${escapeHtml(details.quantizationLevel)}</span>` : "",
      details.family ? `<span class="badge badge-muted">${escapeHtml(details.family)}</span>` : "",
    ].filter(Boolean).join(" ");
    return `
      <article class="card lib-ollama-model-card">
        <header class="lib-card-head">
          <div class="lib-card-title">
            <h4>${escapeHtml(model.name)}</h4>
            ${model.digest ? `<div class="muted small"><code>${escapeHtml(String(model.digest).slice(0, 12))}</code></div>` : ""}
          </div>
          <span class="lib-card-size">${escapeHtml(formatBytes(model.sizeBytes))}</span>
        </header>
        <div class="lib-badges"><span class="badge badge-info">Ollama</span> ${badges}</div>
        ${modified ? `<div class="muted small">Updated ${escapeHtml(modified)}</div>` : ""}
        <footer class="card-actions lib-card-actions">
          <button type="button" class="btn btn-ghost btn-small" data-lib-action="delete-ollama" data-name="${escapeHtml(model.name)}" data-size="${model.sizeBytes}" ${busy ? "disabled" : ""}>${busy ? "Deleting…" : "Delete"}</button>
        </footer>
      </article>`;
  }

  function ollamaUnreachableNotice(ollama) {
    return `<div class="notice notice-warn" role="status"><strong>Ollama is not reachable at <code>${escapeHtml(ollama.url || "")}</code>.</strong> ${escapeHtml(ollama.error || "Start Ollama to see its installed models here.")}</div>`;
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
      `<span class="badge badge-info">${escapeHtml(providerLabel(provider))}</span>`,
      location.configured ? `<span class="badge badge-ok">already used</span>` : "",
      location.exists === false ? `<span class="badge badge-muted">not found</span>` : "",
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
    return `
      <article class="card lib-detect-loc${location.configured ? " is-configured" : ""}">
        <header class="card-head">
          <div class="lib-card-title">
            <h4>${escapeHtml(label)}</h4>
            <div class="lib-badges">${badges}</div>
          </div>
        </header>
        <code class="path-value lib-card-path" title="${escapeHtml(location.path || "")}">${escapeHtml(location.path || "")}</code>
        <div class="lib-detect-stat">${statLine}</div>
        ${sampleHtml}
        ${note}
        ${useButton ? `<footer class="card-actions lib-card-actions">${useButton}</footer>` : ""}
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

  function detectCard(providerFilter = null) {
    const loading = state.detectLoading;
    return `
      <section class="card lib-detect-card">
        <header class="card-head">
          <div>
            <h3>Models already on this computer</h3>
            <p class="muted small">Look in the folders that Ollama, Hugging Face, ModelScope, LM Studio and Jan use by default. Nothing changes until you choose “Use this folder”.</p>
          </div>
          <button type="button" class="btn btn-primary btn-small" data-lib-action="detect" ${loading ? "disabled" : ""}>${loading ? "Checking…" : "Detect models at default locations"}</button>
        </header>
        ${state.detectionLoaded || state.detectLoading || state.detectError
          ? `<div class="lib-detect-results">${detectResultsHtml(providerFilter)}</div>`
          : `<p class="muted small lib-detect-hint">Press the button to scan the default folders.</p>`}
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
    const ggufFiles = snapshot.files || [];

    const ollamaSection = !ollama.reachable
      ? ollamaUnreachableNotice(ollama)
      : ollama.models.length === 0
        ? `<p class="muted small">Ollama is running at <code>${escapeHtml(ollama.url)}</code>, but it has no models yet. Pull one from the <strong>Ollama library</strong> tab.</p>`
        : `<div class="lib-card-grid">${ollama.models.map(ollamaModelCard).join("")}</div>`;

    const filesSection = ggufFiles.length
      ? `<div class="lib-card-grid">${ggufFiles.map(fileCard).join("")}</div>`
      : `<div class="card lib-empty-card"><p class="muted small">No GGUF files found in your provider folders yet. Use <strong>Detect models at default locations</strong> above, or browse <a href="#models">Models</a> to download one.</p></div>`;

    return `
      <div class="lib-stats-grid">
        ${statsCard()}
        ${folderCards()}
      </div>

      ${detectCard(null)}

      <section class="lib-section">
        <header class="lib-section-head">
          <div>
            <h3>Ollama models</h3>
            <p class="muted small">Models stored by your Ollama server. Deleting a model frees its space on the Ollama disk.</p>
          </div>
        </header>
        ${ollamaSection}
      </section>

      <section class="lib-section">
        <header class="lib-section-head">
          <div>
            <h3>GGUF model files</h3>
            <p class="muted small">Files in your provider folders. They work with llama.cpp, LM Studio and Jan. Deleting a file removes it from disk for good.</p>
          </div>
          <button type="button" class="btn btn-ghost btn-small" data-lib-action="refresh-local">Refresh</button>
        </header>
        ${filesSection}
      </section>`;
  }

  function providerFolderLine(folder) {
    if (!folder) return "";
    const place = folder.hostPath || folder.path;
    const free = folder.totalGB > 0
      ? `${escapeHtml(formatGB(folder.freeGB))} free of ${escapeHtml(formatGB(folder.totalGB))}`
      : "disk space unknown";
    const badges = [
      folder.persistent === false ? `<span class="badge badge-warn">temporary</span>` : "",
      folder.exists === false ? `<span class="badge badge-muted">no folder yet</span>` : "",
    ].filter(Boolean).join(" ");
    return `<p class="muted small lib-folder-line"><span>Folder:</span> <code class="path-value">${escapeHtml(place)}</code> <span>· ${free} · ${escapeHtml(formatBytes(folder.totalBytes || 0))} in ${plural(folder.fileCount || 0, "file")}</span> ${badges}</p>`;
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
        <button type="button" class="btn btn-ghost btn-small" data-lib-action="detect" ${state.detectLoading ? "disabled" : ""}>${state.detectLoading ? "Checking…" : "Detect default folders"}</button>
        <button type="button" class="btn btn-ghost btn-small" data-lib-action="refresh-local">Refresh</button>
      </div>`;

    if (provider === "ollama") {
      const ollama = state.snapshot.ollama || { reachable: false, models: [], error: "" };
      const cards = !ollama.reachable
        ? ollamaUnreachableNotice(ollama)
        : ollama.models.length === 0
          ? `<div class="card lib-empty-card"><p class="muted small">Ollama is running at <code>${escapeHtml(ollama.url)}</code>, but it has no models yet. Pull one from the <a href="#library" data-lib-action="goto-library">Ollama library</a> tab.</p></div>`
          : `<div class="lib-card-grid">${ollama.models.map(ollamaModelCard).join("")}</div>`;
      return `
        <header class="lib-tab-head">
          <div>
            <h3>${escapeHtml(label)}</h3>
            <p class="muted small">Installed models from your Ollama server${ollama.reachable ? ` at <code>${escapeHtml(ollama.url)}</code>` : ""}.</p>
          </div>
          ${actions}
        </header>
        ${state.detectionLoaded || state.detectLoading || state.detectError ? detectCard("ollama") : ""}
        ${cards}`;
    }

    const files = filesFor(provider);
    const cards = files.length
      ? `<div class="lib-card-grid">${files.map(fileCard).join("")}</div>`
      : `<div class="card lib-empty-card">
          <h4>No ${escapeHtml(label)} models yet</h4>
          <p class="muted small">${escapeHtml(PROVIDER_NOTES[provider] || "No GGUF files found in this folder.")} Use “Detect default folders” to look in the default install locations, or download a model from <a href="#models">Models</a>.</p>
          <footer class="card-actions">
            <button type="button" class="btn btn-primary btn-small" data-lib-action="detect" ${state.detectLoading ? "disabled" : ""}>${state.detectLoading ? "Checking…" : "Detect default folders"}</button>
            <a class="btn btn-ghost btn-small" href="#models">Browse Models</a>
          </footer>
        </div>`;
    return `
      <header class="lib-tab-head">
        <div>
          <h3>${escapeHtml(label)}</h3>
          <p class="muted small">${escapeHtml(PROVIDER_NOTES[provider] || "")}</p>
          ${providerFolderLine(folder)}
        </div>
        ${actions}
      </header>
      ${state.detectionLoaded || state.detectLoading || state.detectError ? detectCard(provider) : ""}
      ${cards}`;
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
        <div class="lib-pull-text muted small">${escapeHtml(label)}</div>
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
        const key = raw.toLowerCase();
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
    const cards = tags.map((tag) => {
      const installed = isTagInstalled(tag.tag);
      const pullingNow = state.pulling.has(tag.tag) || isPullRunningForTag(tag.tag);
      const sizeText = tag.sizeLabel ? tag.sizeLabel : tag.sizeBytes ? formatBytes(tag.sizeBytes) : "Size unknown";
      const meta = [
        sizeText,
        tag.context ? `${tag.context}` : "",
        tag.digest ? tag.digest : "",
      ].filter(Boolean).map((part) => escapeHtml(part)).join(" · ");
      return `
        <article class="card lib-tag-card${installed ? " is-installed" : ""}">
          <header class="lib-card-head">
            <code class="lib-tag-name">${escapeHtml(tag.tag)}</code>
            ${installed ? `<span class="badge badge-ok">installed</span>` : ""}
          </header>
          <div class="muted small lib-tag-meta">${meta}</div>
          <div class="lib-pull-slot" data-pull-tag="${escapeHtml(tag.tag)}">${pullSlotHtml(tagPullList(tag.tag))}</div>
          <footer class="card-actions lib-card-actions">
            <button type="button" class="btn btn-primary btn-small" data-lib-action="pull" data-model="${escapeHtml(tag.tag)}" ${pullingNow ? "disabled" : ""}>${pullingNow ? "Pulling…" : installed ? "Pull again" : "Pull"}</button>
          </footer>
        </article>`;
    }).join("");
    return `<div class="lib-tags-grid">${cards}</div>`;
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
      const key = String(item || "").trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      featureValues.push(item);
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
          <h4><a href="${escapeHtml(pageUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(model.name)} <span aria-hidden="true">↗</span></a></h4>
          <div class="lib-badges">
            ${installed ? `<span class="badge badge-ok">installed</span>` : ""}
          </div>
        </header>
        <p class="lib-ollama-desc muted small">${escapeHtml(model.description || "No description on ollama.com.")}</p>
        ${featureBadges ? `<div class="lib-badges lib-ollama-features">${featureBadges}</div>` : ""}
        <p class="muted small lib-ollama-meta">${escapeHtml(metaParts.length ? metaParts.join(" · ") : "Pulls unknown")}</p>
        ${shownSizes ? `<div class="lib-badges lib-ollama-sizes">${shownSizes}${moreSizes}</div>` : ""}
        <div class="lib-pull-slot" data-pull-model="${escapeHtml(model.name)}">${pullSlotHtml(modelPullList(model.name), { showName: true })}</div>
        <footer class="card-actions lib-card-actions">
          <button type="button" class="btn btn-primary btn-small" data-lib-action="pull" data-model="${escapeHtml(latestTag)}" ${latestPulling ? "disabled" : ""}>${latestPulling ? "Pulling…" : installed ? "Pull latest" : "Pull"}</button>
          <button type="button" class="btn btn-ghost btn-small" data-lib-action="toggle-tags" data-name="${escapeHtml(model.name)}" aria-expanded="${open ? "true" : "false"}">${open ? "Hide tags" : "View tags"}</button>
        </footer>
        ${open ? `
          <div class="lib-tags-panel" data-tags-for="${escapeHtml(model.name)}">
            <header class="lib-tags-head">
              <div>
                <h5>Tags for ${escapeHtml(model.name)}</h5>
                <p class="muted small">Pick a size that fits your disk and memory, then pull it through Ollama. Progress shows on the card.</p>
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
      resultsHtml = `
        <div class="empty-state">
          <h2>No models found</h2>
          <p>${state.query ? `Nothing matched “${escapeHtml(state.query)}” on ollama.com. Try a shorter search.` : "No models came back from ollama.com. Press Browse to try again."}</p>
        </div>`;
    } else if (filtered.length === 0) {
      resultsHtml = `
        <div class="notice notice-info" role="status">
          <strong>No models match these filters.</strong> ${plural(results.length, "model")} loaded from ollama.com. Clear the capability filter or turn off “Installed only”.
          <div class="notice-actions"><button type="button" class="btn btn-small" data-lib-action="clear-filters">Clear filters</button></div>
        </div>`;
    } else {
      const scope = state.query ? `for “${escapeHtml(state.query)}”` : "in the Ollama library";
      const filteredNote = filtered.length !== results.length ? ` · ${filtered.length} shown` : "";
      resultsHtml = `
        <p class="muted small lib-result-count">${plural(results.length, "model")} ${scope}${filteredNote}</p>
        <div class="lib-ollama-lib-grid">${filtered.map(libraryCard).join("")}</div>`;
    }

    return `
      <section class="card hf-search-card lib-ollama-search">
        <form id="lib-ollama-form" class="hf-search-row" novalidate>
          <input type="search" id="lib-ollama-query" name="q" placeholder="Search the Ollama library, or leave empty to browse" autocomplete="off" spellcheck="false" maxlength="100" aria-label="Search the Ollama library" value="${escapeHtml(state.query)}">
          <select id="lib-ollama-sort" class="hf-sort-select" aria-label="Sort Ollama models">
            <option value="popular" ${state.sort === "popular" ? "selected" : ""}>Most popular</option>
            <option value="newest" ${state.sort === "newest" ? "selected" : ""}>Newest</option>
          </select>
          <select id="lib-ollama-capability" class="hf-sort-select" aria-label="Filter by capability">${capabilityOptions}</select>
          <label class="switch lib-installed-toggle"><input type="checkbox" id="lib-ollama-installed" ${state.installedOnly ? "checked" : ""}><span>Installed only</span></label>
          <button type="submit" class="btn btn-primary" id="lib-ollama-search-btn" ${state.ollamaLoading ? "disabled" : ""}>${state.ollamaLoading ? "Loading…" : state.query ? "Search" : "Browse"}</button>
        </form>
        <p class="muted small">Public pages on ollama.com. Pulls go through your Ollama server. Pull progress shows on each model card and its tags.</p>
      </section>
      <div id="lib-ollama-results" class="lib-ollama-results">${resultsHtml}</div>`;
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
    else if (action === "clear-filters") {
      state.capability = "";
      state.installedOnly = false;
      renderContent();
    }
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
      renderContent();
    } else if (target.id === "lib-ollama-installed") {
      state.installedOnly = target.checked;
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
