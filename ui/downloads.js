// Downloads panel: download settings only (bandwidth limits and parallelism).
// Download buttons live on model cards, and progress bars show on those cards.

export async function mount(root, hydra) {
  const { toast } = hydra;

  root.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>Downloads</h2>
        <p>Download settings for bandwidth and parallelism. Download buttons live on model cards in Models, Library and Online. Each running download shows its progress bar right on its card.</p>
      </div>
    </div>

    <div class="dl-settings-layout">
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

      <aside class="dl-settings-side" aria-label="Download help">
        <section class="card dl-guide-card">
          <header class="card-head">
            <div>
              <h3>Where downloads happen</h3>
              <p class="muted small">Start a download or pull from a model card. Its progress bar stays on that card.</p>
            </div>
          </header>
          <div class="dl-guide-links">
            <a class="btn btn-primary btn-small" href="#models">Browse models</a>
            <a class="btn btn-ghost btn-small" href="#library">Open library</a>
            <a class="btn btn-ghost btn-small" href="#online">Online models</a>
          </div>
          <p class="muted small">You can pause, resume or cancel a download right from its card. Finished downloads are saved straight to their model folders.</p>
        </section>

        <section class="card dl-guide-card">
          <header class="card-head">
            <div>
              <h3>How limits work</h3>
            </div>
          </header>
          <ul class="dl-tips">
            <li>Priority downloads start first and use the priority rate.</li>
            <li>The total limit covers all running downloads together.</li>
            <li>If you change the per-download rate, the priority rate follows at 2× until you set it yourself.</li>
            <li>Set "No limit" to remove all bandwidth limits.</li>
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
