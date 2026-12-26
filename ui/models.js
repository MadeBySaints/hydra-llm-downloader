// Models panel: Hugging Face, ModelScope and Ollama library browser with
// feature-aware cards, PC-fit filters, sorting, quick downloads and inline
// download / pull progress bars on the cards themselves.

const FEATURE_LABELS = {
  tools: "Tools",
  vision: "Vision",
  reasoning: "Reasoning",
  code: "Code",
  embeddings: "Embeddings",
  audio: "Audio",
};
const FEATURE_ORDER = ["tools", "vision", "reasoning", "code", "embeddings", "audio"];
const ACTIVE_JOB_STATUSES = new Set(["queued", "running", "paused"]);
// Names, tags and descriptions that mark uncensored or abliterated models.
const UNCENSORED_PATTERN =
  /\buncensored\b|abliterat|\bdecensored\b|\bheretic\b|\bdolphin\b|\bunaligned\b|\bno[- ]?refusals?\b/i;

const ICONS = {
  search: `<svg class="mm-icon" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="7" cy="7" r="4.5"/><path d="m10.4 10.4 3.6 3.6"/></svg>`,
  external: `<svg class="mm-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/></svg>`,
  refresh: `<svg class="mm-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3"/></svg>`,
  lock: `<svg class="mm-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5.5a2.5 2.5 0 0 1 5 0V7"/></svg>`,
  chevron: `<svg class="mm-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m4 6 4 4 4-4"/></svg>`,
  arrowLeft: `<svg class="mm-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M13 8H3M7 4 3 8l4 4"/></svg>`,
  alert: `<svg class="mm-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 2 14 13H2L8 2Z"/><path d="M8 6v3.5M8 11.3h.01"/></svg>`,
  box: `<svg class="mm-icon" viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 1.8 14 5v6L8 14.2 2 11V5l6-3.2ZM2 5l6 3.2L14 5M8 8.2v6"/></svg>`,
  filter: `<svg class="mm-icon" viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2.5 3h11l-4.2 5v4l-2.6 1v-5L2.5 3Z"/></svg>`,
};

const FEATURE_ICONS = {
  tools: `<svg class="mm-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M14.5 3.5a4 4 0 0 0-5.6 5.6L3 15l2 2 5.9-5.9a4 4 0 0 0 5.6-5.6l-2.3 2.3-2-2 2.3-2.3Z"/></svg>`,
  vision: `<svg class="mm-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2.1"/></svg>`,
  reasoning: `<svg class="mm-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5.5 11.5h5M6.5 14h3M8 1.5a4.5 4.5 0 0 0-2.8 8 2 2 0 0 1 .8 1.6v.4h4v-.4a2 2 0 0 1 .8-1.6A4.5 4.5 0 0 0 8 1.5Z"/></svg>`,
  code: `<svg class="mm-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5.5 4 1.5 8l4 4M10.5 4l4 4-4 4"/></svg>`,
  embeddings: `<svg class="mm-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z"/></svg>`,
  audio: `<svg class="mm-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2 6v4M4.5 3.5v9M7 5v6M9.5 2.5v11M12 5v6M14.5 6.5v3"/></svg>`,
};

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, formatMBps, formatNumber } = hydra;

  const PROVIDERS = {
    huggingface: {
      id: "huggingface",
      label: "Hugging Face",
      site: "huggingface.co",
      placeholder: "Search Hugging Face models, or leave empty to browse",
      tokenPlaceholder: "hf_...",
      tokenHint: "only needed for gated models",
      tokenSummary:
        "Only needed for gated models. Accept the model licence on huggingface.co first. The token is stored in your local Hydra config and is never shown in full again.",
      gatedNotice: (configured) =>
        configured
          ? ""
          : `<div class="notice notice-warn"><strong>This model is gated.</strong> Accept its licence on huggingface.co, then save a Hugging Face access token in the toolbar above. Without a token the download is refused.</div>`,
      searchPath: "/api/huggingface/search",
      modelPath: "/api/huggingface/model",
      downloadsPath: "/api/huggingface/downloads",
      tokenPath: "/api/providers/huggingface/token",
      hasToken: true,
      supportsGguf: true,
      defaultSort: "downloads",
      sortOptions: [
        ["downloads", "Most downloads"],
        ["trending", "Trending"],
        ["likes", "Most likes"],
        ["recent", "Recently updated"],
        ["smallest", "Smallest fit"],
        ["largest", "Largest fit"],
        ["name", "Name (A–Z)"],
      ],
    },
    modelscope: {
      id: "modelscope",
      label: "ModelScope",
      site: "modelscope.cn",
      placeholder: "Search ModelScope models, or leave empty to browse",
      tokenPlaceholder: "ModelScope access token",
      tokenHint: "only needed for private models",
      tokenSummary:
        "Only needed for private or restricted models. Create an access token in your ModelScope account settings first. The token is stored in your local Hydra config and is never shown in full again.",
      gatedNotice: (configured) =>
        configured
          ? ""
          : `<div class="notice notice-warn"><strong>This model needs access.</strong> Make sure your ModelScope account can access it, then save a ModelScope access token in the toolbar above. Without a token the download may be refused.</div>`,
      searchPath: "/api/modelscope/search",
      modelPath: "/api/modelscope/model",
      downloadsPath: "/api/modelscope/downloads",
      tokenPath: "/api/providers/modelscope/token",
      hasToken: true,
      supportsGguf: true,
      defaultSort: "downloads",
      sortOptions: [
        ["downloads", "Most downloads"],
        ["likes", "Most likes"],
        ["recent", "Recently updated"],
        ["smallest", "Smallest fit"],
        ["largest", "Largest fit"],
        ["name", "Name (A–Z)"],
      ],
    },
    ollama: {
      id: "ollama",
      label: "Ollama library",
      site: "ollama.com",
      placeholder: "Search the Ollama library, or leave empty to browse",
      hasToken: false,
      supportsGguf: false,
      defaultSort: "popular",
      sortOptions: [
        ["popular", "Most popular"],
        ["newest", "Newest"],
        ["name", "Name (A–Z)"],
      ],
    },
  };

  function emptyToken() {
    return { loaded: false, configured: false, masked: null, error: "" };
  }

  const state = {
    provider: "huggingface",
    query: "",
    ggufOnly: true,
    sorts: { huggingface: "downloads", modelscope: "downloads", ollama: "popular" },
    results: null,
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
    detailQuery: "",
    detailLimit: 80,
    selected: new Set(),
    priority: false,
    submitting: false,
    queueing: new Set(),
    tokens: { huggingface: emptyToken(), modelscope: emptyToken() },
    // Machine fit + filters
    machine: null,
    machineLoading: true,
    machineError: "",
    features: new Set(),
    fitsOnly: true,
    uncensoredOnly: false,
    // Downloads on cards
    downloads: [],
    // Ollama library state
    installedOllama: new Set(),
    selectedOllama: "",
    ollamaTags: [],
    ollamaTagsLoading: false,
    ollamaTagsError: "",
    pulling: new Set(),
    pulls: [],
  };

  function providerInfo() {
    return PROVIDERS[state.provider];
  }

  function currentSort() {
    const info = providerInfo();
    const sort = state.sorts[state.provider];
    return info.sortOptions.some(([value]) => value === sort) ? sort : info.defaultSort;
  }

  function token() {
    return state.tokens[state.provider] || emptyToken();
  }

  root.innerHTML = `
    <div class="panel-head mm-browser-head">
      <div class="mm-browser-headline">
        <span class="eyebrow">Browse libraries</span>
        <h2>Find a model</h2>
        <p>Search Hugging Face, ModelScope and the Ollama library. Downloads stay in your own library. Online APIs live in <a href="#online">Online</a>.</p>
      </div>
      <div class="hf-provider-switch" id="hf-provider-switch" role="tablist" aria-label="Model source">
        <button type="button" class="hf-provider-btn is-active" id="hf-provider-tab-huggingface" role="tab" aria-selected="true" aria-controls="hf-view" tabindex="0" data-provider="huggingface"><span class="mm-source-dot mm-source-huggingface" aria-hidden="true"></span>Hugging Face</button>
        <button type="button" class="hf-provider-btn" id="hf-provider-tab-modelscope" role="tab" aria-selected="false" aria-controls="hf-view" tabindex="-1" data-provider="modelscope"><span class="mm-source-dot mm-source-modelscope" aria-hidden="true"></span>ModelScope</button>
        <button type="button" class="hf-provider-btn" id="hf-provider-tab-ollama" role="tab" aria-selected="false" aria-controls="hf-view" tabindex="-1" data-provider="ollama"><span class="mm-source-dot mm-source-ollama" aria-hidden="true"></span>Ollama library</button>
      </div>
    </div>
    <section class="card hf-search-card mm-toolbar-card" aria-label="Search and filter models">
      <form id="hf-search-form" class="hf-search-row" novalidate>
        <div class="mm-search-field">
          ${ICONS.search}
          <input type="search" id="hf-query" name="q" placeholder="Search Hugging Face models, or leave empty to browse" autocomplete="off" spellcheck="false" maxlength="200" aria-label="Search models">
        </div>
        <div class="mm-sort-field">
          <label class="mm-sort-label" for="hf-sort">Sort</label>
          <select id="hf-sort" class="hf-sort-select" aria-label="Sort models"></select>
        </div>
        <button type="submit" class="btn btn-primary mm-search-btn" id="hf-search-btn">Browse</button>
      </form>
      <div id="mm-filter-area" class="mm-filter-area"></div>
      <div class="mm-toolbar-foot">
        <p class="muted small hf-lookup-note" id="hf-lookup-note"></p>
        <details class="hf-token-details" id="hf-token-details">
          <summary>${ICONS.lock}<span id="hf-token-label">Hugging Face token</span><span class="muted small" id="hf-token-hint">only needed for gated models</span>${ICONS.chevron}</summary>
          <div id="hf-token-area" class="hf-token-area"></div>
        </details>
      </div>
    </section>
    <div id="hf-view" class="hf-view" role="tabpanel" aria-labelledby="hf-provider-tab-huggingface"></div>
  `;

  const providerSwitch = root.querySelector("#hf-provider-switch");
  const form = root.querySelector("#hf-search-form");
  const qInput = root.querySelector("#hf-query");
  const searchBtn = root.querySelector("#hf-search-btn");
  const sortSelect = root.querySelector("#hf-sort");
  const lookupNote = root.querySelector("#hf-lookup-note");
  const filterArea = root.querySelector("#mm-filter-area");
  const view = root.querySelector("#hf-view");
  const tokenDetails = root.querySelector("#hf-token-details");
  const tokenLabel = root.querySelector("#hf-token-label");
  const tokenHint = root.querySelector("#hf-token-hint");
  const tokenArea = root.querySelector("#hf-token-area");

  // -------------------------------------------------------------------------
  // Small helpers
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

  function encodeRepoSegments(repo) {
    return String(repo)
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
  }

  function safeHttpUrl(value) {
    if (typeof value !== "string" || !value.trim()) return "";
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
    } catch {
      return "";
    }
  }

  function pageUrlFor(model, provider = state.provider) {
    const direct = safeHttpUrl(model && model.url);
    if (direct) return direct;
    const listed = safeHttpUrl(model && model.pageUrl);
    if (listed) return listed;
    if (provider === "huggingface") {
      const id = model && typeof model.repo === "string" ? model.repo : model && model.id;
      return id ? `https://huggingface.co/${encodeRepoSegments(id)}` : "";
    }
    if (provider === "modelscope") {
      const id = model && typeof model.repo === "string" ? model.repo : model && model.id;
      return id ? `https://modelscope.cn/models/${encodeRepoSegments(id)}` : "";
    }
    if (provider === "ollama") {
      const name = model && model.name ? model.name : "";
      return name ? `https://ollama.com/library/${encodeURIComponent(name)}` : "";
    }
    return "";
  }

  function normalizeFeatureKey(value) {
    const key = String(value || "").trim().toLowerCase();
    const map = {
      tools: "tools",
      tool: "tools",
      "tool calling": "tools",
      "tool-use": "tools",
      "function calling": "tools",
      vision: "vision",
      multimodal: "vision",
      "image-text-to-text": "vision",
      reasoning: "reasoning",
      thinking: "reasoning",
      embed: "embeddings",
      embedding: "embeddings",
      embeddings: "embeddings",
      audio: "audio",
      speech: "audio",
      code: "code",
      coding: "code",
    };
    return map[key] || "";
  }

  function deriveFallbackFeatures(model) {
    if (!model) return [];
    const parts = [
      ...(Array.isArray(model.capabilities) ? model.capabilities : []),
      ...(Array.isArray(model.tags) ? model.tags : []),
      model.pipelineTag || "",
      model.pipeline_tag || "",
      model.id || "",
      model.name || "",
    ].map((value) => String(value || "").toLowerCase());
    const caps = parts.join(" ");
    const keys = [];
    if (/tool|function.call|\bagent\b/.test(caps)) keys.push("tools");
    if (/vision|image-text|multimodal|mmproj|llava|(?:^|[\s/_-])vl(?:$|[\s/_-])/.test(caps)) keys.push("vision");
    if (/reason|think|deepseek-r1|\br1\b|qwq|\bo[134]\b|magistral/.test(caps)) keys.push("reasoning");
    if (/embed|bge|gte\b|sentence-transformers|feature-extraction/.test(caps)) keys.push("embeddings");
    if (/audio|speech|whisper|\btts\b/.test(caps)) keys.push("audio");
    if (/cod(?:er|e|ing)|starcoder/.test(caps)) keys.push("code");
    return keys;
  }

  function featureList(model) {
    const rawKeys = Array.isArray(model && model.features)
      ? model.features.map(normalizeFeatureKey).filter(Boolean)
      : [];
    const keys = rawKeys.length > 0 ? rawKeys : deriveFallbackFeatures(model);
    return FEATURE_ORDER.filter((key) => keys.includes(key));
  }

  function isUncensoredModel(model) {
    if (!model) return false;
    const parts = [
      model.id || "",
      model.name || "",
      model.description || "",
      model.pipelineTag || "",
      ...(Array.isArray(model.tags) ? model.tags : []),
      ...(Array.isArray(model.capabilities) ? model.capabilities : []),
    ];
    return UNCENSORED_PATTERN.test(parts.join(" "));
  }

  function featuresHtml(model) {
    const keys = featureList(model);
    if (!keys.length) return "";
    return `<div class="mm-features" aria-label="Model features">${keys
      .map((key) => `<span class="badge mm-feature-badge mm-feature-${key}">${FEATURE_ICONS[key] || ""}${escapeHtml(FEATURE_LABELS[key])}</span>`)
      .join("")}</div>`;
  }

  function specItems(model) {
    const items = [];
    const params = Number(model && model.paramsB);
    if (Number.isFinite(params) && params > 0) items.push({ label: "Parameters", short: "Params", value: `${params}B` });
    const size = Number(model && model.estimatedSizeBytes);
    if (Number.isFinite(size) && size > 0) items.push({ label: "Q4 download size", short: "Q4 size", value: `~${formatBytes(size)}` });
    const context = Number(model && model.contextLength);
    if (Number.isFinite(context) && context > 0) items.push({ label: "Context window", short: "Context", value: `${formatNumber(context)} tokens` });
    return items;
  }

  function specsHtml(model, extraClass = "") {
    const items = specItems(model);
    if (!items.length) return "";
    return `<dl class="mm-facts ${extraClass}">${items
      .map((item) => `<div class="mm-fact" title="${escapeHtml(item.label)}"><dt>${escapeHtml(item.short)}</dt><dd>${escapeHtml(item.value)}</dd></div>`)
      .join("")}</dl>`;
  }

  // -------------------------------------------------------------------------
  // Machine compatibility
  // -------------------------------------------------------------------------

  /** null = unknown (no size data or no machine data), true = fits, false = may not fit. */
  function fitsPc(model) {
    const size = Number(model && model.estimatedSizeBytes);
    if (!(size > 0) || !state.machine) return null;
    const need = size * 1.1;
    const memoryGB = Number(state.machine.usableMemoryGB) || 0;
    const freeDiskGB = Number(state.machine.freeDiskGB) || 0;
    if (memoryGB > 0 && need > memoryGB * 1024 ** 3) return false;
    if (freeDiskGB > 0 && need > freeDiskGB * 1024 ** 3) return false;
    return true;
  }

  function fitBadge(model) {
    const fit = fitsPc(model);
    if (fit === null) return "";
    return fit
      ? `<span class="badge badge-ok mm-fit-badge"><span class="mm-dot" aria-hidden="true"></span>Fits this PC</span>`
      : `<span class="badge badge-warn mm-fit-badge"><span class="mm-dot" aria-hidden="true"></span>May not fit</span>`;
  }

  function machineText() {
    if (state.machineLoading && !state.machine) return "Checking this PC…";
    if (!state.machine) return state.machineError ? "PC specs unknown" : "";
    const machine = state.machine;
    const memory = `${machine.usableMemoryGB} GB ${machine.memorySource === "gpu" ? "VRAM" : "RAM"}`;
    const free = Number(machine.freeDiskGB) > 0 ? ` · ${formatBytes(Number(machine.freeDiskGB) * 1024 ** 3)} free disk` : "";
    return `${memory}${free}`;
  }

  function machineTitle() {
    if (state.machine && state.machine.memoryLabel) {
      const free = Number(state.machine.freeDiskGB) > 0 ? ` · ${formatBytes(Number(state.machine.freeDiskGB) * 1024 ** 3)} free disk` : "";
      return `${state.machine.memoryLabel}${free}`;
    }
    return state.machineError || "Machine specs used for the Fits this PC filter.";
  }

  async function loadMachine() {
    state.machineLoading = true;
    renderFilters();
    try {
      state.machine = await api("/api/models/machine");
      state.machineError = "";
    } catch (error) {
      state.machine = null;
      state.machineError = error && error.message ? error.message : "Could not read this PC.";
    }
    state.machineLoading = false;
    renderFilters();
    renderView();
  }

  // -------------------------------------------------------------------------
  // Filters and sorting
  // -------------------------------------------------------------------------

  function renderFilters() {
    const info = providerInfo();
    const parts = [];
    const hasMachine = Boolean(state.machine);
    const machineDot = hasMachine && state.machine.memorySource === "gpu" ? "mm-dot-info" : "mm-dot-muted";
    parts.push(`<div class="mm-filter-row">`);
    parts.push(`<div class="mm-toggles">`);
    parts.push(
      `<label class="switch mm-fit-toggle" title="Show models whose estimated Q4 size fits this PC's memory and free disk. Models with no size estimate stay visible."><input type="checkbox" id="mm-fits" ${state.fitsOnly ? "checked" : ""}><span>Fits this PC</span></label>`,
    );
    if (info.supportsGguf) {
      parts.push(
        `<label class="switch mm-gguf-toggle" title="Show GGUF files only. Other model formats stay hidden."><input type="checkbox" id="hf-gguf" ${state.ggufOnly ? "checked" : ""}><span>GGUF only</span></label>`,
      );
    }
    parts.push(
      `<label class="switch mm-uncensored-toggle" title="Show only uncensored or abliterated models. Hydra checks the model name, tags and description for words like uncensored, abliterated, decensored, heretic, dolphin and unaligned."><input type="checkbox" id="mm-uncensored" ${state.uncensoredOnly ? "checked" : ""}><span>Uncensored only</span></label>`,
    );
    parts.push(`</div>`);
    parts.push(`<span class="mm-machine" id="mm-machine" title="${escapeHtml(machineTitle())}"><span class="mm-dot ${machineDot}" aria-hidden="true"></span><span>${escapeHtml(machineText())}</span></span>`);
    parts.push(`</div>`);
    parts.push(`<div class="mm-feature-row" role="group" aria-label="Filter by feature" title="Models must support every selected feature.">`);
    parts.push(`<span class="mm-filter-label">Features${state.features.size > 0 ? `<span class="mm-filter-count">${state.features.size}</span>` : ""}</span>`);
    parts.push(
      `<button type="button" class="mm-chip ${state.features.size === 0 ? "is-active" : ""}" data-mm-feature="" aria-pressed="${state.features.size === 0 ? "true" : "false"}">All</button>`,
    );
    for (const key of FEATURE_ORDER) {
      const active = state.features.has(key);
      parts.push(
        `<button type="button" class="mm-chip ${active ? "is-active" : ""}" data-mm-feature="${key}" aria-pressed="${active ? "true" : "false"}">${escapeHtml(FEATURE_LABELS[key])}</button>`,
      );
    }
    parts.push(`</div>`);
    filterArea.innerHTML = parts.join("");
  }

  function visibleResults() {
    const list = Array.isArray(state.results) ? state.results.slice() : [];
    const filtered = list.filter((model) => {
      if (state.fitsOnly && fitsPc(model) === false) return false;
      if (state.uncensoredOnly && !isUncensoredModel(model)) return false;
      if (state.features.size > 0) {
        const keys = featureList(model);
        for (const key of state.features) {
          if (!keys.includes(key)) return false;
        }
      }
      return true;
    });
    return sortResults(filtered);
  }

  function displayName(model) {
    return String((model && (model.id || model.name)) || "");
  }

  function sortResults(list) {
    const sort = currentSort();
    const provider = state.provider;
    // Hugging Face and Ollama sort server-side for their native orders so
    // pagination stays correct. Other sorts happen on the loaded cards.
    if (provider === "huggingface" && ["downloads", "trending", "likes", "recent"].includes(sort)) return list;
    if (provider === "ollama" && ["popular", "newest"].includes(sort)) return list;

    const nameCompare = (a, b) => displayName(a).localeCompare(displayName(b), undefined, { sensitivity: "base" });
    const sizeOf = (model) => {
      const value = Number(model && model.estimatedSizeBytes);
      return Number.isFinite(value) && value > 0 ? value : null;
    };

    if (sort === "name") return list.sort(nameCompare);
    if (sort === "downloads" || sort === "popular") {
      return list.sort((a, b) => {
        if (provider === "ollama") {
          const pa = Number.isFinite(Number(a.pulls)) ? Number(a.pulls) : -1;
          const pb = Number.isFinite(Number(b.pulls)) ? Number(b.pulls) : -1;
          if (pb !== pa) return pb - pa;
          return nameCompare(a, b);
        }
        return (Number(b.downloads) || 0) - (Number(a.downloads) || 0) || nameCompare(a, b);
      });
    }
    if (sort === "likes") {
      return list.sort((a, b) => (Number(b.likes) || 0) - (Number(a.likes) || 0) || nameCompare(a, b));
    }
    if (sort === "recent") {
      return list.sort((a, b) => String(b.lastModified || "").localeCompare(String(a.lastModified || "")) || nameCompare(a, b));
    }
    if (sort === "smallest" || sort === "largest") {
      return list.sort((a, b) => {
        const sa = sizeOf(a);
        const sb = sizeOf(b);
        if (sa === null && sb === null) return nameCompare(a, b);
        if (sa === null) return 1;
        if (sb === null) return -1;
        return sort === "smallest" ? sa - sb || nameCompare(a, b) : sb - sa || nameCompare(a, b);
      });
    }
    return list;
  }

  // -------------------------------------------------------------------------
  // Downloads on cards
  // -------------------------------------------------------------------------

  function jobsForRepo(repo) {
    return (state.downloads || []).filter((job) => job && job.model === repo);
  }

  function isActiveJob(job) {
    return Boolean(job && ACTIVE_JOB_STATUSES.has(job.status));
  }

  function downloadProgressHtml(repo) {
    const jobs = jobsForRepo(repo);
    if (jobs.length === 0) return "";
    const active = jobs.filter(isActiveJob);
    let label;
    let badgeClass;
    let fillClass = "";
    let meta = "";
    let percent = null;
    let indeterminate = false;
    let errorText = "";

    if (active.length > 0) {
      const running = active.filter((job) => job.status === "running");
      const queued = active.filter((job) => job.status === "queued");
      const paused = active.filter((job) => job.status === "paused");
      const doneBytes = active.reduce((sum, job) => sum + (Number(job.bytesDone) || 0), 0);
      const totalBytes = active.reduce((sum, job) => sum + Math.max(0, Number(job.bytesTotal) || 0), 0);
      if (totalBytes > 0) percent = Math.min(100, Math.max(0, (doneBytes / totalBytes) * 100));
      if (running.length > 0) {
        label = "Downloading";
        badgeClass = "badge-info";
        indeterminate = totalBytes <= 0;
        const speed = running.reduce((sum, job) => sum + (Number(job.speedBps) || 0), 0);
        meta = `${formatBytes(doneBytes)} / ${totalBytes > 0 ? formatBytes(totalBytes) : "unknown size"}${percent !== null ? ` · ${Math.round(percent)}%` : ""} · ${formatMBps(speed / 1e6)}`;
      } else if (queued.length > 0) {
        label = "Queued";
        badgeClass = "badge-muted";
        meta = "Waiting for a free download slot.";
      } else {
        label = "Paused";
        badgeClass = "badge-warn";
        fillClass = "is-paused";
        meta = `${formatBytes(doneBytes)} downloaded so far. Resume continues from here.`;
      }
    } else {
      const latest = jobs[jobs.length - 1];
      if (latest.status === "done") {
        label = "Downloaded";
        badgeClass = "badge-ok";
        fillClass = "is-done";
        percent = 100;
        meta = `${formatBytes(Number(latest.bytesDone) || Number(latest.bytesTotal) || 0)} · Saved to disk.`;
      } else if (latest.status === "error") {
        label = "Download failed";
        badgeClass = "badge-danger";
        fillClass = "is-error";
        errorText = latest.error ? String(latest.error) : "The download failed.";
      } else if (latest.status === "cancelled") {
        label = "Cancelled";
        badgeClass = "badge-muted";
        meta = "Cancelled. Partial file removed.";
      } else {
        return "";
      }
    }

    const fillJobs = active.length > 0 ? active.length : 1;
    const runningCount = active.filter((job) => job.status === "running").length;
    const pausedCount = active.filter((job) => job.status === "paused").length;
    const controls = [];
    if (runningCount > 0) {
      controls.push(
        `<button type="button" class="btn btn-ghost btn-small" data-action="download-control" data-control="pause" data-repo="${escapeHtml(repo)}">Pause</button>`,
      );
    }
    if (pausedCount > 0) {
      controls.push(
        `<button type="button" class="btn btn-ghost btn-small" data-action="download-control" data-control="resume" data-repo="${escapeHtml(repo)}">Resume</button>`,
      );
    }
    if (active.length > 0) {
      controls.push(
        `<button type="button" class="btn btn-danger btn-small" data-action="download-control" data-control="cancel" data-repo="${escapeHtml(repo)}">Cancel</button>`,
      );
    }
    const barWidth = percent === null ? 0 : percent;
    const roundedPct = Math.round(percent ?? 0);
    return `
      <div class="mm-progress-block" data-batch-size="${fillJobs}">
        <div class="mm-progress-head">
          <span class="badge ${badgeClass}"><span class="mm-dot" aria-hidden="true"></span>${escapeHtml(label)}</span>
          ${meta ? `<span class="muted small mm-progress-meta">${escapeHtml(meta)}</span>` : ""}
        </div>
        <div class="mm-progress ${indeterminate ? "is-indeterminate" : ""}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${roundedPct}" aria-label="Download progress for ${escapeHtml(repo)}">
          <span class="mm-progress-fill ${fillClass}" style="width:${barWidth.toFixed(1)}%"></span>
        </div>
        ${errorText ? `<div class="mm-progress-error small" role="alert">${escapeHtml(errorText)}</div>` : ""}
        ${controls.length ? `<div class="mm-progress-actions">${controls.join("")}</div>` : ""}
      </div>`;
  }

  function progressSlotHtml(repo) {
    return `<div class="mm-progress-slot" data-dl-repo="${escapeHtml(repo)}">${downloadProgressHtml(repo)}</div>`;
  }

  async function controlDownloads(repo, control) {
    const jobs = jobsForRepo(repo).filter((job) =>
      control === "pause" ? job.status === "running" : control === "resume" ? job.status === "paused" : isActiveJob(job),
    );
    if (jobs.length === 0) return;
    if (control === "cancel") {
      const ok = window.confirm(
        jobs.length > 1
          ? `Cancel ${jobs.length} downloads for "${repo}"? Partial files are removed.`
          : `Cancel the download for "${repo}"? The partial file is removed.`,
      );
      if (!ok) return;
    }
    for (const job of jobs) {
      try {
        if (control === "cancel") {
          await api(`/api/downloads/${encodeURIComponent(job.id)}`, { method: "DELETE" });
        } else {
          await api(`/api/downloads/${encodeURIComponent(job.id)}`, { method: "PATCH", body: { action: control } });
        }
      } catch (error) {
        toast(error && error.message ? error.message : "Could not update the download.", "error");
      }
    }
    await refreshDownloads();
  }

  // -------------------------------------------------------------------------
  // Ollama pull progress
  // -------------------------------------------------------------------------

  function normalizePullModel(value) {
    const name = String(value || "").trim();
    if (!name) return "";
    return name.includes(":") ? name : `${name}:latest`;
  }

  function baseModelName(value) {
    const name = String(value || "").trim();
    const index = name.indexOf(":");
    return index >= 0 ? name.slice(0, index) : name;
  }

  function pullsForModel(modelName) {
    return (state.pulls || []).filter((pull) => pull && baseModelName(pull.model) === modelName);
  }

  function pullForTag(tag) {
    const wanted = normalizePullModel(tag);
    const matches = (state.pulls || []).filter((pull) => pull && normalizePullModel(pull.model) === wanted);
    return matches.find((pull) => pull.status === "running") || matches[matches.length - 1] || null;
  }

  function pullProgressHtml(pull) {
    if (!pull) return "";
    const running = pull.status === "running";
    const percent = typeof pull.percent === "number" && Number.isFinite(pull.percent)
      ? Math.min(100, Math.max(0, pull.percent))
      : null;
    const done = Number(pull.bytesDone) || 0;
    const total = Number(pull.bytesTotal) || 0;
    let label;
    let badgeClass;
    let fillClass = "";
    if (running) {
      label = "Pulling";
      badgeClass = "badge-info";
    } else if (pull.status === "done") {
      label = "Pulled";
      badgeClass = "badge-ok";
      fillClass = "is-done";
    } else if (pull.status === "error") {
      label = "Pull failed";
      badgeClass = "badge-danger";
      fillClass = "is-error";
    } else {
      label = "Stopped";
      badgeClass = "badge-muted";
    }
    const metaParts = [];
    if (total > 0) metaParts.push(`${formatBytes(done)} / ${formatBytes(total)}`);
    else if (done > 0) metaParts.push(formatBytes(done));
    if (percent !== null) metaParts.push(`${Math.round(percent)}%`);
    if (running) {
      const speed = Number(pull.speedBps) || 0;
      if (speed > 0) metaParts.push(formatMBps(speed / 1e6));
      else if (metaParts.length === 0 && pull.statusText) metaParts.push(String(pull.statusText).slice(0, 80));
    }
    const indeterminate = running && percent === null && total <= 0;
    const width = percent !== null ? percent : pull.status === "done" ? 100 : 0;
    const controls = [];
    if (running && pull.id) {
      controls.push(
        `<button type="button" class="btn btn-ghost btn-small" data-action="abort-pull" data-id="${escapeHtml(pull.id)}">Stop waiting</button>`,
      );
    }
    return `
      <div class="mm-progress-block mm-pull-progress">
        <div class="mm-progress-head">
          <span class="badge ${badgeClass}"><span class="mm-dot" aria-hidden="true"></span>${escapeHtml(label)}</span>
          ${metaParts.length ? `<span class="muted small mm-progress-meta">${escapeHtml(metaParts.join(" · "))}</span>` : ""}
        </div>
        <div class="mm-progress ${indeterminate ? "is-indeterminate" : ""}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(width)}" aria-label="Pull progress for ${escapeHtml(pull.model || "model")}">
          <span class="mm-progress-fill ${fillClass}" style="width:${width.toFixed(1)}%"></span>
        </div>
        ${pull.error ? `<div class="mm-progress-error small" role="alert">${escapeHtml(pull.error)}</div>` : ""}
        ${controls.length ? `<div class="mm-progress-actions">${controls.join("")}</div>` : ""}
      </div>`;
  }

  function modelPullProgressHtml(modelName) {
    const matches = pullsForModel(modelName);
    if (matches.length === 0) return "";
    const running = matches.find((pull) => pull.status === "running");
    const pull = running || matches[matches.length - 1];
    return pullProgressHtml(pull);
  }

  function modelPullSlotHtml(modelName) {
    return `<div class="mm-progress-slot" data-pull-model="${escapeHtml(modelName)}">${modelPullProgressHtml(modelName)}</div>`;
  }

  function tagPullSlotHtml(tag) {
    return `<div class="mm-progress-slot" data-pull-tag="${escapeHtml(tag)}">${pullProgressHtml(pullForTag(tag))}</div>`;
  }

  function updateProgressSlots() {
    for (const slot of view.querySelectorAll("[data-dl-repo]")) {
      slot.innerHTML = downloadProgressHtml(slot.dataset.dlRepo || "");
    }
    for (const slot of view.querySelectorAll("[data-pull-model]")) {
      slot.innerHTML = modelPullProgressHtml(slot.dataset.pullModel || "");
    }
    for (const slot of view.querySelectorAll("[data-pull-tag]")) {
      slot.innerHTML = pullProgressHtml(pullForTag(slot.dataset.pullTag || ""));
    }
  }

  // -------------------------------------------------------------------------
  // Polling
  // -------------------------------------------------------------------------

  let downloadPollTimer = null;
  let downloadsInFlight = false;
  let pullPollTimer = null;
  let pullsInFlight = false;
  let activePullIds = new Set();

  function hasLiveDownloads() {
    return (state.downloads || []).some((job) => job && (job.status === "running" || job.status === "queued"));
  }

  function hasLivePulls() {
    return (state.pulls || []).some((pull) => pull && pull.status === "running");
  }

  function scheduleDownloadPoll() {
    if (downloadPollTimer || document.hidden || !hasLiveDownloads()) return;
    downloadPollTimer = setTimeout(async () => {
      downloadPollTimer = null;
      if (document.hidden) return;
      await refreshDownloads();
    }, 800);
  }

  async function refreshDownloads() {
    if (downloadsInFlight) return;
    downloadsInFlight = true;
    try {
      const snapshot = await api("/api/downloads");
      state.downloads = snapshot && Array.isArray(snapshot.jobs) ? snapshot.jobs : [];
      updateProgressSlots();
    } catch {
      // Keep the last snapshot; the next poll or action tries again.
    } finally {
      downloadsInFlight = false;
      scheduleDownloadPoll();
    }
  }

  function schedulePullPoll() {
    if (pullPollTimer || document.hidden || !hasLivePulls()) return;
    pullPollTimer = setTimeout(async () => {
      pullPollTimer = null;
      if (document.hidden) return;
      await refreshPulls();
    }, 800);
  }

  async function refreshInstalledOllama() {
    try {
      const data = await api("/api/ollama/models");
      const models = data && Array.isArray(data.models) ? data.models : [];
      state.installedOllama = new Set(models.map((model) => String(model && model.name ? model.name : "")).filter(Boolean));
    } catch {
      // Ollama may be offline; the library browser still works.
    }
  }

  async function refreshPulls() {
    if (pullsInFlight) return;
    pullsInFlight = true;
    let finished = false;
    try {
      const snapshot = await api("/api/ollama/pulls");
      const nextPulls = snapshot && Array.isArray(snapshot.pulls) ? snapshot.pulls : [];
      const nextRunning = new Set(nextPulls.filter((pull) => pull.status === "running").map((pull) => pull.id));
      for (const id of activePullIds) {
        if (nextRunning.has(id)) continue;
        const pull = nextPulls.find((item) => item.id === id);
        if (!pull) continue;
        finished = true;
        if (pull.status === "done") toast(`Model "${pull.model}" is ready.`, "success");
        else if (pull.status === "error") toast(`Pull failed for "${pull.model}".`, "error");
      }
      activePullIds = nextRunning;
      state.pulls = nextPulls;
      updateProgressSlots();
      if (finished) {
        await refreshInstalledOllama();
        if (state.provider === "ollama" && !state.detailRepo) renderView();
      }
    } catch {
      // Pull tracking is optional; keep the last snapshot.
    } finally {
      pullsInFlight = false;
      schedulePullPoll();
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (hasLiveDownloads()) void refreshDownloads();
    if (hasLivePulls()) void refreshPulls();
  });

  // -------------------------------------------------------------------------
  // Chrome and lookups
  // -------------------------------------------------------------------------

  function updateChrome() {
    const info = providerInfo();
    for (const button of providerSwitch.querySelectorAll("[data-provider]")) {
      const active = button.dataset.provider === state.provider;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
      button.tabIndex = active ? 0 : -1;
    }
    view.setAttribute("aria-labelledby", `hf-provider-tab-${state.provider}`);
    qInput.placeholder = info.placeholder;
    qInput.setAttribute("aria-label", `Search ${info.label} models`);
    constraintSortSelect(info);
    tokenDetails.hidden = !info.hasToken;
    if (info.hasToken) {
      tokenLabel.textContent = `${info.label} access token`;
      tokenHint.textContent = info.tokenHint;
    }
    renderFilters();
    renderLookupNote();
  }

  function constraintSortSelect(info) {
    const sort = currentSort();
    sortSelect.innerHTML = info.sortOptions
      .map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`)
      .join("");
    sortSelect.value = sort;
    sortSelect.setAttribute("aria-label", `Sort ${info.label} models`);
    sortSelect.disabled = false;
  }

  function renderLookupNote() {
    const info = providerInfo();
    if (info.id === "ollama") {
      lookupNote.textContent = "Card sizes and features come from the public pages on ollama.com. Pulls go through your Ollama server and show progress on the card.";
      return;
    }
    const entry = state.lookups && state.lookups[info.id];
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
  // Card rendering
  // -------------------------------------------------------------------------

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

  function cardTagsHtml(model, limit = 4) {
    const seen = new Set();
    const all = [];
    for (const value of [model.pipelineTag, ...(Array.isArray(model.tags) ? model.tags : [])]) {
      const tag = String(value || "").trim();
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      all.push(tag);
    }
    if (all.length === 0) return "";
    const shown = all.slice(0, limit);
    const rest = all.length - shown.length;
    return `<div class="mm-card-tags">${shown
      .map((tag) => `<span class="badge badge-muted mm-tag-pill">${escapeHtml(tag)}</span>`)
      .join("")}${rest > 0 ? `<span class="badge badge-muted mm-tag-pill">+${rest}</span>` : ""}</div>`;
  }

  function searchCardHtml(model) {
    const url = pageUrlFor(model);
    const gated = gatedLabel(model.gated);
    const tags = cardTagsHtml(model);
    const busyQueue = state.queueing.has(model.id);
    const openLink = url
      ? `<a class="btn btn-ghost btn-small mm-open-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="Open ${escapeHtml(model.id)} on ${escapeHtml(providerInfo().site)}">Open page ${ICONS.external}</a>`
      : "";
    const metaParts = [`${formatNumber(model.downloads)} downloads`, `${formatNumber(model.likes)} likes`];
    if (model.lastModified) metaParts.push(`updated ${String(model.lastModified).slice(0, 10)}`);
    return `
      <article class="card mm-model-card">
        <header class="mm-card-head">
          <h3 class="mm-card-title">${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="Open ${escapeHtml(model.id)} on ${escapeHtml(providerInfo().site)}">${escapeHtml(model.id)}</a>` : escapeHtml(model.id)}</h3>
          <div class="mm-card-badges">
            ${gated ? `<span class="badge badge-warn">${escapeHtml(gated)}</span>` : ""}
            ${fitBadge(model)}
          </div>
        </header>
        <p class="mm-card-meta">${escapeHtml(metaParts.join(" · "))}</p>
        ${specsHtml(model)}
        ${featuresHtml(model)}
        ${tags}
        ${progressSlotHtml(model.id)}
        <footer class="card-actions mm-card-actions">
          <div class="mm-card-primary">
            <button type="button" class="btn btn-primary btn-small" data-action="quick-download" data-repo="${escapeHtml(model.id)}" ${busyQueue ? "disabled" : ""}>${busyQueue ? "Preparing…" : "Download"}</button>
            <button type="button" class="btn btn-small" data-action="view-files" data-repo="${escapeHtml(model.id)}">View files</button>
          </div>
          ${openLink}
        </footer>
      </article>`;
  }

  function ollamaInstalledBadge(name) {
    if (!name) return "";
    for (const installed of state.installedOllama) {
      if (installed === name || baseModelName(installed) === name) {
        return `<span class="badge badge-ok">Installed</span>`;
      }
    }
    return "";
  }

  function tagInstalledBadge(tag) {
    const wanted = normalizePullModel(tag);
    for (const installed of state.installedOllama) {
      if (normalizePullModel(installed) === wanted) return `<span class="badge badge-ok">Installed</span>`;
    }
    return "";
  }

  function tagsPanelHtml(name) {
    let body;
    if (state.ollamaTagsLoading) {
      body = `<p class="mm-loading mm-tags-loading" role="status"><span class="mm-spinner" aria-hidden="true"></span>Loading sizes for ${escapeHtml(name)}…</p>`;
    } else if (state.ollamaTagsError) {
      body = `<div class="notice notice-error mm-alert" role="alert"><span class="mm-alert-icon">${ICONS.alert}</span><div class="mm-alert-body"><strong>Could not load sizes.</strong> ${escapeHtml(state.ollamaTagsError)}</div></div>`;
    } else if (!Array.isArray(state.ollamaTags) || state.ollamaTags.length === 0) {
      body = `<p class="muted small">No sizes are listed for ${escapeHtml(name)} on ollama.com.</p>`;
    } else {
      body = `<div class="mm-tag-grid">${state.ollamaTags.map(tagCardHtml).join("")}</div>`;
    }
    return `
      <div class="mm-tags-panel">
        <div class="mm-tags-head">
          <div>
            <h4 class="mm-tags-title">Sizes for ${escapeHtml(name)}</h4>
            <p class="muted small">Pick a size that fits your disk and memory. Pull progress shows here and on the card.</p>
          </div>
          <button type="button" class="btn btn-ghost btn-small" data-action="toggle-sizes" data-name="${escapeHtml(name)}">Hide sizes</button>
        </div>
        ${body}
      </div>`;
  }

  function tagCardHtml(tag) {
    const pulling = state.pulling.has(tag.tag);
    const running = Boolean(pullForTag(tag.tag) && pullForTag(tag.tag).status === "running");
    const busy = pulling || running;
    const size = tag.sizeLabel ? escapeHtml(tag.sizeLabel) : tag.sizeBytes ? escapeHtml(formatBytes(tag.sizeBytes)) : "Size unknown";
    const metaParts = [tag.context ? `${tag.context} context` : "Context unknown"];
    if (tag.digest) metaParts.push(tag.digest);
    return `
      <article class="mm-tag-card">
        <div class="mm-tag-head">
          <code class="mm-tag-name">${escapeHtml(tag.tag)}</code>
          ${tagInstalledBadge(tag.tag)}
        </div>
        <p class="muted small mm-tag-meta">${escapeHtml(metaParts.join(" · "))}</p>
        <p class="mm-tag-size">${size}</p>
        ${tagPullSlotHtml(tag.tag)}
        <button type="button" class="btn btn-primary btn-small mm-tag-pull" data-action="pull-tag" data-model="${escapeHtml(tag.tag)}" ${busy ? "disabled" : ""}>${pulling ? "Starting…" : running ? "Pulling…" : "Pull"}</button>
      </article>`;
  }

  function ollamaCardHtml(model) {
    const url = pageUrlFor(model);
    const open = state.selectedOllama === model.name;
    const pulls = model.pullLabel || (typeof model.pulls === "number" ? formatNumber(model.pulls) : null);
    const allSizes = Array.isArray(model.sizes) ? model.sizes.map((size) => String(size)) : [];
    const shownSizes = allSizes.slice(0, 6);
    const extraSizes = allSizes.length - shownSizes.length;
    const latest = `${model.name}:latest`;
    const pullingLatest = state.pulling.has(latest);
    const running = pullsForModel(model.name).some((pull) => pull.status === "running");
    const openLink = url
      ? `<a class="btn btn-ghost btn-small mm-open-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="Open ${escapeHtml(model.name)} on ollama.com">Open page ${ICONS.external}</a>`
      : "";
    const metaParts = [];
    if (pulls) metaParts.push(`${pulls} pulls`);
    if (typeof model.tagsCount === "number") metaParts.push(`${model.tagsCount} ${model.tagsCount === 1 ? "tag" : "tags"}`);
    const metaLine = metaParts.length ? `<p class="mm-card-meta">${escapeHtml(metaParts.join(" · "))}</p>` : "";
    const sizesHtml = shownSizes.length
      ? `<div class="mm-sizes-row"><span class="mm-inline-label">Sizes</span><div class="mm-chip-list">${shownSizes
          .map((size) => `<span class="mm-size-chip">${escapeHtml(size)}</span>`)
          .join("")}${extraSizes > 0 ? `<span class="mm-size-chip mm-size-chip-more">+${extraSizes}</span>` : ""}</div></div>`
      : "";
    return `
      <article class="card mm-model-card mm-ollama-card${open ? " is-tags-open" : ""}">
        <header class="mm-card-head">
          <h3 class="mm-card-title">${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="Open ${escapeHtml(model.name)} on ollama.com">${escapeHtml(model.name)}</a>` : escapeHtml(model.name)}</h3>
          <div class="mm-card-badges">
            ${ollamaInstalledBadge(model.name)}
          </div>
        </header>
        <p class="mm-desc">${escapeHtml(model.description || "No description listed on ollama.com.")}</p>
        ${featuresHtml(model)}
        ${metaLine}
        ${sizesHtml}
        ${modelPullSlotHtml(model.name)}
        <footer class="card-actions mm-card-actions">
          <div class="mm-card-primary">
            <button type="button" class="btn btn-primary btn-small" data-action="pull-latest" data-name="${escapeHtml(model.name)}" ${pullingLatest || running ? "disabled" : ""}>${pullingLatest ? "Starting…" : running ? "Pulling…" : "Pull latest"}</button>
            <button type="button" class="btn btn-small mm-sizes-toggle" data-action="toggle-sizes" data-name="${escapeHtml(model.name)}" aria-expanded="${open ? "true" : "false"}">${open ? "Hide sizes" : "View sizes"}${ICONS.chevron}</button>
          </div>
          ${openLink}
        </footer>
        ${open ? tagsPanelHtml(model.name) : ""}
      </article>`;
  }

  function skeletonCardsHtml(count = 6) {
    const card = `<div class="card mm-model-card mm-skeleton-card" aria-hidden="true">
      <div class="mm-skeleton-line w75"></div>
      <div class="mm-skeleton-line w35 thin"></div>
      <div class="mm-skeleton-grid"><span></span><span></span></div>
      <div class="mm-skeleton-line w90"></div>
      <div class="mm-skeleton-line w45 thin"></div>
    </div>`;
    return `<div class="mm-grid" aria-hidden="true">${Array.from({ length: count }, () => card).join("")}</div>`;
  }

  function renderResults() {
    const info = providerInfo();
    const query = state.query;
    if (state.searchLoading && !state.loadingMore) {
      const line = query
        ? `Searching ${info.label} for “${query}”…`
        : `Loading models from ${info.label}…`;
      return `${skeletonCardsHtml()}<p class="mm-sr-only" role="status">${escapeHtml(line)}</p>`;
    }
    if (state.searchError && (!state.results || state.results.length === 0)) {
      return `
        <div class="notice notice-error mm-alert" role="alert">
          <span class="mm-alert-icon">${ICONS.alert}</span>
          <div class="mm-alert-body">
            <strong>${query ? "Search" : "Browse"} failed.</strong> ${escapeHtml(state.searchError)}
            <div class="mm-alert-actions"><button type="button" class="btn btn-small" data-action="retry-search">Try again</button></div>
          </div>
        </div>`;
    }
    if (!state.results || state.results.length === 0) {
      if (state.hasMore) {
        return `
          <div class="empty-state mm-empty-state">
            <div class="mm-empty-icon" aria-hidden="true">${ICONS.filter}</div>
            <div class="mm-empty-copy">
              <h3 class="mm-empty-title">No matching models on this page</h3>
              <p>${escapeHtml(info.label)} applies some filters after the lookup. Load the next page to keep looking.</p>
              <div class="mm-empty-actions"><button type="button" class="btn btn-primary btn-small" data-action="load-more" ${state.loadingMore ? "disabled" : ""}>${state.loadingMore ? "Loading more…" : "Load more"}</button></div>
            </div>
          </div>`;
      }
      const canTurnOffGguf = info.supportsGguf && state.ggufOnly;
      let emptyLine;
      if (info.id === "ollama") {
        emptyLine = query
          ? `Nothing matched “${query}” on the Ollama library. Try a shorter search.`
          : "The Ollama library returned no models. Browse again to retry.";
      } else if (query) {
        emptyLine = `Nothing matched “${query}” on ${info.label}${state.ggufOnly ? " with “GGUF only” on" : ""}. Try a shorter search${state.ggufOnly ? " or turn off the GGUF filter" : ""}.`;
      } else {
        emptyLine = `${info.label} returned no models${state.ggufOnly ? " with “GGUF only” on" : ""}. ${state.ggufOnly ? "Turn off the GGUF filter" : "Browse again"} to see more.`;
      }
      const actions = [];
      if (query) {
        actions.push(`<button type="button" class="btn ${canTurnOffGguf ? "" : "btn-primary "}btn-small" data-action="clear-search">Clear search</button>`);
      }
      if (canTurnOffGguf) {
        actions.push(`<button type="button" class="btn btn-primary btn-small" data-action="show-all-files">Turn off GGUF only</button>`);
      }
      actions.push(`<button type="button" class="btn ${!query && !canTurnOffGguf ? "btn-primary " : ""}btn-small" data-action="retry-search">${query ? "Search again" : "Browse again"}</button>`);
      return `
        <div class="empty-state mm-empty-state">
          <div class="mm-empty-icon" aria-hidden="true">${ICONS.box}</div>
          <div class="mm-empty-copy">
            <h3 class="mm-empty-title">No models found</h3>
            <p>${escapeHtml(emptyLine)}</p>
            <div class="mm-empty-actions">${actions.join("")}</div>
          </div>
        </div>`;
    }

    const all = state.results;
    const list = visibleResults();
    const shown = list.length;
    const loaded = all.length;
    const noun = loaded === 1 ? "model" : "models";
    const countHtml = query
      ? `Showing <strong>${shown}</strong>${shown !== loaded ? ` of ${loaded} loaded` : ""} ${noun} for “${escapeHtml(query)}” on ${escapeHtml(info.label)}`
      : `Showing <strong>${shown}</strong>${shown !== loaded ? ` of ${loaded} loaded` : ""} ${noun} on ${escapeHtml(info.label)}${state.total !== null ? ` · ${escapeHtml(formatNumber(state.total))} total` : ""}`;
    const customFilters =
      state.features.size > 0 || !state.fitsOnly || state.uncensoredOnly || (info.supportsGguf && !state.ggufOnly);
    const resetBtn = customFilters
      ? `<button type="button" class="btn btn-ghost btn-small mm-reset-filters" data-action="reset-filters">Reset filters</button>`
      : "";
    const notes = [];
    if (info.id === "modelscope" && state.ggufOnly) {
      notes.push("ModelScope's GGUF filter runs after the list loads, so a page can show fewer models.");
    }
    if (state.fitsOnly && !state.machine && !state.machineLoading) {
      notes.push("PC specs could not be read, so “Fits this PC” is not hiding any models.");
    }
    const moreError = state.loadMoreError
      ? `<div class="notice notice-error mm-alert" role="alert"><span class="mm-alert-icon">${ICONS.alert}</span><div class="mm-alert-body"><strong>Could not load more.</strong> ${escapeHtml(state.loadMoreError)}</div></div>`
      : "";

    let cardsHtml;
    if (list.length === 0) {
      const reasons = [];
      if (state.fitsOnly) reasons.push("“Fits this PC”");
      if (state.uncensoredOnly) reasons.push("“Uncensored only”");
      if (state.features.size > 0) reasons.push(`${state.features.size} feature ${state.features.size === 1 ? "filter" : "filters"}`);
      const hint = reasons.length
        ? `Your ${reasons.join(" and ")} hide all ${loaded} loaded ${loaded === 1 ? "model" : "models"}.`
        : "The loaded page has no models to show.";
      cardsHtml = `
        <div class="empty-state mm-empty-state">
          <div class="mm-empty-icon" aria-hidden="true">${ICONS.filter}</div>
          <div class="mm-empty-copy">
            <h3 class="mm-empty-title">No loaded models match these filters</h3>
            <p>${escapeHtml(hint)} Show all loaded models, or load more to check the next page.</p>
            <div class="mm-empty-actions">
              <button type="button" class="btn btn-primary btn-small" data-action="clear-filters">Show all loaded models</button>
              ${state.hasMore ? `<button type="button" class="btn btn-small" data-action="load-more" ${state.loadingMore ? "disabled" : ""}>${state.loadingMore ? "Loading more…" : "Load more"}</button>` : ""}
            </div>
          </div>
        </div>`;
    } else {
      cardsHtml = `<div class="mm-grid">${list.map((model) => (info.id === "ollama" ? ollamaCardHtml(model) : searchCardHtml(model))).join("")}</div>`;
    }

    const moreBlock = state.hasMore
      ? `<div class="hf-more"><button type="button" class="btn" data-action="load-more" ${state.loadingMore ? "disabled" : ""}>${state.loadingMore ? "Loading more…" : "Load more"}</button></div>`
      : info.id === "ollama"
        ? ""
        : `<p class="muted small hf-end-note">End of results.</p>`;

    return `
      <div class="mm-results-head hf-results-head">
        <p class="mm-result-count hf-result-count" aria-live="polite">${countHtml}</p>
        ${resetBtn}
      </div>
      ${notes.map((note) => `<p class="mm-inline-note muted small">${escapeHtml(note)}</p>`).join("")}
      ${moreError}
      ${cardsHtml}
      ${moreBlock}`;
  }

  function renderDetail() {
    const info = providerInfo();
    const backBtn = `<button type="button" class="btn btn-small mm-back-btn" data-action="back">${ICONS.arrowLeft}Back to results</button>`;
    if (state.detailLoading) {
      return `
        <div class="hf-detail-bar">${backBtn}</div>
        <div class="card hf-loading-card"><p class="mm-loading" role="status"><span class="mm-spinner" aria-hidden="true"></span>Loading files for ${escapeHtml(state.detailRepo)}…</p></div>`;
    }
    if (state.detailError) {
      return `
        <div class="hf-detail-bar">${backBtn}</div>
        <div class="notice notice-error mm-alert" role="alert">
          <span class="mm-alert-icon">${ICONS.alert}</span>
          <div class="mm-alert-body">
            <strong>Could not load ${escapeHtml(state.detailRepo)}.</strong> ${escapeHtml(state.detailError)}
            <div class="mm-alert-actions"><button type="button" class="btn btn-small" data-action="retry-detail">Try again</button></div>
          </div>
        </div>`;
    }
    const detail = state.detail;
    if (!detail) return "";
    const files = Array.isArray(detail.files) ? detail.files : [];
    const fileQuery = state.detailQuery.trim();
    const fileQueryLower = fileQuery.toLowerCase();
    const matchingFiles = fileQueryLower
      ? files.filter((file) => `${file.path || ""} ${file.quant || ""} ${file.type || ""}`.toLowerCase().includes(fileQueryLower))
      : files;
    const visibleFiles = matchingFiles.slice(0, state.detailLimit);
    const gated = gatedLabel(detail.gated);
    const mainGguf = files.filter((file) => file.isGguf && !file.isMmproj);
    const selectedCount = state.selected.size;
    const selectedBytes = selectedTotal();
    const canDownload = selectedCount > 0 && !state.submitting;
    const gatedNotice = detail.gated ? info.gatedNotice(token().configured) : "";
    const page = pageUrlFor(detail);
    const licence = detail.license
      ? `Licence <span class="badge badge-muted">${escapeHtml(detail.license)}</span>`
      : "Licence not listed";
    const folderNotice =
      detail.targetFolderPersistent === false
        ? `<span class="badge badge-warn">temporary</span> <span class="muted small">This folder is outside a host mount. Files saved there are lost when the container is rebuilt.</span>`
        : "";

    const rows = visibleFiles
      .map((file) => {
        const checked = state.selected.has(file.path);
        return `
        <tr class="${checked ? "is-selected" : ""}">
          <td class="hf-check-cell"><input type="checkbox" data-file="${escapeHtml(file.path)}" ${checked ? "checked" : ""} aria-label="Select ${escapeHtml(file.path)}"></td>
          <td class="hf-file-cell">
            <div class="hf-file-name">${escapeHtml(baseName(file.path))}</div>
            ${file.path.includes("/") ? `<div class="hf-file-sub muted small"><code>${escapeHtml(file.path)}</code></div>` : ""}
          </td>
          <td class="hf-type-cell">${fileTypeBadges(file)}</td>
          <td class="hf-size-cell">${file.size > 0 ? escapeHtml(formatBytes(file.size)) : `<span class="muted">unknown</span>`}</td>
        </tr>`;
      })
      .join("");

    const fileCountLabel = fileQuery
      ? `${visibleFiles.length} of ${matchingFiles.length} matching (${files.length} total)`
      : visibleFiles.length < files.length
        ? `Showing ${visibleFiles.length} of ${files.length}`
        : `${files.length} ${files.length === 1 ? "file" : "files"}`;
    const tableBlock = visibleFiles.length > 0
      ? `<div class="hf-files-wrap">
          <table class="hf-files" aria-label="Files in ${escapeHtml(detail.repo)}">
            <thead><tr><th></th><th>File</th><th>Type</th><th class="hf-size-cell">Size</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`
      : `<div class="hf-file-empty" role="status">
          <p class="muted small">No files match “${escapeHtml(fileQuery)}”.</p>
          <button type="button" class="btn btn-small" data-action="clear-file-filter">Clear filter</button>
        </div>`;
    const moreFiles = matchingFiles.length > visibleFiles.length
      ? `<div class="hf-files-more">
          <span class="muted small">Showing ${visibleFiles.length} of ${matchingFiles.length} files</span>
          <button type="button" class="btn btn-small" data-action="show-more-files">Show ${Math.min(120, matchingFiles.length - visibleFiles.length)} more files</button>
        </div>`
      : "";
    const filesBlock =
      files.length === 0
        ? `<div class="notice notice-warn">This repository lists no downloadable files. It may use a format Hydra does not handle yet.</div>`
        : `
        <div class="hf-files-toolbar">
          <div class="hf-select-actions">
            <button type="button" class="btn btn-ghost btn-small" data-action="select-all">Select all</button>
            ${mainGguf.length > 0 ? `<button type="button" class="btn btn-ghost btn-small" data-action="select-gguf">Select GGUF files</button>` : ""}
            <button type="button" class="btn btn-ghost btn-small" data-action="select-none">Clear</button>
          </div>
          <div class="hf-file-filter">
            <span class="hf-file-filter-icon" aria-hidden="true">${ICONS.search}</span>
            <input type="search" id="hf-file-filter" placeholder="Filter files by name, quant or type" aria-label="Filter files" autocomplete="off" spellcheck="false" maxlength="200" value="${escapeHtml(state.detailQuery)}">
            ${state.detailQuery ? `<button type="button" class="btn btn-ghost btn-small" data-action="clear-file-filter">Clear</button>` : ""}
          </div>
          <span class="hf-file-count muted small">${fileCountLabel}${detail.totalGgufBytes > 0 ? ` · GGUF total ${escapeHtml(formatBytes(detail.totalGgufBytes))}` : ""}</span>
        </div>
        ${fileQuery ? `<p class="sr-only" role="status">${visibleFiles.length} of ${matchingFiles.length} files match your filter.</p>` : ""}
        ${tableBlock}
        ${moreFiles}
        <div class="hf-download-bar">
          <div class="hf-selection">
            <span class="hf-selection-count"><strong>${selectedCount}</strong> selected</span>
            <span class="hf-selection-size">${escapeHtml(formatBytes(selectedBytes))}</span>
          </div>
          <label class="switch hf-priority-toggle" title="Priority jobs start first and use the priority rate.">
            <input type="checkbox" id="hf-priority" ${state.priority ? "checked" : ""}>
            <span>Priority download</span>
          </label>
          <button type="button" class="btn btn-primary" data-action="download" ${canDownload ? "" : "disabled"}>
            ${state.submitting ? "Queueing…" : `Download selected${selectedCount > 0 ? ` (${selectedCount})` : ""}`}
          </button>
        </div>
        <p class="muted small mm-detail-note">Priority jobs start first and use the priority rate (2× the per-download rate by default). Change limits in <a href="#downloads">Downloads</a>. Progress shows on the model card.</p>`;

    return `
      <div class="hf-detail-bar">
        ${backBtn}
        <div class="mm-detail-actions">
          <button type="button" class="btn btn-ghost btn-small" data-action="retry-detail">${ICONS.refresh}Refresh files</button>
          ${page ? `<a class="btn btn-ghost btn-small" href="${escapeHtml(page)}" target="_blank" rel="noopener noreferrer">Open page ${ICONS.external}</a>` : ""}
        </div>
      </div>
      <section class="card hf-detail-card">
        <header class="hf-detail-head">
          <div class="hf-detail-title-block">
            <span class="eyebrow">${escapeHtml(info.label)} model files</span>
            <h3 class="hf-detail-title">${escapeHtml(detail.repo)}</h3>
            <p class="hf-detail-meta muted small">Revision <code>${escapeHtml(detail.revision)}</code> · ${licence}</p>
          </div>
          <div class="hf-detail-badges">
            ${gated ? `<span class="badge badge-warn">${escapeHtml(gated)}</span>` : ""}
            ${mainGguf.length > 0 ? `<span class="badge badge-ok"><span class="mm-dot" aria-hidden="true"></span>GGUF ready</span>` : `<span class="badge badge-muted">No GGUF files</span>`}
            ${fitBadge(detail)}
          </div>
        </header>
        ${specsHtml(detail, "mm-facts-detail")}
        ${featuresHtml(detail)}
        ${gatedNotice}
        <p class="hf-target-line muted small"><span class="mm-target-label">Saves to</span> <code class="path-value">${escapeHtml(detail.targetFolder || "")}</code> ${folderNotice}</p>
        ${filesBlock}
      </section>`;
  }

  function renderView() {
    searchBtn.disabled = state.searchLoading;
    searchBtn.textContent = state.searchLoading ? "Loading…" : qInput.value.trim() ? "Search" : "Browse";
    view.setAttribute("aria-busy", state.searchLoading || state.detailLoading || state.loadingMore ? "true" : "false");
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
    if (!info.hasToken) {
      tokenArea.innerHTML = "";
      return;
    }
    const current = token();
    const status = current.configured
      ? `<span class="mm-dot mm-dot-ok" aria-hidden="true"></span><span>Saved token <code>${escapeHtml(current.masked || "••••")}</code></span>`
      : `<span class="mm-dot mm-dot-muted" aria-hidden="true"></span><span>No token saved.</span>`;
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
    if (!info || !info.hasToken) return;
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
    if (!info || !info.hasToken) return;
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
    if (!info || !info.hasToken) return;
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
    state.sorts[provider] = PROVIDERS[provider].defaultSort;
    state.searchSeq++;
    state.detailSeq++;
    state.results = null;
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
    state.detailQuery = "";
    state.detailLimit = 80;
    state.selected = new Set();
    state.priority = false;
    state.submitting = false;
    state.selectedOllama = "";
    state.ollamaTags = [];
    state.ollamaTagsError = "";
    state.ollamaTagsLoading = false;
    updateChrome();
    renderToken();
    if (PROVIDERS[provider].hasToken) void loadToken();
    void loadModels();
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
      state.selectedOllama = "";
      state.ollamaTags = [];
      state.ollamaTagsError = "";
      state.ollamaTagsLoading = false;
    } else {
      if (state.loadingMore || state.searchLoading) return;
      if (provider === "huggingface" && !state.nextCursor) return;
      if (provider === "modelscope" && !state.hasMore) return;
      if (provider === "ollama") return;
    }
    const seq = ++state.searchSeq;
    const query = state.query;
    const sort = currentSort();
    if (append) {
      state.loadingMore = true;
    } else {
      state.searchLoading = true;
      state.loadingMore = false;
      state.results = null;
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
      let models;
      if (provider === "huggingface") {
        const serverSort = ["downloads", "trending", "likes", "recent"].includes(sort) ? sort : "downloads";
        const params = new URLSearchParams({ q: query, gguf: state.ggufOnly ? "1" : "0", limit: "20", sort: serverSort });
        if (append && state.nextCursor) params.set("cursor", state.nextCursor);
        data = await api(`${info.searchPath}?${params.toString()}`);
        models = Array.isArray(data.models) ? data.models : [];
      } else if (provider === "modelscope") {
        const params = new URLSearchParams({ q: query, gguf: state.ggufOnly ? "1" : "0", limit: "50" });
        if (append) params.set("page", String(state.nextPage));
        data = await api(`${info.searchPath}?${params.toString()}`);
        models = Array.isArray(data.models) ? data.models : [];
      } else {
        const serverSort = sort === "newest" ? "newest" : "popular";
        const params = new URLSearchParams({ q: query, sort: serverSort });
        data = await api(`/api/ollama/library?${params.toString()}`);
        models = Array.isArray(data && data.models) ? data.models : [];
      }
      if (seq !== state.searchSeq || provider !== state.provider) return;
      if (append) {
        const existing = state.results || [];
        const seen = new Set(existing.map((model) => model.id || model.name));
        state.results = existing.concat(models.filter((model) => !seen.has(model.id || model.name)));
      } else {
        state.results = models;
      }
      if (provider === "huggingface") {
        state.nextCursor = typeof data.nextCursor === "string" && data.nextCursor ? data.nextCursor : null;
        state.hasMore = Boolean(state.nextCursor);
        state.total = null;
      } else if (provider === "modelscope") {
        const page = Number(data.page) || (append ? state.nextPage : 1);
        state.nextPage = page + 1;
        state.hasMore = Boolean(data.hasMore);
        state.total = typeof data.total === "number" ? data.total : null;
      } else {
        state.nextCursor = null;
        state.hasMore = false;
        state.total = null;
      }
    } catch (error) {
      if (seq !== state.searchSeq || provider !== state.provider) return;
      const message = error && error.message ? error.message : "Lookup failed.";
      if (append) {
        state.loadMoreError = message;
      } else {
        state.searchError = message;
        state.results = null;
        state.hasMore = false;
      }
    } finally {
      if (seq === state.searchSeq && provider === state.provider) {
        state.searchLoading = false;
        state.loadingMore = false;
        renderView();
        if (provider !== "ollama") void refreshLookups();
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
      const q4 = mainGguf.find((file) => /Q4_K_M/i.test(file.quant || file.path || ""));
      if (q4) pick.add(q4.path);
    }
    state.selected = pick;
  }

  async function openDetail(repo, { refresh = false } = {}) {
    const provider = state.provider;
    const info = PROVIDERS[provider];
    if (!info || !info.modelPath) return;
    const seq = ++state.detailSeq;
    if (repo !== state.detailRepo) {
      state.detailQuery = "";
      state.detailLimit = 80;
    }
    state.detailRepo = repo;
    state.detail = null;
    state.detailError = "";
    state.detailLoading = true;
    state.selected = new Set();
    state.priority = false;
    renderView();
    try {
      const params = new URLSearchParams({ repo });
      if (refresh) params.set("refresh", "1");
      const detail = await api(`${info.modelPath}?${params.toString()}`);
      if (seq !== state.detailSeq || provider !== state.provider) return;
      state.detail = detail;
      preselect(detail);
    } catch (error) {
      if (seq !== state.detailSeq || provider !== state.provider) return;
      state.detailError = error && error.message ? error.message : "Could not load model files.";
    } finally {
      if (seq === state.detailSeq && provider === state.provider) {
        state.detailLoading = false;
        renderView();
        void refreshLookups();
      }
    }
  }

  async function quickDownload(repo) {
    if (!repo || state.queueing.has(repo)) return;
    const provider = state.provider;
    const info = PROVIDERS[provider];
    if (!info || !info.modelPath || !info.downloadsPath) return;
    state.queueing.add(repo);
    renderView();
    try {
      const params = new URLSearchParams({ repo });
      const detail = await api(`${info.modelPath}?${params.toString()}`);
      if (provider !== state.provider) return;
      const files = Array.isArray(detail.files) ? detail.files : [];
      const main = files.filter((file) => file.isGguf && !file.isMmproj);
      if (main.length === 0) {
        state.queueing.delete(repo);
        await openDetail(repo);
        toast("This repository has no GGUF files to download. Pick another file in the file list.", "info");
        return;
      }
      const q4 = main.find((file) => /Q4_K_M/i.test(file.quant || file.path || ""));
      const pick = main.length === 1 ? main[0] : q4 || main[0];
      const result = await api(info.downloadsPath, {
        method: "POST",
        body: { repo: detail.repo || repo, revision: detail.revision, files: [pick.path], priority: false },
      });
      const count = result && Array.isArray(result.jobs) ? result.jobs.length : 0;
      toast(
        `Downloading ${repo}: ${baseName(pick.path)} (${count === 1 ? "1 job" : `${count} jobs`}). Progress shows on the card.`,
        "success",
      );
      for (const warning of (result && result.warnings) || []) toast(warning, "info");
      await refreshDownloads();
    } catch (error) {
      toast(error && error.message ? error.message : "Could not start the download.", "error");
    } finally {
      state.queueing.delete(repo);
      if (provider === state.provider) renderView();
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
      const count = result && Array.isArray(result.jobs) ? result.jobs.length : 0;
      toast(`Added ${count} ${count === 1 ? "download" : "downloads"}. Progress shows on the model card.`, "success");
      for (const warning of (result && result.warnings) || []) toast(warning, "info");
      state.selected = new Set();
      state.priority = false;
      await refreshDownloads();
      // Go back to the cards so the progress bars are visible.
      state.detailSeq++;
      state.detailRepo = "";
      state.detail = null;
      state.detailError = "";
    } catch (error) {
      toast(error && error.message ? error.message : "Could not start the download.", "error");
    } finally {
      state.submitting = false;
      if (state.provider === provider) renderView();
    }
  }

  async function toggleSizes(name) {
    if (!name) return;
    if (state.selectedOllama === name) {
      state.selectedOllama = "";
      state.ollamaTags = [];
      state.ollamaTagsError = "";
      state.ollamaTagsLoading = false;
      renderView();
      return;
    }
    state.selectedOllama = name;
    state.ollamaTags = [];
    state.ollamaTagsError = "";
    state.ollamaTagsLoading = true;
    renderView();
    try {
      const data = await api(`/api/ollama/library/${encodeURIComponent(name)}`);
      if (state.selectedOllama !== name) return;
      state.ollamaTags = Array.isArray(data && data.tags) ? data.tags : [];
    } catch (error) {
      if (state.selectedOllama !== name) return;
      state.ollamaTagsError = error && error.message ? error.message : "Could not load sizes.";
    } finally {
      if (state.selectedOllama === name) {
        state.ollamaTagsLoading = false;
        renderView();
      }
    }
  }

  async function pullOllama(model) {
    if (!model || state.pulling.has(model)) return;
    state.pulling.add(model);
    renderView();
    try {
      const result = await api("/api/ollama/pulls", { method: "POST", body: { model } });
      if (result && result.reused) toast(`"${model}" is already being pulled.`, "info");
      else toast(`Pull started for "${model}". Progress shows on its card.`, "success");
      await refreshPulls();
    } catch (error) {
      toast(error && error.message ? error.message : "Could not start the pull.", "error");
    } finally {
      state.pulling.delete(model);
      if (state.provider === "ollama") renderView();
    }
  }

  async function abortPull(id) {
    if (!id) return;
    try {
      await api(`/api/ollama/pulls/${encodeURIComponent(id)}/abort`, { method: "POST" });
      toast("Stopped waiting for the pull. Ollama may keep downloading in the background.", "info");
      await refreshPulls();
    } catch (error) {
      toast(error && error.message ? error.message : "Could not stop the pull.", "error");
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  providerSwitch.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-provider]") : null;
    if (button) switchProvider(button.dataset.provider || "");
  });

  providerSwitch.addEventListener("keydown", (event) => {
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
    if (!keys.includes(event.key)) return;
    const buttons = Array.from(providerSwitch.querySelectorAll("[data-provider]"));
    if (!buttons.length) return;
    event.preventDefault();
    const current = buttons.findIndex((button) => button.dataset.provider === state.provider);
    let next = current < 0 ? 0 : current;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (current - 1 + buttons.length) % buttons.length;
    else next = (current + 1) % buttons.length;
    const nextButton = buttons[next];
    if (nextButton && nextButton.dataset.provider !== state.provider) {
      switchProvider(nextButton.dataset.provider || "");
      const activeButton = providerSwitch.querySelector("[data-provider].is-active");
      if (activeButton instanceof HTMLElement) activeButton.focus();
    }
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void loadModels();
  });

  qInput.addEventListener("input", () => {
    if (!state.searchLoading) searchBtn.textContent = qInput.value.trim() ? "Search" : "Browse";
  });

  sortSelect.addEventListener("change", () => {
    const provider = state.provider;
    const info = PROVIDERS[provider];
    if (!info.sortOptions.some(([value]) => value === sortSelect.value)) return;
    state.sorts[provider] = sortSelect.value;
    if (state.detailRepo) return;
    const serverSorted =
      (provider === "huggingface" && ["downloads", "trending", "likes", "recent"].includes(sortSelect.value)) ||
      (provider === "ollama" && ["popular", "newest"].includes(sortSelect.value));
    if (serverSorted) void loadModels();
    else renderView();
  });

  filterArea.addEventListener("click", (event) => {
    const chip = event.target instanceof Element ? event.target.closest("[data-mm-feature]") : null;
    if (!chip) return;
    const key = chip.dataset.mmFeature || "";
    if (!key) {
      state.features.clear();
    } else if (state.features.has(key)) {
      state.features.delete(key);
    } else {
      state.features.add(key);
    }
    renderFilters();
    renderView();
  });

  root.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.id === "mm-fits") {
      state.fitsOnly = target.checked;
      renderView();
    } else if (target.id === "mm-uncensored") {
      state.uncensoredOnly = target.checked;
      renderView();
    } else if (target.id === "hf-gguf") {
      state.ggufOnly = target.checked;
      if (!state.detailRepo) void loadModels();
    }
  });

  tokenDetails.addEventListener("toggle", () => {
    if (tokenDetails.open && providerInfo().hasToken && !token().loaded) void loadToken();
  });

  tokenArea.addEventListener("submit", (event) => {
    if (event.target && event.target.id === "hf-token-form") {
      event.preventDefault();
      void saveToken();
    }
  });

  tokenArea.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-token-action]") : null;
    if (button && button.dataset.tokenAction === "remove") void removeToken();
  });

  view.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.id !== "hf-file-filter") return;
    state.detailQuery = target.value;
    state.detailLimit = 80;
    const position = target.selectionStart;
    renderView();
    const next = view.querySelector("#hf-file-filter");
    if (next instanceof HTMLInputElement) {
      next.focus();
      try {
        next.setSelectionRange(position, position);
      } catch {
        // Ignore inputs that do not support selection ranges.
      }
    }
  });

  view.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-action]") : null;
    if (!button) return;
    const action = button.dataset.action;
    if (action === "view-files") void openDetail(button.dataset.repo || "");
    else if (action === "quick-download") void quickDownload(button.dataset.repo || "");
    else if (action === "back") {
      state.searchSeq++;
      state.detailSeq++;
      state.detailRepo = "";
      state.detail = null;
      state.detailError = "";
      state.detailLoading = false;
      state.detailQuery = "";
      state.detailLimit = 80;
      state.selected = new Set();
      state.submitting = false;
      renderView();
    } else if (action === "clear-file-filter") {
      state.detailQuery = "";
      state.detailLimit = 80;
      renderView();
      const input = view.querySelector("#hf-file-filter");
      if (input instanceof HTMLInputElement) input.focus();
    } else if (action === "show-more-files") {
      state.detailLimit += 120;
      renderView();
    } else if (action === "retry-search") void loadModels();
    else if (action === "load-more") void loadModels({ append: true });
    else if (action === "retry-detail") void openDetail(state.detailRepo, { refresh: true });
    else if (action === "select-all") {
      state.selected = new Set((state.detail && state.detail.files ? state.detail.files : []).map((file) => file.path));
      renderView();
    } else if (action === "select-gguf") {
      state.selected = new Set(
        (state.detail && state.detail.files ? state.detail.files : [])
          .filter((file) => file.isGguf && !file.isMmproj)
          .map((file) => file.path),
      );
      renderView();
    } else if (action === "select-none") {
      state.selected = new Set();
      renderView();
    } else if (action === "download") void submitDownload();
    else if (action === "clear-filters") {
      state.features.clear();
      state.fitsOnly = false;
      state.uncensoredOnly = false;
      renderFilters();
      renderView();
    } else if (action === "reset-filters") {
      const info = providerInfo();
      const ggufChanged = info.supportsGguf && !state.ggufOnly;
      state.features.clear();
      state.fitsOnly = true;
      state.uncensoredOnly = false;
      if (info.supportsGguf) state.ggufOnly = true;
      renderFilters();
      if (ggufChanged) void loadModels();
      else renderView();
    } else if (action === "clear-search") {
      qInput.value = "";
      void loadModels();
    } else if (action === "show-all-files") {
      state.ggufOnly = false;
      renderFilters();
      void loadModels();
    } else if (action === "toggle-sizes") void toggleSizes(button.dataset.name || "");
    else if (action === "pull-tag") void pullOllama(button.dataset.model || "");
    else if (action === "pull-latest") {
      const name = button.dataset.name || "";
      if (name) void pullOllama(name.includes(":") ? name : `${name}:latest`);
    } else if (action === "abort-pull") void abortPull(button.dataset.id || "");
    else if (action === "download-control") void controlDownloads(button.dataset.repo || "", button.dataset.control || "");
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

  hydra.onConfigChange(() => {
    void loadMachine();
  });

  hydra.registerPanel("models", {
    onShow: () => {
      void refreshDownloads();
      void refreshPulls();
      if (state.provider === "ollama") {
        void refreshInstalledOllama().then(() => renderView());
      }
    },
  });

  // -------------------------------------------------------------------------
  // Start
  // -------------------------------------------------------------------------

  updateChrome();
  renderView();
  renderToken();
  if (providerInfo().hasToken) void loadToken();
  void refreshLookups();
  void loadModels();
  void loadMachine();
  void refreshDownloads();
  void refreshPulls();
  void refreshInstalledOllama();
}
