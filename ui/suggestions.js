// Model suggestions for this machine, mounted into #suggestions-root above the Models panel.

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, formatGB } = hydra;

  const RATING_BADGE = { great: "badge-ok", fits: "badge-info", tight: "badge-warn", "too-large": "badge-muted" };
  const DEFAULT_VISIBLE = 4;

  let data = null;
  let error = "";
  let loading = true;
  let showAll = false;
  let busyId = "";
  let refreshTimer = null;

  function memoryKind(data) {
    return data.system.memorySource === "gpu" ? "VRAM" : "RAM";
  }

  function renderMeta() {
    const system = data.system;
    const manual = system.overridesApplied && system.overridesApplied.length > 0
      ? `<span class="badge badge-manual">manual values</span>`
      : "";
    const sourceBadge = system.memorySource === "gpu"
      ? `<span class="badge badge-info">GPU memory</span>`
      : `<span class="badge badge-muted">Using system RAM</span>`;
    return `
      <div class="sg-meta">
        ${sourceBadge}
        <span>Usable memory: <strong>${escapeHtml(formatGB(system.usableMemoryGB))}</strong> ${escapeHtml(system.memoryLabel || "")}</span>
        <span>Free disk: <strong>${escapeHtml(formatGB(system.freeDiskGB))}</strong></span>
        ${manual}
      </div>`;
  }

  function renderCard(model) {
    const badge = RATING_BADGE[model.rating] || "badge-muted";
    const kind = memoryKind(data);
    const percent = typeof model.percentOfMemory === "number" ? `${model.percentOfMemory}% of ${formatGB(data.system.usableMemoryGB)} ${kind}` : "memory unknown";
    const fitLine = model.rating === "too-large" && model.diskShort
      ? `Needs ~${formatBytes(model.memoryNeededGB * 1024 ** 3)} · not enough free disk`
      : `Needs ~${formatBytes(model.memoryNeededGB * 1024 ** 3)} · ${percent}`;
    const filesLine = model.files.length > 1 ? ` · ${model.files.length} files` : "";
    const busy = busyId === model.id;
    return `
      <article class="card sg-card">
        <header class="sg-card-head">
          <h3>${escapeHtml(model.name)}</h3>
          <span class="badge ${badge}">${escapeHtml(model.ratingLabel)}</span>
        </header>
        <p class="sg-summary muted small">${escapeHtml(model.summary)}</p>
        <p class="sg-line small">
          <span class="badge badge-info">${escapeHtml(model.quant)}</span>
          <span class="badge badge-muted">${escapeHtml(String(model.paramsB))}B params</span>
          <span class="badge badge-muted">${escapeHtml(model.license)}</span>
        </p>
        <p class="sg-line muted small">${escapeHtml(formatBytes(model.sizeBytes))}${filesLine} · ${escapeHtml(model.repo)}</p>
        <p class="sg-fit small">${escapeHtml(fitLine)}${model.diskShort && model.rating !== "too-large" ? " · not enough free disk" : ""}</p>
        <footer class="sg-card-actions">
          <button type="button" class="btn btn-primary btn-small" data-sg-action="download" data-id="${escapeHtml(model.id)}" ${busy ? "disabled" : ""}>${busy ? "Queueing…" : "Download"}</button>
        </footer>
      </article>`;
  }

  function render() {
    let body;
    if (loading && !data) {
      body = `<div class="card sg-loading"><p class="loading">Checking this machine for models that fit…</p></div>`;
    } else if (error && !data) {
      body = `
        <div class="notice notice-error" role="alert">
          <strong>Could not load suggestions.</strong> ${escapeHtml(error)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-sg-action="refresh">Try again</button></div>
        </div>`;
    } else if (data) {
      const list = data.suggestions || [];
      const visible = showAll ? list : list.slice(0, DEFAULT_VISIBLE);
      const hiddenCount = list.length - visible.length;
      const refreshError = error
        ? `<div class="notice notice-error" role="alert"><strong>Refresh failed.</strong> ${escapeHtml(error)}</div>`
        : "";
      const cards = visible.length
        ? visible.map(renderCard).join("")
        : `<p class="muted small">No suggestions available.</p>`;
      const toggle = list.length > DEFAULT_VISIBLE
        ? `<button type="button" class="btn btn-ghost btn-small" data-sg-action="toggle">${showAll ? "Show fewer" : `Show all ${list.length} models`}</button>`
        : "";
      body = `
        ${refreshError}
        ${renderMeta()}
        <div class="sg-grid">${cards}</div>
        ${toggle ? `<div class="sg-more">${toggle}</div>` : ""}`;
    } else {
      body = "";
    }

    root.innerHTML = `
      <section class="sg-section" aria-label="Suggested models for this machine">
        <div class="panel-head sg-head">
          <div>
            <h2>Suggested for your machine</h2>
            <p>Models that fit your memory and disk. Fit uses file size × 1.1 against usable memory: Great ≤ 60%, Fits ≤ 90%, Tight ≤ 100%, Too large above that. Change hardware values in <a href="#system">System</a>.</p>
          </div>
          <button type="button" class="btn" data-sg-action="refresh" ${loading ? "disabled" : ""}>${loading ? "Checking…" : "Refresh"}</button>
        </div>
        ${body}
      </section>`;
  }

  async function load() {
    loading = true;
    render();
    try {
      data = await api("/api/suggestions");
      error = "";
    } catch (err) {
      error = err && err.message ? err.message : String(err);
    } finally {
      loading = false;
      render();
    }
  }

  async function download(id) {
    if (busyId) return;
    const model = data && data.suggestions ? data.suggestions.find((item) => item.id === id) : null;
    if (!model) return;
    busyId = id;
    render();
    try {
      const result = await api("/api/huggingface/downloads", {
        method: "POST",
        body: { repo: model.repo, revision: "main", files: model.files, priority: false },
      });
      const count = Array.isArray(result.jobs) ? result.jobs.length : 0;
      toast(`Added ${count} ${count === 1 ? "download" : "downloads"} for ${model.name}.`, "success");
      for (const warning of result.warnings || []) toast(warning, "info");
      location.hash = "#downloads";
    } catch (err) {
      toast(err && err.message ? err.message : "Could not start the download.", "error");
    } finally {
      busyId = "";
      render();
    }
  }

  root.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-sg-action]") : null;
    if (!button) return;
    const action = button.dataset.sgAction || "";
    if (action === "refresh") load();
    else if (action === "toggle") {
      showAll = !showAll;
      render();
    } else if (action === "download") download(button.dataset.id || "");
  });

  // System tab saves overrides through hydra.updateConfig, so reload on config changes.
  hydra.onConfigChange(() => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      load();
    }, 200);
  });

  render();
  await load();
}
