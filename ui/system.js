// System panel: measured hardware from /api/system plus manual overrides.

const BACKEND_OPTIONS = [
  { value: "", label: "Not set" },
  { value: "cuda", label: "CUDA (NVIDIA)" },
  { value: "rocm", label: "ROCm (AMD)" },
  { value: "metal", label: "Metal (Apple)" },
  { value: "vulkan", label: "Vulkan" },
  { value: "cpu", label: "CPU only" },
];

function icon(paths, size = 16) {
  return `<svg class="pp-icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
}

const ICONS = {
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/>',
  disk: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
};

const OVERRIDE_LABELS = {
  gpu: "GPU",
  ram: "RAM",
  hostOS: "Host OS",
};

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatGB } = hydra;

  let system = null;
  let form = null;
  let loadError = "";
  let startup = { supported: false, enabled: false, reason: "", saving: false, message: "", error: false };

  function sourceTag(tone, text) {
    return `<span class="sys-source sys-source-${escapeHtml(tone)}"><span class="pp-dot" aria-hidden="true"></span>${escapeHtml(text)}</span>`;
  }

  function ramSource(ram) {
    if (ram.source === "manual") return sourceTag("manual", "Manual");
    if (ram.source === "cgroup") return sourceTag("info", "Container limit");
    return sourceTag("ok", "Measured");
  }

  function gpuCardBody() {
    if (!system.gpus || system.gpus.length === 0) {
      return `
        <div class="stat-value stat-value-small">No GPU visible</div>
        <p class="stat-meta">${system.inDocker ? "A container sees a GPU only when it is given one (for example with NVIDIA GPU support)." : "No NVIDIA GPU was found on this machine."} Enter details below to plan for one.</p>
        ${sourceTag("muted", "None")}`;
    }
    const rows = system.gpus.map((gpu) => `
      <div class="gpu-row">
        <div class="gpu-info">
          <div class="stat-value stat-value-small">${escapeHtml(gpu.name)}</div>
          <p class="stat-meta">${escapeHtml(formatGB(gpu.vramGB))} VRAM · ${escapeHtml((gpu.backend || "cpu").toUpperCase())}</p>
        </div>
        ${gpu.source === "manual" ? sourceTag("manual", "Manual") : sourceTag("ok", "Measured")}
      </div>`).join("");
    return `<div class="gpu-list">${rows}</div>`;
  }

  function diskOwner(volume) {
    const volumes = (system.disks || []).slice().sort((a, b) => String(b.path).length - String(a.path).length);
    const dir = String(system.dataDir || "").replace(/\\/g, "/");
    const norm = (value) => String(value || "").replace(/\\/g, "/").replace(/\/+$/, "") || "/";
    const target = norm(dir);
    const best = volumes.find((candidate) => {
      const root = norm(candidate.path);
      if (root === "/") return target.startsWith("/");
      return target === root || target.startsWith(`${root}/`);
    });
    return Boolean(best && norm(best.path) === norm(volume.path));
  }

  function diskTone(usedPercent) {
    if (usedPercent >= 90) return "danger";
    if (usedPercent >= 75) return "warn";
    return "ok";
  }

  function renderDisks() {
    const disks = Array.isArray(system.disks) ? system.disks : [];
    const rows = disks.map((volume) => {
      const total = Number(volume.totalGB) || 0;
      const free = Number(volume.freeGB) || 0;
      const used = Number.isFinite(Number(volume.usedGB)) ? Number(volume.usedGB) : Math.max(0, total - free);
      const usedPercent = total > 0 ? Math.min(100, Math.max(0, Math.round((used / total) * 100))) : 0;
      const holdsData = diskOwner(volume);
      const label = volume.label || volume.path;
      return `
        <div class="disk-row">
          <div class="disk-row-head">
            <span class="disk-name">
              <span class="disk-icon" aria-hidden="true">${icon(ICONS.disk, 13)}</span>
              <span class="disk-label">${escapeHtml(label)}</span>
            </span>
            ${holdsData ? `<span class="badge badge-info disk-data-badge"><span class="pp-dot" aria-hidden="true"></span>holds data folder</span>` : ""}
            <span class="disk-free"><strong>${escapeHtml(formatGB(free))}</strong> free of ${escapeHtml(formatGB(total))}</span>
          </div>
          <div class="disk-bar is-${diskTone(usedPercent)}" role="progressbar" aria-label="Space used on ${escapeHtml(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${usedPercent}" aria-valuetext="${usedPercent}% used, ${escapeHtml(formatGB(free))} free"><span style="width:${usedPercent}%"></span></div>
          <div class="disk-meta"><code>${escapeHtml(volume.path)}</code><span class="disk-sep">·</span><span>${escapeHtml(formatGB(used))} used (${usedPercent}%)</span><span class="disk-sep">·</span><span>${escapeHtml(formatGB(free))} free</span></div>
        </div>`;
    }).join("");
    const count = disks.length;
    return `
      <section class="card sys-disks-card" aria-label="Disks and volumes">
        <header class="sys-disks-head">
          <div class="sys-disks-title">
            <h3 class="sys-card-title">Disks and volumes</h3>
            <span class="section-count">${count} ${count === 1 ? "volume" : "volumes"}</span>
          </div>
          ${sourceTag("ok", "Measured")}
        </header>
        ${count ? `<div class="disk-list">${rows}</div>` : `<p class="sys-inline-empty">No disks were visible to the app. In Docker, mount a folder to see its disk here.</p>`}
      </section>`;
  }

  function renderHardware() {
    const cpu = system.cpu;
    const ram = system.ram;
    const disk = system.disk;
    const hostOS = system.hostOS
      ? `${escapeHtml(system.hostOS)}${system.overridesApplied.includes("hostOS") ? ` ${sourceTag("manual", "Manual")}` : ""}`
      : `<span class="muted">not set</span>`;
    const coresLabel = `${cpu.cores} ${Number(cpu.cores) === 1 ? "core" : "cores"} visible`;
    const ramNote = ram.source === "manual"
      ? "Value entered by hand. Used as the memory budget for CPU inference."
      : ram.source === "cgroup"
        ? "Limited by the container. Used as the memory budget for CPU inference."
        : "Total memory on this machine. Used as the memory budget for CPU inference.";

    const refreshButton = `<button type="button" class="btn btn-ghost btn-small sys-refresh-btn" data-action="refresh">${icon(ICONS.refresh, 14)}<span>Refresh</span></button>`;

    return `
      <div class="sys-hardware">
        <div class="section-head sys-section-head">
          <h3 class="section-label">This computer</h3>
          <span class="section-rule"></span>
          ${refreshButton}
        </div>
        <div class="stat-grid">
          <section class="card stat-card sys-card">
            <header class="card-head sys-card-head">
              <h4 class="stat-label">CPU</h4>
              ${cpu.cgroupLimited ? sourceTag("info", "Container limit") : sourceTag("ok", "Measured")}
            </header>
            <div class="stat-value stat-value-small">${escapeHtml(cpu.model)}</div>
            <p class="stat-meta">${escapeHtml(coresLabel)}</p>
          </section>

          <section class="card stat-card sys-card">
            <header class="card-head sys-card-head">
              <h4 class="stat-label">Memory (RAM)</h4>
              ${ramSource(ram)}
            </header>
            <div class="stat-value">${escapeHtml(formatGB(ram.totalGB))}</div>
            <p class="stat-meta">${ramNote}</p>
          </section>

          <section class="card stat-card sys-card">
            <header class="card-head sys-card-head">
              <h4 class="stat-label">GPU</h4>
            </header>
            ${gpuCardBody()}
          </section>

          <section class="card stat-card sys-card">
            <header class="card-head sys-card-head">
              <h4 class="stat-label">Disk</h4>
              ${sourceTag("ok", "Measured")}
            </header>
            <div class="stat-value">${escapeHtml(formatGB(disk.freeGB))} free</div>
            <p class="stat-meta">of ${escapeHtml(formatGB(disk.totalGB))} on the data volume</p>
            <code class="path-value sys-data-path">${escapeHtml(disk.path)}</code>
          </section>

          <section class="card stat-card sys-card">
            <header class="card-head sys-card-head">
              <h4 class="stat-label">Runtime</h4>
              ${system.inDocker ? sourceTag("info", "Docker") : sourceTag("ok", "Local")}
            </header>
            <div class="stat-value stat-value-small">${system.inDocker ? "Docker container" : "Local process"}</div>
            <p class="stat-meta">Sees: ${escapeHtml(system.os)} / ${escapeHtml(system.arch)}<br>Host OS: ${hostOS}</p>
          </section>
        </div>
      </div>`;
  }

  function overrideChips(applied) {
    if (!applied || !applied.length) {
      return `<span class="muted">No manual fields are active.</span>`;
    }
    const chips = applied.map((field) => `<span class="override-chip">${escapeHtml(OVERRIDE_LABELS[field] || field)}</span>`).join("");
    return `<span class="override-active-label">Active manual fields</span>${chips}`;
  }

  function renderForm() {
    if (!form) return "";
    const disabled = form.enabled ? "" : "disabled";
    const saving = form.saving ? "disabled" : "";
    const backendOptions = BACKEND_OPTIONS.map((option) =>
      `<option value="${option.value}" ${option.value === form.backend ? "selected" : ""}>${escapeHtml(option.label)}</option>`).join("");
    const applied = system && system.overridesApplied ? system.overridesApplied : [];
    const statusText = form.error || form.savedMessage || "";
    const statusClass = form.error ? "is-error" : form.savedMessage ? "is-ok" : "";
    const statusRole = form.error ? "alert" : "status";

    return `
      <section class="card override-card sys-override-card">
        <header class="card-head override-head">
          <div>
            <h3>Manual hardware details</h3>
            <p class="muted small">In Docker, Hydra can only see part of your machine. Enter the real values here when your GPU or RAM is not visible, or to plan for a different machine.</p>
          </div>
          <label class="switch override-switch">
            <input type="checkbox" id="override-enabled" ${form.enabled ? "checked" : ""}>
            <span>Use manual details</span>
          </label>
        </header>
        <form id="override-form" class="override-form" novalidate>
          <div class="override-groups">
            <fieldset class="override-group">
              <legend class="override-legend">GPU</legend>
              <div class="override-grid">
                <label class="field">
                  <span>GPU name</span>
                  <input type="text" name="gpuName" maxlength="120" placeholder="e.g. NVIDIA GeForce RTX 4070" value="${escapeHtml(form.gpuName)}" ${disabled}>
                </label>
                <label class="field">
                  <span>VRAM (GB)</span>
                  <input type="number" name="vramGB" min="0" max="4096" step="0.1" inputmode="decimal" placeholder="e.g. 12" value="${escapeHtml(form.vramGB)}" ${disabled}>
                </label>
                <label class="field">
                  <span>GPU backend</span>
                  <select name="backend" ${disabled}>${backendOptions}</select>
                </label>
              </div>
            </fieldset>
            <fieldset class="override-group">
              <legend class="override-legend">Memory &amp; host</legend>
              <div class="override-grid">
                <label class="field">
                  <span>Host RAM (GB)</span>
                  <input type="number" name="hostRamGB" min="0" max="4096" step="0.1" inputmode="decimal" placeholder="e.g. 32" value="${escapeHtml(form.hostRamGB)}" ${disabled}>
                </label>
                <label class="field">
                  <span>Host OS</span>
                  <input type="text" name="hostOS" maxlength="80" placeholder="e.g. Windows 11" value="${escapeHtml(form.hostOS)}" ${disabled}>
                </label>
              </div>
            </fieldset>
          </div>
          <div class="override-actions">
            <button type="submit" class="btn btn-primary" id="override-save" ${form.saving ? "disabled" : ""}>${form.saving ? "Saving…" : "Save details"}</button>
            <button type="button" class="btn btn-ghost" data-action="discard-form" ${saving}>Discard changes</button>
            <span class="override-status ${statusClass}" role="${statusRole}" aria-live="polite">${escapeHtml(statusText)}</span>
          </div>
        </form>
        <p class="override-note">Leave the GPU fields empty to keep the measured GPU. A Host RAM value above 0 replaces the measured memory.</p>
        <p class="override-active">${overrideChips(applied)}</p>
      </section>`;
  }

  function renderAppControls() {
    const supported = Boolean(startup.supported);
    const statusText = startup.message || (supported ? "" : startup.reason || "Start at sign-in is available in the installed Windows app.");
    const statusClass = startup.error ? "is-error" : startup.message ? "is-ok" : "";
    const statusRole = startup.error ? "alert" : "status";
    return `
      <section class="card override-card sys-override-card" aria-label="App controls">
        <header class="card-head override-head">
          <div>
            <h3>Hydra LLM Studio</h3>
            <p class="muted small">Start in the background when you sign in to Windows, or quit the app fully. Closing the app window keeps downloads running in the system tray.</p>
          </div>
        </header>
        <div class="override-actions">
          <label class="switch override-switch">
            <input type="checkbox" id="startup-enabled" ${startup.enabled ? "checked" : ""} ${supported && !startup.saving ? "" : "disabled"}>
            <span>Start when I sign in</span>
          </label>
          <button type="button" class="btn btn-ghost" data-action="quit-app">Quit Hydra LLM Studio</button>
          <span class="override-status ${statusClass}" role="${statusRole}" aria-live="polite">${escapeHtml(statusText)}</span>
        </div>
        <p class="override-note">Start at sign-in starts Hydra LLM Studio in the background with no window. Open it again from the tray icon. Quit stops the tray icon and the server. Running downloads pause and resume on the next launch when resume on launch is on.</p>
      </section>`;
  }

  function render() {
    if (loadError) {
      root.innerHTML = `
        <div class="notice notice-error" role="alert">
          <strong>Could not read system details.</strong> ${escapeHtml(loadError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-action="reload">Try again</button></div>
        </div>`;
      return;
    }
    if (!system) return;
    root.innerHTML = `${renderHardware()}${renderDisks()}${renderAppControls()}${form ? renderForm() : ""}`;
    bindForm();
  }

  function readForm() {
    const formEl = root.querySelector("#override-form");
    if (!formEl || !form) return;
    form.gpuName = formEl.elements.gpuName.value;
    form.vramGB = formEl.elements.vramGB.value;
    form.backend = formEl.elements.backend.value;
    form.hostRamGB = formEl.elements.hostRamGB.value;
    form.hostOS = formEl.elements.hostOS.value;
  }

  function clearSavedStatus() {
    if (!form || !form.savedMessage) return;
    form.savedMessage = "";
    const statusEl = root.querySelector(".override-status");
    if (statusEl) {
      statusEl.textContent = "";
      statusEl.className = "override-status";
    }
  }

  function bindForm() {
    const enabled = root.querySelector("#override-enabled");
    if (enabled) {
      enabled.addEventListener("change", () => {
        readForm();
        form.enabled = enabled.checked;
        clearSavedStatus();
        const disabled = !form.enabled;
        for (const element of root.querySelectorAll("#override-form input, #override-form select")) {
          element.disabled = disabled;
        }
        const save = root.querySelector("#override-save");
        if (save) save.disabled = form.saving;
      });
    }

    const formEl = root.querySelector("#override-form");
    if (formEl) {
      formEl.addEventListener("submit", (event) => {
        event.preventDefault();
        saveOverrides();
      });
      formEl.addEventListener("input", clearSavedStatus);
      formEl.addEventListener("change", clearSavedStatus);
    }

    const startupToggle = root.querySelector("#startup-enabled");
    if (startupToggle) {
      startupToggle.addEventListener("change", async () => {
        const wanted = startupToggle.checked;
        startup.saving = true;
        startup.message = "";
        startup.error = false;
        render();
        try {
          const result = await api("/api/desktop/startup", { method: "PUT", body: { enabled: wanted } });
          startup = {
            supported: Boolean(result.supported),
            enabled: Boolean(result.enabled),
            reason: result.reason || "",
            saving: false,
            message: wanted ? "Start at sign-in is on." : "Start at sign-in is off.",
            error: false,
          };
          render();
          toast(startup.message, "success");
        } catch (error) {
          startup = {
            ...startup,
            enabled: !wanted,
            saving: false,
            message: error && error.message ? error.message : "Could not update start at sign-in.",
            error: true,
          };
          render();
          toast(startup.message, "error");
        }
      });
    }
  }

  function parseGigabytes(raw, label) {
    const text = String(raw ?? "").trim();
    if (!text) return 0;
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0 || value > 4096) {
      throw new Error(`${label} must be a number from 0 to 4096.`);
    }
    return Math.round(value * 10) / 10;
  }

  async function saveOverrides() {
    readForm();
    let vramGB;
    let hostRamGB;
    try {
      vramGB = parseGigabytes(form.vramGB, "VRAM");
      hostRamGB = parseGigabytes(form.hostRamGB, "Host RAM");
    } catch (error) {
      form.error = error.message;
      form.savedMessage = "";
      render();
      return;
    }

    form.saving = true;
    form.error = "";
    form.savedMessage = "";
    render();

    try {
      await hydra.updateConfig({
        systemOverrides: {
          enabled: form.enabled,
          gpuName: form.gpuName.trim(),
          vramGB,
          backend: form.backend,
          hostRamGB,
          hostOS: form.hostOS.trim(),
        },
      });
      form.saving = false;
      form.savedMessage = form.enabled ? "Saved. Manual values are active." : "Saved. Using measured values.";
      await refresh(true);
      toast(form.enabled ? "System details saved." : "Manual details turned off. Using measured values.", "success");
    } catch (error) {
      if (form) {
        form.saving = false;
        form.error = error.message;
        form.savedMessage = "";
        render();
      }
    }
  }

  async function refresh(keepForm = false) {
    try {
      const [info, config, startupInfo] = await Promise.all([
        api("/api/system"),
        hydra.getConfig(true),
        api("/api/desktop/startup").catch(() => ({
          supported: false,
          enabled: false,
          reason: "Start at sign-in is available in the installed Windows app.",
        })),
      ]);
      system = info;
      loadError = "";
      startup = {
        supported: Boolean(startupInfo && startupInfo.supported),
        enabled: Boolean(startupInfo && startupInfo.enabled),
        reason: startupInfo && startupInfo.reason ? String(startupInfo.reason) : "",
        saving: false,
        message: startup.message && !startup.error ? startup.message : "",
        error: false,
      };
      if (!keepForm || !form) {
        const overrides = config.systemOverrides || {};
        form = {
          enabled: Boolean(overrides.enabled),
          gpuName: overrides.gpuName || "",
          vramGB: overrides.vramGB ? String(overrides.vramGB) : "",
          backend: overrides.backend || "",
          hostRamGB: overrides.hostRamGB ? String(overrides.hostRamGB) : "",
          hostOS: overrides.hostOS || "",
          saving: false,
          error: "",
          savedMessage: "",
        };
      }
      render();
    } catch (error) {
      loadError = error && error.message ? error.message : "Could not read system details.";
      render();
    }
  }

  root.addEventListener("click", async (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-action]") : null;
    if (!button) return;
    const action = button.dataset.action;
    if (action === "reload") {
      await refresh(false);
    } else if (action === "discard-form") {
      await refresh(false);
      toast("Form reset to the saved values.", "info");
    } else if (action === "refresh") {
      button.disabled = true;
      button.textContent = "Refreshing…";
      await refresh(true);
    } else if (action === "quit-app") {
      const ok = window.confirm("Quit Hydra LLM Studio completely? Running downloads pause and the tray icon stops.");
      if (!ok) return;
      button.disabled = true;
      try {
        await api("/api/desktop/quit", { method: "POST", body: {} });
        toast("Quitting Hydra LLM Studio…", "info");
      } catch (error) {
        button.disabled = false;
        toast(error && error.message ? error.message : "Quit is only available in the desktop app.", "error");
      }
    }
  });

  hydra.registerPanel("system", {
    onShow: () => {
      if (form) {
        form.error = "";
        form.savedMessage = "";
      }
      return refresh(true);
    },
  });
  await refresh();
}
