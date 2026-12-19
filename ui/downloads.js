// Downloads panel: bandwidth limits, priority, queue controls and live progress.

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, formatMBps } = hydra;

  root.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>Downloads</h2>
        <p>Queue, bandwidth limits and priority. Priority downloads start first and use their own rate (2× the per-download rate by default), drawing from the total limit before normal downloads.</p>
      </div>
    </div>

    <section class="card dl-limits-card" id="dl-limits-card">
      <header class="card-head">
        <div>
          <h3>Bandwidth and parallelism</h3>
          <p class="muted small">Limits are in MB/s (1 MB = 1,000,000 bytes). Changes apply to running downloads within a moment.</p>
        </div>
        <span class="badge badge-muted" id="dl-limit-summary">—</span>
      </header>
      <form id="dl-limits-form" class="dl-limits-form" novalidate>
        <label class="switch dl-unlimited">
          <input type="checkbox" id="dl-unlimited">
          <span>No limit (unlimited)</span>
        </label>
        <div class="dl-limit-grid">
          <label class="field">
            <span>Total MB/s</span>
            <input type="number" id="dl-total" min="0.001" max="100000" step="0.1" inputmode="decimal">
          </label>
          <label class="field">
            <span>Per download MB/s</span>
            <input type="number" id="dl-per" min="0.001" max="100000" step="0.1" inputmode="decimal">
          </label>
          <label class="field">
            <span>Priority MB/s <span class="muted small">(default 2× per-download)</span></span>
            <input type="number" id="dl-priority" min="0.001" max="100000" step="0.1" inputmode="decimal">
          </label>
          <label class="field">
            <span>Parallel downloads (1–10)</span>
            <input type="number" id="dl-parallel" min="1" max="10" step="1" inputmode="numeric">
          </label>
        </div>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary" id="dl-limits-save">Save limits</button>
          <span class="form-error" id="dl-limits-error" role="alert"></span>
        </div>
      </form>
    </section>

    <section class="card dl-queue-card">
      <header class="card-head">
        <div>
          <h3>Queue</h3>
          <div id="dl-summary" class="dl-summary muted small"></div>
        </div>
        <button type="button" class="btn btn-ghost btn-small" data-dl-action="clear" id="dl-clear" disabled>Clear finished</button>
      </header>
      <div id="dl-jobs"><p class="loading">Loading downloads…</p></div>
    </section>
  `;

  const els = {
    form: root.querySelector("#dl-limits-form"),
    unlimited: root.querySelector("#dl-unlimited"),
    total: root.querySelector("#dl-total"),
    per: root.querySelector("#dl-per"),
    priority: root.querySelector("#dl-priority"),
    parallel: root.querySelector("#dl-parallel"),
    save: root.querySelector("#dl-limits-save"),
    error: root.querySelector("#dl-limits-error"),
    limitSummary: root.querySelector("#dl-limit-summary"),
    summary: root.querySelector("#dl-summary"),
    jobs: root.querySelector("#dl-jobs"),
    clear: root.querySelector("#dl-clear"),
  };

  const FIELDS = {
    unlimited: els.unlimited,
    totalMBps: els.total,
    perDownloadMBps: els.per,
    priorityMBps: els.priority,
    maxParallel: els.parallel,
  };
  const RATE_FIELDS = [els.total, els.per, els.priority];
  const dirty = new Set();
  let snapshot = null;
  let queueError = "";
  let pollTimer = null;
  let destroyed = false;

  // -------------------------------------------------------------------------
  // Limits form
  // -------------------------------------------------------------------------

  function updateRateDisabled() {
    const unlimited = els.unlimited.checked;
    for (const input of RATE_FIELDS) input.disabled = unlimited;
  }

  function syncLimits(config, { force = false } = {}) {
    if (!config) return;
    if (!force && dirty.size > 0) return;
    if (!force && els.form.contains(document.activeElement)) return;
    const limits = config.limits || {};
    els.unlimited.checked = Boolean(limits.unlimited);
    els.total.value = limits.totalMBps != null ? String(limits.totalMBps) : "";
    els.per.value = limits.perDownloadMBps != null ? String(limits.perDownloadMBps) : "";
    els.priority.value = limits.priorityMBps != null ? String(limits.priorityMBps) : "";
    els.parallel.value = config.maxParallel != null ? String(config.maxParallel) : "";
    if (force) dirty.clear();
    updateRateDisabled();
    els.limitSummary.textContent = limits.unlimited
      ? "Unlimited"
      : `${limits.totalMBps} MB/s total`;
  }

  for (const [field, element] of Object.entries(FIELDS)) {
    element.addEventListener("input", () => dirty.add(field));
    element.addEventListener("change", () => dirty.add(field));
  }
  els.unlimited.addEventListener("change", () => {
    dirty.add("unlimited");
    updateRateDisabled();
  });

  els.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    els.error.textContent = "";
    const patch = {};
    const limitsPatch = {};

    try {
      const unlimited = els.unlimited.checked;
      if (dirty.has("unlimited")) limitsPatch.unlimited = unlimited;

      const readRate = (element, label) => {
        const value = Number(element.value);
        if (!Number.isFinite(value) || value <= 0 || value > 100000) {
          throw new Error(`${label} must be a number greater than 0 and at most 100000.`);
        }
        return value;
      };

      if (dirty.has("totalMBps")) limitsPatch.totalMBps = readRate(els.total, "Total MB/s");
      // When the user edited Per-download but not Priority, send only
      // perDownloadMBps: the server then moves Priority to 2x if it was still
      // following that default, and keeps a custom Priority value.
      if (dirty.has("perDownloadMBps")) limitsPatch.perDownloadMBps = readRate(els.per, "Per-download MB/s");
      if (dirty.has("priorityMBps")) limitsPatch.priorityMBps = readRate(els.priority, "Priority MB/s");
      if (Object.keys(limitsPatch).length > 0) patch.limits = limitsPatch;

      if (dirty.has("maxParallel")) {
        const value = Number(els.parallel.value);
        if (!Number.isInteger(value) || value < 1 || value > 10) {
          throw new Error("Parallel downloads must be a whole number from 1 to 10.");
        }
        patch.maxParallel = value;
      }
    } catch (error) {
      els.error.textContent = error.message;
      return;
    }

    if (Object.keys(patch).length === 0) {
      toast("No limit changes to save.", "info");
      return;
    }

    els.save.disabled = true;
    try {
      const updated = await hydra.updateConfig(patch);
      dirty.clear();
      syncLimits(updated, { force: true });
      await refresh();
      toast("Limits saved. They apply to running downloads within a moment.", "success");
    } catch (error) {
      els.error.textContent = error.message || "Could not save the limits.";
      toast(els.error.textContent, "error");
    } finally {
      els.save.disabled = false;
    }
  });

  // -------------------------------------------------------------------------
  // Queue
  // -------------------------------------------------------------------------

  const STATUS_LABELS = {
    queued: "Queued",
    running: "Downloading",
    paused: "Paused",
    done: "Done",
    error: "Error",
    cancelled: "Cancelled",
  };
  const STATUS_BADGES = {
    queued: "badge-muted",
    running: "badge-info",
    paused: "badge-warn",
    done: "badge-ok",
    error: "badge-danger",
    cancelled: "badge-muted",
  };
  const PROVIDER_NAMES = {
    huggingface: "Hugging Face",
    ollama: "Ollama",
    llamacpp: "llama.cpp",
    modelscope: "ModelScope",
  };

  function statusInfo(job) {
    if (job.status === "running" && job.phase === "verifying") {
      return { label: "Verifying", cls: "badge-info" };
    }
    return { label: STATUS_LABELS[job.status] || job.status, cls: STATUS_BADGES[job.status] || "badge-muted" };
  }

  function actionButtons(job) {
    const id = escapeHtml(job.id);
    const buttons = [];
    const add = (action, label, cls = "btn btn-small btn-ghost") => {
      buttons.push(`<button type="button" class="${cls}" data-dl-action="${action}" data-id="${id}">${label}</button>`);
    };
    if (job.status === "queued" || job.status === "running") {
      add("priority", job.priority ? "Make normal" : "Make priority");
      add("pause", "Pause");
      add("delete", "Cancel", "btn btn-small btn-danger");
    } else if (job.status === "paused") {
      add("resume", "Resume", "btn btn-small btn-primary");
      add("delete", "Cancel", "btn btn-small btn-danger");
    } else if (job.status === "error" || job.status === "cancelled") {
      add("retry", "Retry", "btn btn-small btn-primary");
      add("delete", "Remove");
    } else if (job.status === "done") {
      add("delete", "Remove");
    }
    return buttons.join("");
  }

  function jobMetaLine(job) {
    const done = Number(job.bytesDone) || 0;
    const total = Number(job.bytesTotal) || 0;
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 1000) / 10) : 0;
    if (job.status === "running" && job.phase === "verifying") {
      return `Download complete (${escapeHtml(formatBytes(done))}). Checking the SHA-256 digest…`;
    }
    if (job.status === "running") {
      return `${escapeHtml(formatBytes(done))} / ${total > 0 ? escapeHtml(formatBytes(total)) : "unknown size"} · ${pct}% · ${escapeHtml(formatMBps((Number(job.speedBps) || 0) / 1e6))}`;
    }
    if (job.status === "queued") return "Waiting for a free slot.";
    if (job.status === "paused") return `${escapeHtml(formatBytes(done))} downloaded so far. Resume continues from here.`;
    if (job.status === "done") return `${escapeHtml(formatBytes(done))} · ${total > 0 ? "100% · " : ""}Saved to disk.`;
    if (job.status === "error") return `Failed after ${escapeHtml(formatBytes(done))}${total > 0 ? ` of ${escapeHtml(formatBytes(total))}` : ""}. Retry continues from the partial file when possible.`;
    if (job.status === "cancelled") return "Cancelled. Partial file removed.";
    return "";
  }

  function jobHtml(job) {
    const status = statusInfo(job);
    const done = Number(job.bytesDone) || 0;
    const total = Number(job.bytesTotal) || 0;
    const pct = job.status === "done" ? 100 : total > 0 ? Math.min(100, Math.max(0, (done / total) * 100)) : 0;
    const indeterminate = job.status === "running" && job.phase !== "verifying" && total <= 0;
    const fillClass = job.status === "error" ? "is-error" : job.status === "done" ? "is-done" : job.status === "paused" ? "is-paused" : "";
    const providerName = PROVIDER_NAMES[job.provider] || job.provider;

    return `
      <article class="dl-job" data-job="${escapeHtml(job.id)}">
        <div class="dl-job-top">
          <div class="dl-job-title">
            <span class="provider-dot provider-${escapeHtml(job.provider)}" aria-hidden="true"></span>
            <div class="dl-job-names">
              <div class="dl-job-model">${escapeHtml(job.model)}</div>
              <div class="dl-job-file muted small"><code>${escapeHtml(job.file)}</code></div>
            </div>
          </div>
          <div class="dl-job-badges">
            <span class="badge badge-muted">${escapeHtml(providerName)}</span>
            ${job.priority ? `<span class="badge badge-manual">Priority</span>` : ""}
            <span class="badge ${status.cls}">${escapeHtml(status.label)}</span>
          </div>
        </div>
        <div class="dl-progress ${indeterminate ? "is-indeterminate" : ""}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}" aria-label="Download progress">
          <span class="dl-progress-fill ${fillClass}" style="width:${pct.toFixed(1)}%"></span>
        </div>
        <div class="dl-job-meta small">${jobMetaLine(job)}</div>
        ${job.error ? `<div class="notice notice-error dl-job-error" role="alert">${escapeHtml(job.error)}</div>` : ""}
        <div class="dl-job-footer">
          <div class="dl-job-target muted small">Saves to <code title="${escapeHtml(job.targetPath)}">${escapeHtml(job.targetPath)}</code>${job.verified === true ? ` · <span class="badge badge-ok">SHA-256 verified</span>` : ""}</div>
          <div class="dl-job-actions">${actionButtons(job)}</div>
        </div>
      </article>`;
  }

  function renderQueue() {
    const finished = snapshot && snapshot.counts
      ? (snapshot.counts.done || 0) + (snapshot.counts.error || 0) + (snapshot.counts.cancelled || 0)
      : 0;
    els.clear.disabled = finished === 0;

    if (!snapshot) {
      els.summary.textContent = "";
      els.jobs.innerHTML = queueError
        ? `<div class="notice notice-error" role="alert"><strong>Could not load the queue.</strong> ${escapeHtml(queueError)} <div class="notice-actions"><button type="button" class="btn btn-small" data-dl-action="refresh">Try again</button></div></div>`
        : `<p class="loading">Loading downloads…</p>`;
      return;
    }

    const counts = snapshot.counts || {};
    els.summary.textContent =
      `${counts.running || 0} running · ${counts.queued || 0} queued · ${counts.paused || 0} paused · ${counts.done || 0} done · ${formatMBps((Number(snapshot.totalSpeedBps) || 0) / 1e6)} total`;

    if (!Array.isArray(snapshot.jobs) || snapshot.jobs.length === 0) {
      els.jobs.innerHTML = `
        <div class="empty-state">
          <h2>No downloads yet</h2>
          <p>Find a model in <a href="#models">Models</a>, select the files you want and press Download.</p>
        </div>`;
      return;
    }

    const notice = queueError
      ? `<div class="notice notice-error" role="alert">${escapeHtml(queueError)}</div>`
      : "";
    els.jobs.innerHTML = `${notice}<div class="dl-jobs">${snapshot.jobs.map(jobHtml).join("")}</div>`;
  }

  function hasActive() {
    return Boolean(snapshot && Array.isArray(snapshot.jobs) && snapshot.jobs.some((job) => job.status === "running" || job.status === "queued"));
  }

  function schedulePoll() {
    if (destroyed || pollTimer || !hasActive()) return;
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      await refresh();
    }, 500);
  }

  async function refresh() {
    if (destroyed) return;
    try {
      snapshot = await api("/api/downloads");
      queueError = "";
    } catch (error) {
      queueError = error.message || "Could not load downloads.";
      if (!snapshot) snapshot = null;
    }
    renderQueue();
    schedulePoll();
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  root.addEventListener("click", async (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-dl-action]") : null;
    if (!target) return;
    const action = target.dataset.dlAction;
    const id = target.dataset.id || "";

    if (action === "clear") {
      target.disabled = true;
      try {
        const result = await api("/api/downloads/clear", { method: "POST" });
        toast(`Cleared ${result.removed || 0} finished ${(result.removed || 0) === 1 ? "item" : "items"}.`, "success");
      } catch (error) {
        toast(error.message || "Could not clear finished downloads.", "error");
      }
      await refresh();
      return;
    }
    if (action === "refresh") {
      await refresh();
      return;
    }

    const job = snapshot && Array.isArray(snapshot.jobs) ? snapshot.jobs.find((item) => item.id === id) : null;
    if (!job) return;

    if (action === "delete" && (job.status === "running" || job.status === "paused" || job.status === "queued")) {
      if (!window.confirm("Cancel this download and delete its partial file?")) return;
    }

    if (target instanceof HTMLButtonElement) target.disabled = true;
    try {
      if (action === "priority") {
        await api(`/api/downloads/${encodeURIComponent(id)}`, { method: "PATCH", body: { priority: !job.priority } });
        toast(job.priority ? "Priority removed." : "Priority set: this download now uses the priority rate.", "success");
      } else if (action === "pause" || action === "resume" || action === "retry") {
        await api(`/api/downloads/${encodeURIComponent(id)}`, { method: "PATCH", body: { action } });
      } else if (action === "delete") {
        const result = await api(`/api/downloads/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (result.removed) toast("Download removed from the list.", "success");
        else toast("Download cancelled. Partial file removed.", "success");
      }
    } catch (error) {
      toast(error.message || "Action failed.", "error");
    }
    await refresh();
  });

  hydra.onConfigChange((config) => {
    syncLimits(config);
  });

  hydra.registerPanel("downloads", {
    onShow: async () => {
      try {
        syncLimits(await hydra.getConfig(true));
      } catch {
        // The limits form shows its own error when saving.
      }
      await refresh();
    },
  });

  // -------------------------------------------------------------------------
  // Start
  // -------------------------------------------------------------------------

  try {
    syncLimits(await hydra.getConfig(true));
  } catch (error) {
    els.error.textContent = error.message || "Could not load the limits.";
  }
  await refresh();
}
