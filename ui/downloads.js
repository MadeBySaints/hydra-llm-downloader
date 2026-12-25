// Downloads panel: download settings only (bandwidth limits and parallelism).
// Download buttons live on model cards, and progress bars show on those cards.

const ICON_ATTRS =
  'viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"';

const GUIDE_ICON_FOLDER = `<svg ${ICON_ATTRS}><path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3l2 2h7a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-9Z"/></svg>`;
const GUIDE_ICON_SLIDERS = `<svg ${ICON_ATTRS}><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>`;

export async function mount(root, hydra) {
  const { toast } = hydra;
  root.classList.add("dl-page");

  root.innerHTML = `
    <div class="panel-head dl-head">
      <div>
        <p class="eyebrow">Settings</p>
        <h2>Downloads</h2>
        <p>Set speed limits and parallel downloads. Download and pull buttons live on model cards, and each running job shows its progress bar on its card.</p>
      </div>
    </div>

    <div class="dl-settings-layout">
      <section class="card dl-limits-card" id="dl-limits-card">
        <header class="dl-card-head">
          <div class="dl-card-head-copy">
            <p class="eyebrow">Bandwidth</p>
            <h3>Speed and parallel downloads</h3>
            <p class="muted small">Limits use MB/s (1 MB = 1,000,000 bytes). Saved changes apply to running downloads within a moment.</p>
          </div>
          <span class="badge badge-muted dl-summary-badge" id="dl-limit-summary">—</span>
        </header>
        <form id="dl-limits-form" class="dl-limits-form" novalidate>
          <label class="dl-switch" for="dl-unlimited">
            <span class="dl-switch-copy">
              <strong>No limit (unlimited)</strong>
              <span class="muted small" id="dl-unlimited-hint">Remove all speed limits. The speed fields below turn off while this is on.</span>
            </span>
            <span class="dl-switch-ctl">
              <input type="checkbox" id="dl-unlimited" role="switch" aria-describedby="dl-unlimited-hint">
              <span class="dl-switch-track" aria-hidden="true"></span>
            </span>
          </label>
          <div class="dl-limit-grid">
            <div class="field dl-field">
              <label class="dl-field-label" for="dl-total">Total limit</label>
              <div class="dl-input-wrap">
                <input type="number" id="dl-total" min="0.001" max="100000" step="0.1" inputmode="decimal" aria-describedby="dl-total-hint">
                <span class="dl-unit" aria-hidden="true">MB/s</span>
              </div>
              <span class="dl-hint muted small" id="dl-total-hint">All running downloads together.</span>
            </div>
            <div class="field dl-field">
              <label class="dl-field-label" for="dl-per">Per download</label>
              <div class="dl-input-wrap">
                <input type="number" id="dl-per" min="0.001" max="100000" step="0.1" inputmode="decimal" aria-describedby="dl-per-hint">
                <span class="dl-unit" aria-hidden="true">MB/s</span>
              </div>
              <span class="dl-hint muted small" id="dl-per-hint">Limit for each download on its own.</span>
            </div>
            <div class="field dl-field">
              <label class="dl-field-label" for="dl-priority">Priority limit</label>
              <div class="dl-input-wrap">
                <input type="number" id="dl-priority" min="0.001" max="100000" step="0.1" inputmode="decimal" aria-describedby="dl-priority-hint">
                <span class="dl-unit" aria-hidden="true">MB/s</span>
              </div>
              <span class="dl-hint muted small" id="dl-priority-hint">Follows 2× per download until you set it.</span>
            </div>
            <div class="field dl-field">
              <label class="dl-field-label" for="dl-parallel">Parallel downloads</label>
              <div class="dl-input-wrap">
                <input type="number" id="dl-parallel" min="1" max="10" step="1" inputmode="numeric" aria-describedby="dl-parallel-hint">
                <span class="dl-unit" aria-hidden="true">at once</span>
              </div>
              <span class="dl-hint muted small" id="dl-parallel-hint">From 1 to 10 downloads running at once.</span>
            </div>
          </div>
          <div class="dl-form-actions">
            <button type="submit" class="btn btn-primary" id="dl-limits-save">Save limits</button>
            <span class="dl-save-state muted small" id="dl-save-state" role="status" aria-live="polite"></span>
            <span class="form-error dl-form-error" id="dl-limits-error" role="alert"></span>
          </div>
        </form>
      </section>

      <aside class="dl-settings-side" aria-label="Download help">
        <section class="card dl-guide-card">
          <header class="dl-guide-head">
            <span class="dl-guide-icon" aria-hidden="true">${GUIDE_ICON_FOLDER}</span>
            <div>
              <h3>Where downloads happen</h3>
              <p class="muted small">Start a download or pull from a model card. Its progress bar stays on that card.</p>
            </div>
          </header>
          <div class="dl-guide-links">
            <a class="btn btn-small dl-quick-link" href="#models">Browse models</a>
            <a class="btn btn-small dl-quick-link" href="#library">Open library</a>
            <a class="btn btn-small dl-quick-link" href="#online">Online models</a>
          </div>
          <p class="dl-guide-note muted small">Pause, resume or cancel any download from its card. Finished files go straight to your model folders.</p>
        </section>

        <section class="card dl-guide-card">
          <header class="dl-guide-head">
            <span class="dl-guide-icon" aria-hidden="true">${GUIDE_ICON_SLIDERS}</span>
            <div>
              <h3>How limits work</h3>
              <p class="muted small">A quick guide to the fields on the left.</p>
            </div>
          </header>
          <ul class="dl-tips">
            <li>Priority downloads start first and use the priority rate.</li>
            <li>The total limit covers all running downloads together.</li>
            <li>The priority rate follows 2× the per-download rate until you set it yourself.</li>
            <li>Turn on <strong>No limit</strong> to remove every speed limit.</li>
          </ul>
        </section>
      </aside>
    </div>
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
    saveState: root.querySelector("#dl-save-state"),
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

  function updateRateDisabled() {
    const unlimited = els.unlimited.checked;
    for (const input of RATE_FIELDS) input.disabled = unlimited;
    els.form.classList.toggle("is-unlimited", unlimited);
  }

  function updateSaveState() {
    if (!els.saveState) return;
    const hasChanges = dirty.size > 0;
    els.saveState.textContent = hasChanges ? "Unsaved changes" : "Up to date";
    els.saveState.classList.toggle("is-dirty", hasChanges);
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
    if (limits.unlimited) els.limitSummary.textContent = "Unlimited";
    else if (limits.totalMBps != null) els.limitSummary.textContent = `${limits.totalMBps} MB/s total`;
    else els.limitSummary.textContent = "Limited";
    els.limitSummary.className = `badge dl-summary-badge ${limits.unlimited ? "badge-muted" : "badge-info"}`;
    updateSaveState();
  }

  for (const [field, element] of Object.entries(FIELDS)) {
    element.addEventListener("input", () => {
      dirty.add(field);
      updateSaveState();
    });
    element.addEventListener("change", () => {
      dirty.add(field);
      updateSaveState();
    });
  }
  els.unlimited.addEventListener("change", () => {
    dirty.add("unlimited");
    updateRateDisabled();
    updateSaveState();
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

      if (dirty.has("totalMBps")) limitsPatch.totalMBps = readRate(els.total, "Total limit");
      // When the user edited Per-download but not Priority, send only
      // perDownloadMBps: the server then moves Priority to 2x if it was still
      // following that default, and keeps a custom Priority value.
      if (dirty.has("perDownloadMBps")) limitsPatch.perDownloadMBps = readRate(els.per, "Per-download limit");
      if (dirty.has("priorityMBps")) limitsPatch.priorityMBps = readRate(els.priority, "Priority limit");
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
      toast("Limits saved. They apply to running downloads within a moment.", "success");
    } catch (error) {
      els.error.textContent = error.message || "Could not save the limits.";
      toast(els.error.textContent, "error");
    } finally {
      els.save.disabled = false;
    }
  });

  hydra.onConfigChange((config) => {
    syncLimits(config);
  });

  function onShow() {
    return hydra
      .getConfig(true)
      .then((config) => syncLimits(config))
      .catch(() => {
        // The limits form shows its own error when saving.
      });
  }

  if (typeof hydra.registerPanel === "function") {
    hydra.registerPanel("downloads", { onShow });
  }

  // -------------------------------------------------------------------------
  // Start
  // -------------------------------------------------------------------------

  try {
    syncLimits(await hydra.getConfig(true));
  } catch (error) {
    els.error.textContent = error.message || "Could not load the limits.";
  }
}
