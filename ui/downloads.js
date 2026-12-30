// Downloads panel: ongoing download jobs with live progress, plus download
// settings (bandwidth limits and parallelism). Download buttons live on model
// cards, and progress bars also show on those cards.

const ICON_ATTRS =
  'viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"';

const GUIDE_ICON_FOLDER = `<svg ${ICON_ATTRS}><path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3l2 2h7a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-9Z"/></svg>`;
const GUIDE_ICON_SLIDERS = `<svg ${ICON_ATTRS}><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>`;

const LIVE_JOB_STATUSES = new Set(["running", "queued", "paused", "error"]);
const JOB_ORDER = { running: 0, paused: 1, error: 2, queued: 3 };

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const restSeconds = total % 60;
  if (minutes < 60) return `${minutes}m ${restSeconds}s`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return `${hours}h ${restMinutes}m`;
}

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, formatMBps } = hydra;
  root.classList.add("dl-page");

  root.innerHTML = `
    <div class="panel-head dl-head">
      <div>
        <p class="eyebrow">Downloads</p>
        <h2>Downloads</h2>
        <p>Watch ongoing downloads and their progress. Set speed limits and parallel downloads below. Download and pull buttons still live on model cards.</p>
      </div>
    </div>

    <section class="card dl-active-card" id="dl-active-card" aria-labelledby="dl-active-title">
      <header class="dl-card-head">
        <div class="dl-card-head-copy">
          <p class="eyebrow">Live</p>
          <h3 id="dl-active-title">Ongoing downloads</h3>
          <p class="muted small" id="dl-active-summary">Loading downloads…</p>
        </div>
        <span class="badge badge-muted dl-summary-badge" id="dl-active-badge">—</span>
      </header>
      <div class="dl-active-list" id="dl-active-list" aria-live="polite">
        <p class="loading">Loading downloads…</p>
      </div>
    </section>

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
        <div class="dl-switch-row">
          <label class="dl-switch" for="dl-resume-on-launch">
            <span class="dl-switch-copy">
              <strong>Resume interrupted downloads on launch</strong>
              <span class="muted small" id="dl-resume-hint">Downloads that were running when Hydra closed resume by themselves next time it starts. Downloads you paused by hand stay paused.</span>
            </span>
            <span class="dl-switch-ctl">
              <input type="checkbox" id="dl-resume-on-launch" role="switch" aria-describedby="dl-resume-hint">
              <span class="dl-switch-track" aria-hidden="true"></span>
            </span>
          </label>
        </div>
      </section>

      <aside class="dl-settings-side" aria-label="Download help">
        <section class="card dl-guide-card">
          <header class="dl-guide-head">
            <span class="dl-guide-icon" aria-hidden="true">${GUIDE_ICON_FOLDER}</span>
            <div>
              <h3>Where downloads happen</h3>
              <p class="muted small">Start a download or pull from a model card. Watch ongoing jobs in the list above.</p>
            </div>
          </header>
          <div class="dl-guide-links">
            <a class="btn btn-small dl-quick-link" href="#models">Browse models</a>
            <a class="btn btn-small dl-quick-link" href="#library">Open library</a>
            <a class="btn btn-small dl-quick-link" href="#online">Online models</a>
          </div>
          <p class="dl-guide-note muted small">Pause, resume or cancel a download from this list or from its card. Finished files go straight to your model folders.</p>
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
    resume: root.querySelector("#dl-resume-on-launch"),
    total: root.querySelector("#dl-total"),
    per: root.querySelector("#dl-per"),
    priority: root.querySelector("#dl-priority"),
    parallel: root.querySelector("#dl-parallel"),
    save: root.querySelector("#dl-limits-save"),
    error: root.querySelector("#dl-limits-error"),
    limitSummary: root.querySelector("#dl-limit-summary"),
    saveState: root.querySelector("#dl-save-state"),
    activeSummary: root.querySelector("#dl-active-summary"),
    activeBadge: root.querySelector("#dl-active-badge"),
    activeList: root.querySelector("#dl-active-list"),
  };

  // -------------------------------------------------------------------------
  // Ongoing downloads list
  // -------------------------------------------------------------------------

  let snapshot = null;
  let pulls = [];
  let loadError = "";
  let pollTimer = null;
  let inFlight = false;

  function isLiveJob(job) {
    return Boolean(job && LIVE_JOB_STATUSES.has(job.status));
  }

  function jobBadge(job) {
    if (job.status === "running") {
      return job.phase === "verifying"
        ? { label: "Checking file", badgeClass: "badge-info", fillClass: "" }
        : { label: "Downloading", badgeClass: "badge-info", fillClass: "" };
    }
    if (job.status === "paused") return { label: "Paused", badgeClass: "badge-warn", fillClass: "is-paused" };
    if (job.status === "error") return { label: "Failed", badgeClass: "badge-danger", fillClass: "is-error" };
    return { label: "Queued", badgeClass: "badge-muted", fillClass: "" };
  }

  function jobCheckDone(job) {
    if (typeof job.checkBytesDone !== "number" || !Number.isFinite(job.checkBytesDone)) return null;
    return Math.max(0, job.checkBytesDone);
  }

  function jobCheckPercent(job) {
    const total = Number(job.bytesTotal) || 0;
    const checked = jobCheckDone(job);
    if (total <= 0 || checked === null) return null;
    return Math.min(100, Math.max(0, (checked / total) * 100));
  }

  function jobPercent(job) {
    if (job.status === "running" && job.phase === "verifying") {
      const checkPercent = jobCheckPercent(job);
      if (checkPercent !== null) return checkPercent;
    }
    const done = Number(job.bytesDone) || 0;
    const total = Number(job.bytesTotal) || 0;
    if (total <= 0) return null;
    return Math.min(100, Math.max(0, (done / total) * 100));
  }

  function jobMeta(job) {
    const done = Number(job.bytesDone) || 0;
    const total = Number(job.bytesTotal) || 0;
    if (job.status === "running" && job.phase === "verifying") {
      const checked = jobCheckDone(job);
      const checkPercent = jobCheckPercent(job);
      if (checked !== null && checkPercent !== null) {
        const parts = ["Checking file integrity"];
        parts.push(`${formatBytes(checked)} / ${formatBytes(total)} checked`);
        parts.push(`${Math.round(checkPercent)}%`);
        const speed = Number(job.speedBps) || 0;
        if (speed > 0) {
          parts.push(formatMBps(speed / 1e6));
          if (total > checked) parts.push(`About ${formatDuration((total - checked) / speed)} left`);
        }
        return parts.join(" · ");
      }
    }
    const percent = jobPercent(job);
    const parts = [];
    if (total > 0) parts.push(`${formatBytes(done)} / ${formatBytes(total)}`);
    else if (done > 0) parts.push(formatBytes(done));
    if (percent !== null) parts.push(`${Math.round(percent)}%`);
    if (job.status === "running") {
      if (job.phase === "verifying") {
        parts.push("Checking file integrity");
      } else {
        const speed = Number(job.speedBps) || 0;
        if (speed > 0) parts.push(formatMBps(speed / 1e6));
      }
    } else if (job.status === "queued") {
      parts.push("Waiting for a free slot");
    }
    return parts.join(" · ");
  }

  function jobControlsSpec(job) {
    if (job.status === "running") {
      return [
        { control: "pause", label: "Pause", cls: "btn btn-ghost btn-small" },
        { control: "cancel", label: "Cancel", cls: "btn btn-danger btn-small" },
      ];
    }
    if (job.status === "paused") {
      return [
        { control: "resume", label: "Resume", cls: "btn btn-ghost btn-small" },
        { control: "cancel", label: "Cancel", cls: "btn btn-danger btn-small" },
      ];
    }
    if (job.status === "error") {
      return [
        { control: "retry", label: "Retry", cls: "btn btn-primary btn-small" },
        { control: "cancel", label: "Remove", cls: "btn btn-ghost btn-small" },
      ];
    }
    if (job.status === "queued") {
      return [{ control: "cancel", label: "Cancel", cls: "btn btn-ghost btn-small" }];
    }
    return [];
  }

  function buttonsHtml(specs, dataName, dataValue) {
    const value = escapeHtml(String(dataValue));
    return specs
      .map(
        (spec) =>
          `<button type="button" class="${spec.cls}" data-dl-control="${spec.control}" data-${dataName}="${value}">${spec.label}</button>`,
      )
      .join("");
  }

  function jobRowVm(job) {
    const badge = jobBadge(job);
    const percent = jobPercent(job);
    const indeterminate = job.status === "running" && job.phase !== "verifying" && percent === null;
    const width = percent === null ? (job.phase === "verifying" ? 100 : 0) : percent;
    const file = String(job.file || job.id || "file");
    const controls = jobControlsSpec(job);
    const errorText = job.status === "error" && job.error ? String(job.error) : "";
    return {
      key: `job:${job.id}`,
      jobAttr: String(job.id),
      statusClass: String(job.status),
      file,
      badgeClass: badge.badgeClass,
      badgeLabel: badge.label,
      indeterminate,
      ariaNow: Math.round(percent ?? 0),
      progressLabel: `Progress for ${file}`,
      fillClass: badge.fillClass,
      width: width.toFixed(1),
      meta: jobMeta(job),
      controlsKey: controls.map((spec) => `${spec.control}:${spec.label}`).join("|"),
      controlsHtml: buttonsHtml(controls, "dl-job", job.id),
      errorText,
    };
  }

  function pullRowVm(pull, index) {
    const running = pull.status === "running";
    const percent = typeof pull.percent === "number" && Number.isFinite(pull.percent)
      ? Math.min(100, Math.max(0, pull.percent))
      : null;
    const done = Number(pull.bytesDone) || 0;
    const total = Number(pull.bytesTotal) || 0;
    const parts = [];
    if (total > 0) parts.push(`${formatBytes(done)} / ${formatBytes(total)}`);
    else if (done > 0) parts.push(formatBytes(done));
    if (percent !== null) parts.push(`${Math.round(percent)}%`);
    if (running) {
      const speed = Number(pull.speedBps) || 0;
      if (speed > 0) parts.push(formatMBps(speed / 1e6));
      else if (parts.length === 0 && pull.statusText) parts.push(String(pull.statusText).slice(0, 80));
    }
    if (!running) parts.push(String(pull.status || "stopped"));
    const label = String(pull.model || "model");
    const indeterminate = running && percent === null && total <= 0;
    const width = percent !== null ? percent : 0;
    const hasControl = Boolean(running && pull.id);
    return {
      key: pull.id ? `pull:${pull.id}` : `pull-index:${index}`,
      statusClass: String(pull.status || "stopped"),
      file: label,
      badgeClass: running ? "badge-info" : pull.status === "error" ? "badge-danger" : "badge-muted",
      badgeLabel: running ? "Pulling" : pull.status === "error" ? "Pull failed" : "Stopped",
      indeterminate,
      ariaNow: Math.round(width),
      progressLabel: `Pull progress for ${label}`,
      fillClass: pull.status === "error" ? "is-error" : "",
      width: width.toFixed(1),
      meta: parts.join(" · "),
      controlsKey: hasControl ? "abort-pull" : "",
      controlsHtml: hasControl
        ? buttonsHtml([{ control: "abort-pull", label: "Stop waiting", cls: "btn btn-ghost btn-small" }], "dl-pull", pull.id)
        : "",
      errorText: pull.status === "error" && pull.error ? String(pull.error) : "",
    };
  }

  function jobLiveBytes(job) {
    if (job.status === "running" && job.phase === "verifying") {
      const checked = jobCheckDone(job);
      if (checked !== null) {
        const total = Number(job.bytesTotal) || 0;
        return total > 0 ? Math.min(total, checked) : checked;
      }
    }
    return Number(job.bytesDone) || 0;
  }

  function groupSummary(jobs) {
    const running = jobs.filter((job) => job.status === "running" && job.phase !== "verifying");
    const verifying = jobs.filter((job) => job.status === "running" && job.phase === "verifying");
    const queued = jobs.filter((job) => job.status === "queued");
    const paused = jobs.filter((job) => job.status === "paused");
    const failed = jobs.filter((job) => job.status === "error");
    if (running.length > 0) {
      return { label: "Downloading", badgeClass: "badge-info" };
    }
    if (verifying.length > 0) {
      return {
        label: verifying.length === 1 ? "Checking file" : "Checking files",
        badgeClass: "badge-info",
      };
    }
    if (paused.length > 0) return { label: "Paused", badgeClass: "badge-warn" };
    if (failed.length > 0 && queued.length === 0) return { label: "Failed", badgeClass: "badge-danger" };
    return { label: "Queued", badgeClass: "badge-muted" };
  }

  function groupControlsSpec(jobs) {
    const specs = [];
    if (jobs.some((job) => job.status === "running")) {
      specs.push({ control: "pause", label: "Pause all", cls: "btn btn-ghost btn-small" });
    }
    if (jobs.some((job) => job.status === "paused")) {
      specs.push({ control: "resume", label: "Resume all", cls: "btn btn-ghost btn-small" });
    }
    if (jobs.some((job) => job.status === "error")) {
      specs.push({ control: "retry", label: "Retry failed", cls: "btn btn-ghost btn-small" });
    }
    specs.push({ control: "cancel", label: "Cancel all", cls: "btn btn-danger btn-small" });
    return specs;
  }

  function groupVm(repo, jobs) {
    const badge = groupSummary(jobs);
    const sorted = [...jobs].sort((a, b) => {
      const orderDiff = (JOB_ORDER[a.status] ?? 9) - (JOB_ORDER[b.status] ?? 9);
      if (orderDiff !== 0) return orderDiff;
      return String(a.file || "").localeCompare(String(b.file || ""));
    });
    const doneBytes = jobs.reduce((sum, job) => sum + jobLiveBytes(job), 0);
    const totalBytes = jobs.reduce((sum, job) => sum + Math.max(0, Number(job.bytesTotal) || 0), 0);
    const percent = totalBytes > 0 ? Math.min(100, Math.max(0, (doneBytes / totalBytes) * 100)) : null;
    const runningCount = jobs.filter((job) => job.status === "running" && job.phase !== "verifying").length;
    const checkingJobs = jobs.filter((job) => job.status === "running" && job.phase === "verifying");
    const speed = jobs
      .filter((job) => job.status === "running" && job.phase !== "verifying")
      .reduce((sum, job) => sum + (Number(job.speedBps) || 0), 0);
    const checkSpeed = checkingJobs.reduce((sum, job) => sum + (Number(job.speedBps) || 0), 0);
    const parts = [];
    if (totalBytes > 0) parts.push(`${formatBytes(doneBytes)} / ${formatBytes(totalBytes)}`);
    if (percent !== null) parts.push(`${Math.round(percent)}%`);
    if (speed > 0) parts.push(formatMBps(speed / 1e6));
    if (speed > 0 && totalBytes > doneBytes) parts.push(`About ${formatDuration((totalBytes - doneBytes) / speed)} left`);
    if (checkingJobs.length > 0) parts.push(`${checkingJobs.length} checking`);
    if (checkSpeed > 0) parts.push(`${formatMBps(checkSpeed / 1e6)} checking`);
    parts.push(`${jobs.length} ${jobs.length === 1 ? "file" : "files"}`);
    const controls = groupControlsSpec(jobs);
    return {
      key: `repo:${repo}`,
      isPulls: false,
      title: repo,
      meta: parts.join(" · "),
      badgeClass: badge.badgeClass,
      badgeLabel: badge.label,
      indeterminate: percent === null && runningCount > 0,
      ariaNow: Math.round(percent ?? 0),
      progressLabel: `Overall progress for ${repo}`,
      width: (percent ?? 0).toFixed(1),
      controlsKey: controls.map((spec) => `${spec.control}:${spec.label}`).join("|"),
      controlsHtml: buttonsHtml(controls, "dl-group", repo),
      rows: sorted.map(jobRowVm),
    };
  }

  function pullsGroupVm(runningPulls) {
    return {
      key: "pulls",
      isPulls: true,
      title: "Ollama pulls",
      meta: `${runningPulls.length} ${runningPulls.length === 1 ? "pull" : "pulls"} in progress`,
      badgeClass: "badge-info",
      badgeLabel: "Pulling",
      rows: runningPulls.map((pull, index) => pullRowVm(pull, index)),
    };
  }

  // -------------------------------------------------------------------------
  // In-place list updates
  //
  // The list is built once and then patched node by node, keyed by repo and
  // job id. Polling ticks only change text, classes and bar widths, so scroll
  // positions, focus and hover stay where the user put them.
  // -------------------------------------------------------------------------

  const groupEls = new Map();
  let listMode = null;
  let emptyKey = "";

  function setText(el, value) {
    if (el && el.textContent !== value) el.textContent = value;
  }

  function setClass(el, value) {
    if (el && el.className !== value) el.className = value;
  }

  function setAttr(el, name, value) {
    if (el && el.getAttribute(name) !== value) el.setAttribute(name, value);
  }

  function setWidth(el, width) {
    if (!el) return;
    const value = Number(width);
    const current = parseFloat(el.style.width || "0");
    if (!Number.isFinite(current) || Math.abs(current - value) > 0.05) el.style.width = `${width}%`;
  }

  function createBadge() {
    const badge = document.createElement("span");
    badge.className = "badge badge-muted";
    const dot = document.createElement("span");
    dot.className = "mm-dot";
    dot.setAttribute("aria-hidden", "true");
    const label = document.createTextNode("");
    badge.append(dot, label);
    return { badge, label };
  }

  function createGroupEl(isPulls) {
    const el = document.createElement("article");
    el.className = "dl-group";
    const head = document.createElement("header");
    head.className = "dl-group-head";
    const copy = document.createElement("div");
    copy.className = "dl-group-copy";
    const title = document.createElement("h4");
    title.className = "dl-group-title";
    const meta = document.createElement("p");
    meta.className = "dl-group-meta muted small";
    copy.append(title, meta);
    const badge = createBadge();
    head.append(copy, badge.badge);
    el.append(head);

    let bar = null;
    let fill = null;
    let actions = null;
    if (!isPulls) {
      bar = document.createElement("div");
      bar.className = "mm-progress";
      bar.setAttribute("role", "progressbar");
      bar.setAttribute("aria-valuemin", "0");
      bar.setAttribute("aria-valuemax", "100");
      bar.setAttribute("aria-valuenow", "0");
      fill = document.createElement("span");
      fill.className = "mm-progress-fill";
      bar.append(fill);
      actions = document.createElement("div");
      actions.className = "dl-group-actions";
      el.append(bar, actions);
    }

    const list = document.createElement("ul");
    list.className = "dl-job-list";
    el.append(list);
    return {
      el,
      title,
      meta,
      badge: badge.badge,
      badgeLabel: badge.label,
      bar,
      fill,
      actions,
      actionsKey: null,
      list,
      rows: new Map(),
    };
  }

  function createJobRow() {
    const el = document.createElement("li");
    el.className = "dl-job";
    const head = document.createElement("div");
    head.className = "dl-job-head";
    const file = document.createElement("span");
    file.className = "dl-job-file";
    const badge = createBadge();
    head.append(file, badge.badge);

    const bar = document.createElement("div");
    bar.className = "mm-progress";
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-valuenow", "0");
    const fill = document.createElement("span");
    fill.className = "mm-progress-fill";
    bar.append(fill);

    const foot = document.createElement("div");
    foot.className = "dl-job-foot";
    const meta = document.createElement("span");
    meta.className = "dl-job-meta muted small";
    const actions = document.createElement("span");
    actions.className = "dl-job-actions";
    foot.append(meta, actions);
    el.append(head, bar, foot);
    return {
      el,
      file,
      badge: badge.badge,
      badgeLabel: badge.label,
      bar,
      fill,
      meta,
      actions,
      actionsKey: null,
      errorEl: null,
    };
  }

  function updateJobRow(row, vm) {
    setClass(row.el, `dl-job dl-job-${vm.statusClass}`);
    setText(row.file, vm.file);
    if (row.file.title !== vm.file) row.file.title = vm.file;
    setClass(row.badge, `badge ${vm.badgeClass}`);
    if (row.badgeLabel.nodeValue !== vm.badgeLabel) row.badgeLabel.nodeValue = vm.badgeLabel;
    setClass(row.bar, `mm-progress${vm.indeterminate ? " is-indeterminate" : ""}`);
    setAttr(row.bar, "aria-valuenow", String(vm.ariaNow));
    setAttr(row.bar, "aria-label", vm.progressLabel);
    setClass(row.fill, `mm-progress-fill${vm.fillClass ? ` ${vm.fillClass}` : ""}`);
    setWidth(row.fill, vm.width);
    setText(row.meta, vm.meta);
    if (vm.controlsKey !== row.actionsKey) {
      row.actions.innerHTML = vm.controlsHtml;
      row.actionsKey = vm.controlsKey;
    }
    if (vm.errorText) {
      if (!row.errorEl) {
        row.errorEl = document.createElement("div");
        row.errorEl.className = "mm-progress-error small";
        row.errorEl.setAttribute("role", "alert");
        row.el.append(row.errorEl);
      }
      setText(row.errorEl, vm.errorText);
    } else if (row.errorEl) {
      row.errorEl.remove();
      row.errorEl = null;
    }
  }

  function reconcileRows(group, vms) {
    const desired = new Set(vms.map((vm) => vm.key));
    for (const [key, row] of [...group.rows.entries()]) {
      if (!desired.has(key)) {
        row.el.remove();
        group.rows.delete(key);
      }
    }
    let cursor = group.list.firstElementChild;
    for (const vm of vms) {
      let row = group.rows.get(vm.key);
      if (!row) {
        row = createJobRow();
        if (vm.jobAttr !== undefined) row.el.setAttribute("data-dl-job-row", vm.jobAttr);
        group.rows.set(vm.key, row);
      }
      updateJobRow(row, vm);
      if (row.el !== cursor) group.list.insertBefore(row.el, cursor);
      else cursor = cursor.nextElementSibling;
    }
  }

  function updateGroup(group, vm) {
    setText(group.title, vm.title);
    if (!vm.isPulls && group.title.title !== vm.title) group.title.title = vm.title;
    setText(group.meta, vm.meta);
    setClass(group.badge, `badge ${vm.badgeClass}`);
    if (group.badgeLabel.nodeValue !== vm.badgeLabel) group.badgeLabel.nodeValue = vm.badgeLabel;
    if (!vm.isPulls) {
      setClass(group.bar, `mm-progress${vm.indeterminate ? " is-indeterminate" : ""}`);
      setAttr(group.bar, "aria-valuenow", String(vm.ariaNow));
      setAttr(group.bar, "aria-label", vm.progressLabel);
      setWidth(group.fill, vm.width);
      if (vm.controlsKey !== group.actionsKey) {
        group.actions.innerHTML = vm.controlsHtml;
        group.actionsKey = vm.controlsKey;
      }
    }
    reconcileRows(group, vm.rows);
  }

  function reconcileGroups(vms) {
    const container = els.activeList;
    const desired = new Set(vms.map((vm) => vm.key));
    for (const [key, group] of [...groupEls.entries()]) {
      if (!desired.has(key)) {
        group.el.remove();
        groupEls.delete(key);
      }
    }
    let cursor = container.firstElementChild;
    for (const vm of vms) {
      let group = groupEls.get(vm.key);
      if (!group) {
        group = createGroupEl(vm.isPulls);
        if (!vm.isPulls) group.el.setAttribute("data-dl-repo-group", vm.title);
        groupEls.set(vm.key, group);
      }
      updateGroup(group, vm);
      if (group.el !== cursor) container.insertBefore(group.el, cursor);
      else cursor = cursor.nextElementSibling;
    }
  }

  function render() {
    const jobs = snapshot && Array.isArray(snapshot.jobs) ? snapshot.jobs : [];
    const liveJobs = jobs.filter(isLiveJob);
    const runningPulls = pulls.filter((pull) => pull && pull.status === "running");

    // Header summary
    const runningJobs = liveJobs.filter((job) => job.status === "running" && job.phase !== "verifying");
    const checkingJobs = liveJobs.filter((job) => job.status === "running" && job.phase === "verifying");
    const queuedJobs = liveJobs.filter((job) => job.status === "queued");
    const pausedJobs = liveJobs.filter((job) => job.status === "paused");
    const failedJobs = liveJobs.filter((job) => job.status === "error");
    const doneCount = jobs.filter((job) => job.status === "done").length;
    const speed = runningJobs.reduce((sum, job) => sum + (Number(job.speedBps) || 0), 0);
    const checkSpeed = checkingJobs.reduce((sum, job) => sum + (Number(job.speedBps) || 0), 0);
    const summaryParts = [];
    if (runningJobs.length > 0) summaryParts.push(`${runningJobs.length} downloading`);
    if (checkingJobs.length > 0) summaryParts.push(`${checkingJobs.length} checking`);
    if (queuedJobs.length > 0) summaryParts.push(`${queuedJobs.length} queued`);
    if (pausedJobs.length > 0) summaryParts.push(`${pausedJobs.length} paused`);
    if (failedJobs.length > 0) summaryParts.push(`${failedJobs.length} failed`);
    if (runningPulls.length > 0) summaryParts.push(`${runningPulls.length} pulling`);
    if (doneCount > 0) summaryParts.push(`${doneCount} finished`);
    const liveCount = liveJobs.length + runningPulls.length;

    if (!snapshot && loadError) {
      els.activeSummary.textContent = "Could not load downloads.";
      els.activeBadge.textContent = "Unavailable";
      els.activeBadge.className = "badge badge-danger dl-summary-badge";
      const key = `error:${loadError}`;
      if (listMode !== "error" || emptyKey !== key) {
        groupEls.clear();
        els.activeList.innerHTML = `<p class="dl-empty muted">${escapeHtml(loadError)}</p>`;
        listMode = "error";
        emptyKey = key;
      }
      return;
    }

    if (liveCount === 0) {
      els.activeSummary.textContent = doneCount > 0
        ? `No downloads in progress. ${doneCount} finished file${doneCount === 1 ? "" : "s"} saved.`
        : "No downloads in progress.";
      els.activeBadge.textContent = "Idle";
      els.activeBadge.className = "badge badge-muted dl-summary-badge";
      const key = `empty:${doneCount}`;
      if (listMode !== "empty" || emptyKey !== key) {
        groupEls.clear();
        els.activeList.innerHTML = `
          <div class="dl-empty">
            <p class="muted">No ongoing downloads. Start one from a model card in Models, Library or Online.</p>
            <a class="btn btn-small dl-quick-link" href="#models">Browse models</a>
          </div>`;
        listMode = "empty";
        emptyKey = key;
      }
      return;
    }

    els.activeSummary.textContent = `${summaryParts.join(" · ")}${speed > 0 ? ` · ${formatMBps(speed / 1e6)} total` : ""}${checkSpeed > 0 ? ` · ${formatMBps(checkSpeed / 1e6)} checking` : ""}`;
    els.activeBadge.textContent = `${liveCount} ongoing`;
    els.activeBadge.className = `badge ${runningJobs.length > 0 || checkingJobs.length > 0 || runningPulls.length > 0 ? "badge-info" : "badge-muted"} dl-summary-badge`;

    if (listMode !== "groups") {
      groupEls.clear();
      els.activeList.replaceChildren();
      listMode = "groups";
      emptyKey = "";
    }

    const groups = new Map();
    for (const job of liveJobs) {
      const repo = String(job.model || "downloads");
      if (!groups.has(repo)) groups.set(repo, []);
      groups.get(repo).push(job);
    }
    const groupVms = [];
    for (const [repo, groupJobs] of groups) groupVms.push(groupVm(repo, groupJobs));
    if (runningPulls.length > 0) groupVms.push(pullsGroupVm(runningPulls));
    reconcileGroups(groupVms);
  }

  function panelVisible() {
    return !document.hidden && root.offsetParent !== null;
  }

  function schedulePoll() {
    if (pollTimer) return;
    if (!panelVisible()) return;
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      if (!panelVisible()) return;
      await refresh();
    }, 1000);
  }

  async function refresh({ silent = false } = {}) {
    if (inFlight) return;
    inFlight = true;
    try {
      const [downloadsResult, pullsResult] = await Promise.allSettled([
        api("/api/downloads"),
        api("/api/ollama/pulls"),
      ]);
      if (downloadsResult.status === "fulfilled") {
        const data = downloadsResult.value;
        snapshot = data && Array.isArray(data.jobs) ? data : { jobs: [] };
        loadError = "";
      } else if (!snapshot) {
        const reason = downloadsResult.reason;
        loadError = reason && reason.message ? reason.message : "Could not read the download queue.";
      }
      if (pullsResult.status === "fulfilled") {
        const data = pullsResult.value;
        pulls = data && Array.isArray(data.pulls) ? data.pulls : [];
      }
      render();
    } catch (error) {
      if (!silent && !snapshot) {
        loadError = error && error.message ? error.message : "Could not read the download queue.";
        render();
      }
    } finally {
      inFlight = false;
      schedulePoll();
    }
  }

  async function sendControl(job, control) {
    if (control === "cancel") {
      await api(`/api/downloads/${encodeURIComponent(job.id)}`, { method: "DELETE" });
    } else {
      await api(`/api/downloads/${encodeURIComponent(job.id)}`, { method: "PATCH", body: { action: control } });
    }
  }

  async function controlJob(jobId, control) {
    const jobs = snapshot && Array.isArray(snapshot.jobs) ? snapshot.jobs : [];
    const job = jobs.find((item) => item && item.id === jobId);
    if (!job) return;
    if (control === "cancel" && job.status !== "error") {
      const ok = window.confirm(`Cancel the download for "${job.file}"? The partial file is removed.`);
      if (!ok) return;
    }
    try {
      await sendControl(job, control);
      if (control === "retry") toast(`Retrying ${job.file}.`, "info");
      else if (control === "pause") toast(`Paused ${job.file}.`, "info");
      else if (control === "resume") toast(`Resumed ${job.file}.`, "info");
    } catch (error) {
      toast(error && error.message ? error.message : "Could not update the download.", "error");
    }
    await refresh();
  }

  async function controlGroup(repo, control) {
    const jobs = snapshot && Array.isArray(snapshot.jobs) ? snapshot.jobs : [];
    const live = jobs.filter(
      (job) => job && job.model === repo && (control === "retry" ? job.status === "error" : isLiveJob(job)),
    );
    if (live.length === 0) return;
    if (control === "cancel") {
      const ok = window.confirm(
        `Cancel all ${live.length} ongoing download${live.length === 1 ? "" : "s"} for "${repo}"? Partial files are removed.`,
      );
      if (!ok) return;
    }
    for (const job of live) {
      try {
        await sendControl(job, control);
      } catch (error) {
        toast(error && error.message ? error.message : "Could not update a download.", "error");
      }
    }
    await refresh();
  }

  els.activeList.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button[data-dl-control]") : null;
    if (!target || target.disabled) return;
    const control = target.dataset.dlControl || "";
    target.disabled = true;
    // Buttons stay in the DOM across updates, so re-enable this one when a
    // refused request leaves it in place.
    const finish = () => {
      if (target.isConnected) target.disabled = false;
    };
    if (target.dataset.dlPull) {
      const id = target.dataset.dlPull;
      api(`/api/ollama/pulls/${encodeURIComponent(id)}/abort`, { method: "POST" })
        .catch((error) => toast(error && error.message ? error.message : "Could not stop the pull.", "error"))
        .then(() => refresh())
        .then(finish, finish);
      return;
    }
    if (target.dataset.dlJob) {
      controlJob(target.dataset.dlJob, control).then(finish, finish);
      return;
    }
    if (target.dataset.dlGroup) {
      controlGroup(target.dataset.dlGroup, control).then(finish, finish);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !panelVisible()) return;
    void refresh();
  });

  // -------------------------------------------------------------------------
  // Limits form
  // -------------------------------------------------------------------------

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
    if (els.resume) els.resume.checked = config.resumeOnLaunch !== false;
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

  if (els.resume) {
    els.resume.addEventListener("change", async () => {
      const wanted = els.resume.checked;
      els.resume.disabled = true;
      try {
        const updated = await hydra.updateConfig({ resumeOnLaunch: wanted });
        els.resume.checked = updated.resumeOnLaunch !== false;
        toast(
          wanted ? "Interrupted downloads will resume on launch." : "Interrupted downloads will stay paused on launch.",
          "success",
        );
      } catch (error) {
        els.resume.checked = !wanted;
        toast(error && error.message ? error.message : "Could not save the resume setting.", "error");
      } finally {
        els.resume.disabled = false;
      }
    });
  }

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
    return Promise.all([
      refresh(),
      hydra
        .getConfig(true)
        .then((config) => syncLimits(config))
        .catch(() => {
          // The limits form shows its own error when saving.
        }),
    ]);
  }

  if (typeof hydra.registerPanel === "function") {
    hydra.registerPanel("downloads", { onShow });
  }

  // -------------------------------------------------------------------------
  // Start
  // -------------------------------------------------------------------------

  refresh();
  try {
    syncLimits(await hydra.getConfig(true));
  } catch (error) {
    els.error.textContent = error.message || "Could not load the limits.";
  }
}
