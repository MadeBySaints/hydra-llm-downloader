// Model suggestions for this machine, mounted into #suggestions-root above the Models panel.
// Downloads start from the cards and show their progress bar on the card.

const ACTIVE_JOB_STATUSES = new Set(["queued", "running", "paused"]);

const ICONS = {
  refresh: `<svg class="mm-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3"/></svg>`,
  external: `<svg class="mm-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/></svg>`,
  chevron: `<svg class="mm-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m4 6 4 4 4-4"/></svg>`,
  alert: `<svg class="mm-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 2 14 13H2L8 2Z"/><path d="M8 6v3.5M8 11.3h.01"/></svg>`,
  box: `<svg class="mm-icon" viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 1.8 14 5v6L8 14.2 2 11V5l6-3.2ZM2 5l6 3.2L14 5M8 8.2v6"/></svg>`,
};

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, formatGB, formatMBps } = hydra;

  const RATING_BADGE = { great: "badge-ok", fits: "badge-info", tight: "badge-warn", "too-large": "badge-muted" };
  const DEFAULT_VISIBLE = 4;

  let data = null;
  let error = "";
  let loading = true;
  let showAll = false;
  let busyId = "";
  let refreshTimer = null;
  let downloads = [];
  let downloadPollTimer = null;
  let downloadsInFlight = false;

  function memoryKind() {
    return data.system.memorySource === "gpu" ? "VRAM" : "RAM";
  }

  function hfPageUrl(repo) {
    return `https://huggingface.co/${String(repo)
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/")}`;
  }

  // -------------------------------------------------------------------------
  // Download progress on cards
  // -------------------------------------------------------------------------

  function jobsForRepo(repo) {
    return (downloads || []).filter((job) => job && job.model === repo);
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
        meta = `${formatBytes(doneBytes)} downloaded so far.`;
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
        meta = "Cancelled.";
      } else {
        return "";
      }
    }

    const runningCount = active.filter((job) => job.status === "running").length;
    const pausedCount = active.filter((job) => job.status === "paused").length;
    const controls = [];
    if (runningCount > 0) {
      controls.push(
        `<button type="button" class="btn btn-ghost btn-small" data-sg-dl="pause" data-repo="${escapeHtml(repo)}">Pause</button>`,
      );
    }
    if (pausedCount > 0) {
      controls.push(
        `<button type="button" class="btn btn-ghost btn-small" data-sg-dl="resume" data-repo="${escapeHtml(repo)}">Resume</button>`,
      );
    }
    if (active.length > 0) {
      controls.push(
        `<button type="button" class="btn btn-danger btn-small" data-sg-dl="cancel" data-repo="${escapeHtml(repo)}">Cancel</button>`,
      );
    }
    const width = percent === null ? 0 : percent;
    return `
      <div class="mm-progress-block">
        <div class="mm-progress-head">
          <span class="badge ${badgeClass}"><span class="mm-dot" aria-hidden="true"></span>${escapeHtml(label)}</span>
          ${meta ? `<span class="muted small mm-progress-meta">${escapeHtml(meta)}</span>` : ""}
        </div>
        <div class="mm-progress ${indeterminate ? "is-indeterminate" : ""}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent ?? 0)}" aria-label="Download progress for ${escapeHtml(repo)}">
          <span class="mm-progress-fill ${fillClass}" style="width:${width.toFixed(1)}%"></span>
        </div>
        ${errorText ? `<div class="mm-progress-error small" role="alert">${escapeHtml(errorText)}</div>` : ""}
        ${controls.length ? `<div class="mm-progress-actions">${controls.join("")}</div>` : ""}
      </div>`;
  }

  function progressSlotHtml(repo) {
    return `<div class="mm-progress-slot" data-sg-repo="${escapeHtml(repo)}">${downloadProgressHtml(repo)}</div>`;
  }

  function updateProgressSlots() {
    for (const slot of root.querySelectorAll("[data-sg-repo]")) {
      slot.innerHTML = downloadProgressHtml(slot.dataset.sgRepo || "");
    }
  }

  function hasLiveDownloads() {
    return (downloads || []).some((job) => job && (job.status === "running" || job.status === "queued"));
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
      downloads = snapshot && Array.isArray(snapshot.jobs) ? snapshot.jobs : [];
      updateProgressSlots();
    } catch {
      // Keep the last snapshot; the next poll or action tries again.
    } finally {
      downloadsInFlight = false;
      scheduleDownloadPoll();
    }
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
      } catch (err) {
        toast(err && err.message ? err.message : "Could not update the download.", "error");
      }
    }
    await refreshDownloads();
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  function renderMeta() {
    const system = data.system;
    const isGpu = system.memorySource === "gpu";
    const memoryValue = `${formatGB(system.usableMemoryGB)} ${isGpu ? "VRAM" : "RAM"}`;
    const fullLabel = String(system.memoryLabel || memoryValue);
    const device = isGpu
      ? fullLabel.replace(/\s*\([^)]*\)\s*$/, "").trim() || "GPU"
      : "System memory";
    const manual = system.overridesApplied && system.overridesApplied.length > 0
      ? `<span class="badge badge-manual" title="Hardware values entered by hand in System.">manual values</span>`
      : "";
    return `
      <div class="sg-meta">
        <span class="mm-metric" title="${escapeHtml(fullLabel)}">
          <span class="mm-dot ${isGpu ? "mm-dot-info" : "mm-dot-muted"}" aria-hidden="true"></span>
          <span class="mm-metric-label">Usable memory</span>
          <strong>${escapeHtml(memoryValue)}</strong>
          <span class="mm-metric-sub">${escapeHtml(device)}</span>
        </span>
        <span class="mm-metric">
          <span class="mm-metric-label">Free disk</span>
          <strong>${escapeHtml(formatGB(system.freeDiskGB))}</strong>
          <span class="mm-metric-sub">on the data volume</span>
        </span>
        ${manual}
      </div>`;
  }

  function renderLegend() {
    return `
      <div class="sg-legend" aria-label="Fit scale">
        <span class="sg-legend-item"><span class="mm-dot mm-dot-ok" aria-hidden="true"></span>Great ≤ 60%</span>
        <span class="sg-legend-item"><span class="mm-dot mm-dot-info" aria-hidden="true"></span>Fits ≤ 90%</span>
        <span class="sg-legend-item"><span class="mm-dot mm-dot-warn" aria-hidden="true"></span>Tight ≤ 100%</span>
        <span class="sg-legend-item"><span class="mm-dot mm-dot-muted" aria-hidden="true"></span>Too large</span>
        <span class="sg-legend-note" title="Needed memory is the model file size plus 10% headroom for context and overhead.">Needs = size × 1.1</span>
        <a class="sg-legend-link" href="#system">Change hardware values</a>
      </div>`;
  }

  function renderCard(model) {
    const badge = RATING_BADGE[model.rating] || "badge-muted";
    const kind = memoryKind();
    const usable = formatGB(data.system.usableMemoryGB);
    const percent = typeof model.percentOfMemory === "number"
      ? `${model.percentOfMemory}% of ${usable} ${kind}`
      : "memory unknown";
    const memorySub = model.diskShort ? `Not enough free disk · ${percent}` : percent;
    const needed = formatBytes(model.memoryNeededGB * 1024 ** 3);
    const filesBadge = model.files.length > 1 ? `<span class="badge badge-muted">${model.files.length} files</span>` : "";
    const busy = busyId === model.id;
    const active = jobsForRepo(model.repo).filter(isActiveJob);
    const disabled = busy || active.length > 0;
    const buttonLabel = busy ? "Queueing…" : active.length > 0 ? "Downloading…" : "Download";
    const page = hfPageUrl(model.repo);
    return `
      <article class="card sg-card">
        <header class="sg-card-head">
          <div class="sg-title-block">
            <h3 class="sg-title"><a href="${escapeHtml(page)}" target="_blank" rel="noopener noreferrer" title="Open ${escapeHtml(model.repo)} on huggingface.co">${escapeHtml(model.name)}</a></h3>
            <p class="sg-repo" title="${escapeHtml(model.repo)}">${escapeHtml(model.repo)}</p>
          </div>
          <span class="badge ${badge} sg-fit-badge"><span class="mm-dot" aria-hidden="true"></span>${escapeHtml(model.ratingLabel)}</span>
        </header>
        <p class="sg-summary">${escapeHtml(model.summary)}</p>
        <dl class="mm-facts">
          <div class="mm-fact">
            <dt>Download</dt>
            <dd>${escapeHtml(formatBytes(model.sizeBytes))}<span class="mm-fact-sub">${escapeHtml(model.quant)} · ${escapeHtml(String(model.paramsB))}B params</span></dd>
          </div>
          <div class="mm-fact">
            <dt>Memory needed</dt>
            <dd>${escapeHtml(needed)}<span class="mm-fact-sub ${model.diskShort ? "mm-fact-warn" : ""}">${escapeHtml(memorySub)}</span></dd>
          </div>
        </dl>
        <div class="sg-tags">
          <span class="badge badge-muted">${escapeHtml(model.license)}</span>
          ${filesBadge}
        </div>
        ${progressSlotHtml(model.repo)}
        <footer class="sg-card-actions">
          <button type="button" class="btn btn-primary btn-small" data-sg-action="download" data-id="${escapeHtml(model.id)}" ${disabled ? "disabled" : ""}>${escapeHtml(buttonLabel)}</button>
          <a class="btn btn-ghost btn-small mm-open-link" href="${escapeHtml(page)}" target="_blank" rel="noopener noreferrer" title="Open ${escapeHtml(model.name)} on huggingface.co">Open page ${ICONS.external}</a>
        </footer>
      </article>`;
  }

  function skeletonCard() {
    return `
      <div class="card sg-card mm-skeleton-card" aria-hidden="true">
        <div class="mm-skeleton-line w75"></div>
        <div class="mm-skeleton-line w45 thin"></div>
        <div class="mm-skeleton-line w90"></div>
        <div class="mm-skeleton-grid"><span></span><span></span></div>
        <div class="mm-skeleton-line w35 thin"></div>
      </div>`;
  }

  function skeletonGrid() {
    return `
      <div class="sg-grid" aria-hidden="true">${Array.from({ length: DEFAULT_VISIBLE }, skeletonCard).join("")}</div>
      <p class="mm-sr-only" role="status">Checking this machine for models that fit…</p>`;
  }

  function render() {
    let body;
    if (loading && !data) {
      body = skeletonGrid();
    } else if (error && !data) {
      body = `
        <div class="notice notice-error mm-alert" role="alert">
          <span class="mm-alert-icon">${ICONS.alert}</span>
          <div class="mm-alert-body">
            <strong>Could not load suggestions.</strong> ${escapeHtml(error)}
            <div class="mm-alert-actions"><button type="button" class="btn btn-small" data-sg-action="refresh">Try again</button></div>
          </div>
        </div>`;
    } else if (data) {
      const list = data.suggestions || [];
      const visible = showAll ? list : list.slice(0, DEFAULT_VISIBLE);
      const refreshError = error
        ? `<div class="notice notice-error mm-alert" role="alert"><span class="mm-alert-icon">${ICONS.alert}</span><div class="mm-alert-body"><strong>Refresh failed.</strong> ${escapeHtml(error)}</div></div>`
        : "";
      const empty = list.length === 0
        ? `<div class="empty-state mm-empty-state">
            <div class="mm-empty-icon" aria-hidden="true">${ICONS.box}</div>
            <div class="mm-empty-copy">
              <h3 class="mm-empty-title">No suggestions right now</h3>
              <p>Could not recommend models for this machine. Check your hardware values in <a href="#system">System</a> and refresh.</p>
            </div>
          </div>`
        : "";
      const toggle = list.length > DEFAULT_VISIBLE
        ? `<button type="button" class="btn btn-small sg-more-btn" data-sg-action="toggle" aria-expanded="${showAll ? "true" : "false"}">${showAll ? "Show fewer" : `Show all ${list.length} models`}${ICONS.chevron}</button>`
        : "";
      body = `
        ${refreshError}
        ${renderMeta()}
        ${renderLegend()}
        ${empty}
        ${visible.length ? `<div class="sg-grid">${visible.map(renderCard).join("")}</div>` : ""}
        ${toggle ? `<div class="sg-more">${toggle}</div>` : ""}`;
    } else {
      body = "";
    }

    root.innerHTML = `
      <section class="sg-section" aria-label="Suggested models for this machine">
        <div class="panel-head sg-head">
          <div class="sg-headline">
            <span class="eyebrow">Start here</span>
            <h2>Suggested for your machine</h2>
            <p>Models ranked by how well they fit this PC's memory and disk.</p>
          </div>
          <button type="button" class="btn sg-refresh" data-sg-action="refresh" ${loading ? "disabled" : ""}>${loading ? `<span class="mm-spinner" aria-hidden="true"></span>Checking…` : `${ICONS.refresh}Refresh`}</button>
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
    if (jobsForRepo(model.repo).some(isActiveJob)) return;
    busyId = id;
    render();
    try {
      const result = await api("/api/huggingface/downloads", {
        method: "POST",
        body: { repo: model.repo, revision: "main", files: model.files, priority: false },
      });
      const count = Array.isArray(result.jobs) ? result.jobs.length : 0;
      toast(`Added ${count} ${count === 1 ? "download" : "downloads"} for ${model.name}. Progress shows on the card.`, "success");
      for (const warning of result.warnings || []) toast(warning, "info");
      await refreshDownloads();
    } catch (err) {
      toast(err && err.message ? err.message : "Could not start the download.", "error");
    } finally {
      busyId = "";
      render();
    }
  }

  root.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const dlButton = target.closest("[data-sg-dl]");
    if (dlButton) {
      void controlDownloads(dlButton.dataset.repo || "", dlButton.dataset.sgDl || "");
      return;
    }
    const button = target.closest("[data-sg-action]");
    if (!button) return;
    const action = button.dataset.sgAction || "";
    if (action === "refresh") void load();
    else if (action === "toggle") {
      showAll = !showAll;
      render();
    } else if (action === "download") void download(button.dataset.id || "");
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && hasLiveDownloads()) void refreshDownloads();
  });

  window.addEventListener("hashchange", () => {
    if (location.hash === "#models") void refreshDownloads();
  });

  // System tab saves overrides through hydra.updateConfig, so reload on config changes.
  hydra.onConfigChange(() => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void load();
    }, 200);
  });

  render();
  await load();
  await refreshDownloads();
}
