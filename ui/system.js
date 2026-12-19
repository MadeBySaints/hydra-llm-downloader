// System panel: measured hardware from /api/system plus manual overrides.

const BACKEND_OPTIONS = [
  { value: "", label: "Not set" },
  { value: "cuda", label: "CUDA (NVIDIA)" },
  { value: "rocm", label: "ROCm (AMD)" },
  { value: "metal", label: "Metal (Apple)" },
  { value: "vulkan", label: "Vulkan" },
  { value: "cpu", label: "CPU only" },
];

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatGB } = hydra;

  let system = null;
  let form = null;
  let loadError = "";

  function ramBadge(ram) {
    if (ram.source === "manual") return `<span class="badge badge-manual">manual</span>`;
    if (ram.source === "cgroup") return `<span class="badge badge-info">container limit</span>`;
    return `<span class="badge badge-ok">measured</span>`;
  }

  function gpuCardBody() {
    if (!system.gpus || system.gpus.length === 0) {
      return `
        <div class="stat-value">No GPU visible</div>
        <p class="stat-meta">${system.inDocker ? "A container sees a GPU only when it is given one (for example with NVIDIA GPU support)." : "No NVIDIA GPU was found on this machine."} Enter details below to plan for one.</p>
        <span class="badge badge-muted">none</span>`;
    }
    return system.gpus.map((gpu) => `
      <div class="gpu-row">
        <div>
          <div class="stat-value stat-value-small">${escapeHtml(gpu.name)}</div>
          <p class="stat-meta">${escapeHtml(formatGB(gpu.vramGB))} VRAM · ${escapeHtml((gpu.backend || "cpu").toUpperCase())}</p>
        </div>
        <span class="badge ${gpu.source === "manual" ? "badge-manual" : "badge-ok"}">${gpu.source === "manual" ? "manual" : "measured"}</span>
      </div>`).join("");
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

  function renderDisks() {
    const disks = Array.isArray(system.disks) ? system.disks : [];
    const rows = disks.map((volume) => {
      const total = Number(volume.totalGB) || 0;
      const free = Number(volume.freeGB) || 0;
      const used = Number.isFinite(Number(volume.usedGB)) ? Number(volume.usedGB) : Math.max(0, total - free);
      const usedPercent = total > 0 ? Math.min(100, Math.max(0, Math.round((used / total) * 100))) : 0;
      const holdsData = diskOwner(volume);
      return `
        <div class="disk-row">
          <div class="disk-row-head">
            <span class="disk-label">${escapeHtml(volume.label || volume.path)}</span>
            ${holdsData ? `<span class="badge badge-info">holds data folder</span>` : ""}
            <span class="disk-free">${escapeHtml(formatGB(free))} free of ${escapeHtml(formatGB(total))}</span>
          </div>
          <div class="disk-bar" role="progressbar" aria-label="Space used on ${escapeHtml(volume.label || volume.path)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${usedPercent}"><span style="width:${usedPercent}%"></span></div>
          <div class="disk-meta muted small"><code>${escapeHtml(volume.path)}</code> · ${escapeHtml(formatGB(used))} used (${usedPercent}%) · ${escapeHtml(formatGB(free))} free</div>
        </div>`;
    }).join("");
    return `
      <section class="card stat-card stat-card-wide">
        <header class="card-head">
          <h3 class="stat-label">Disks and volumes</h3>
          <span class="badge badge-ok">measured</span>
        </header>
        ${disks.length ? `<div class="disk-list">${rows}</div>` : `<p class="stat-meta">No disks were visible to the app. In Docker, mount a folder to see its disk here.</p>`}
      </section>`;
  }

  function renderStats() {
    const cpu = system.cpu;
    const ram = system.ram;
    const disk = system.disk;
    const hostOS = system.hostOS
      ? `${escapeHtml(system.hostOS)}${system.overridesApplied.includes("hostOS") ? ` <span class="badge badge-manual">manual</span>` : ""}`
      : `<span class="muted">not set</span>`;
    const coresLabel = `${cpu.cores} ${Number(cpu.cores) === 1 ? "core" : "cores"} visible`;

    return `
      <div class="stat-grid">
        <section class="card stat-card">
          <header class="card-head">
            <h3 class="stat-label">CPU</h3>
            <span class="badge ${cpu.cgroupLimited ? "badge-info" : "badge-ok"}">${cpu.cgroupLimited ? "container limit" : "measured"}</span>
          </header>
          <div class="stat-value stat-value-small">${escapeHtml(cpu.model)}</div>
          <p class="stat-meta">${escapeHtml(coresLabel)}</p>
        </section>

        <section class="card stat-card">
          <header class="card-head">
            <h3 class="stat-label">Memory (RAM)</h3>
            ${ramBadge(ram)}
          </header>
          <div class="stat-value">${escapeHtml(formatGB(ram.totalGB))}</div>
          <p class="stat-meta">${ram.source === "manual" ? "Value entered by hand." : ram.source === "cgroup" ? "Limited by the container." : "Total memory on this machine."} Used as the memory budget for CPU inference.</p>
        </section>

        <section class="card stat-card">
          <header class="card-head">
            <h3 class="stat-label">GPU</h3>
          </header>
          ${gpuCardBody()}
        </section>

        <section class="card stat-card">
          <header class="card-head">
            <h3 class="stat-label">Disk</h3>
            <span class="badge badge-ok">measured</span>
          </header>
          <div class="stat-value">${escapeHtml(formatGB(disk.freeGB))} free</div>
          <p class="stat-meta">of ${escapeHtml(formatGB(disk.totalGB))} on the data volume</p>
          <code class="path-value">${escapeHtml(disk.path)}</code>
        </section>

        <section class="card stat-card">
          <header class="card-head">
            <h3 class="stat-label">Runtime</h3>
            <span class="badge ${system.inDocker ? "badge-info" : "badge-ok"}">${system.inDocker ? "Docker" : "local"}</span>
          </header>
          <div class="stat-value stat-value-small">${system.inDocker ? "Docker container" : "Local process"}</div>
          <p class="stat-meta">Sees: ${escapeHtml(system.os)} / ${escapeHtml(system.arch)}<br>Host OS: ${hostOS}</p>
        </section>

        ${renderDisks()}
      </div>`;
  }

  function renderForm() {
    if (!form) return "";
    const disabled = form.enabled ? "" : "disabled";
    const backendOptions = BACKEND_OPTIONS.map((option) =>
      `<option value="${option.value}" ${option.value === form.backend ? "selected" : ""}>${escapeHtml(option.label)}</option>`).join("");

    const applied = system && system.overridesApplied && system.overridesApplied.length
      ? `Active manual fields: ${system.overridesApplied.map((field) => `<code>${escapeHtml(field)}</code>`).join(" ")}.`
      : "No manual fields are active.";

    return `
      <section class="card override-card">
        <header class="card-head">
          <div>
            <h3>Manual hardware details</h3>
            <p class="muted small">In Docker, Hydra can only see part of your machine. Enter the real values here when your GPU or RAM is not visible, or to plan for a different machine.</p>
          </div>
          <label class="switch">
            <input type="checkbox" id="override-enabled" ${form.enabled ? "checked" : ""}>
            <span>Use manual details</span>
          </label>
        </header>
        <form id="override-form" class="form-grid" novalidate>
          <label class="field">
            <span>GPU name</span>
            <input type="text" name="gpuName" maxlength="120" placeholder="e.g. NVIDIA GeForce RTX 4070" value="${escapeHtml(form.gpuName)}" ${disabled}>
          </label>
          <label class="field">
            <span>VRAM (GB)</span>
            <input type="number" name="vramGB" min="0" max="4096" step="0.1" placeholder="e.g. 12" value="${escapeHtml(form.vramGB)}" ${disabled}>
          </label>
          <label class="field">
            <span>GPU backend</span>
            <select name="backend" ${disabled}>${backendOptions}</select>
          </label>
          <label class="field">
            <span>Host RAM (GB)</span>
            <input type="number" name="hostRamGB" min="0" max="4096" step="0.1" placeholder="e.g. 32" value="${escapeHtml(form.hostRamGB)}" ${disabled}>
          </label>
          <label class="field">
            <span>Host OS</span>
            <input type="text" name="hostOS" maxlength="80" placeholder="e.g. Windows 11" value="${escapeHtml(form.hostOS)}" ${disabled}>
          </label>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary" id="override-save" ${form.saving ? "disabled" : ""}>${form.saving ? "Saving…" : "Save details"}</button>
            ${form.error ? `<span class="form-error" role="alert">${escapeHtml(form.error)}</span>` : ""}
          </div>
        </form>
        <p class="muted small">Leave the GPU fields empty to keep the measured GPU. A Host RAM value above 0 replaces the measured memory. ${applied}</p>
      </section>`;
  }

  function render() {
    if (loadError) {
      root.innerHTML = `
        <div class="notice notice-error">
          <strong>Could not read system details.</strong> ${escapeHtml(loadError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-action="reload">Try again</button></div>
        </div>`;
      return;
    }
    if (!system) return;
    root.innerHTML = `${renderStats()}${form ? renderForm() : ""}`;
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

  function bindForm() {
    const enabled = root.querySelector("#override-enabled");
    if (enabled) {
      enabled.addEventListener("change", () => {
        readForm();
        form.enabled = enabled.checked;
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
      render();
      return;
    }

    form.saving = true;
    form.error = "";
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
      await refresh(true);
      toast(form.enabled ? "System details saved." : "Manual details turned off. Using measured values.", "success");
    } catch (error) {
      if (form) {
        form.saving = false;
        form.error = error.message;
        render();
      }
    }
  }

  async function refresh(keepForm = false) {
    try {
      const [info, config] = await Promise.all([api("/api/system"), hydra.getConfig(true)]);
      system = info;
      loadError = "";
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
        };
      }
      render();
    } catch (error) {
      loadError = error.message;
      render();
    }
  }

  root.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-action]") : null;
    if (button && button.dataset.action === "reload") refresh();
  });

  hydra.registerPanel("system", { onShow: () => refresh(true) });
  await refresh();
}
