// Folders panel: per-provider download folders with a directory picker modal.

const PROVIDER_NOTES = {
  huggingface: "GGUF models downloaded from Hugging Face.",
  ollama: "Models managed by your Ollama server. Pulls are saved in the Ollama store.",
  llamacpp: "GGUF files for llama.cpp. LM Studio and Jan can use these files too.",
  modelscope: "GGUF models downloaded from ModelScope.",
};

const ICONS = {
  folder: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>`,
  chevron: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>`,
  up: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m6 11 6-6 6 6"/></svg>`,
  close: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12"/><path d="M18 6 6 18"/></svg>`,
};

export async function mount(root, hydra) {
  const { api, toast, escapeHtml } = hydra;

  let data = null;
  let picker = null;
  let pickerReturnFocus = null;
  let loadError = "";

  const modalRoot = document.getElementById("modal-root");

  function isInsideMount(path) {
    const mounts = (data && data.mounts) || [];
    return mounts.some((mount) => path === mount.containerPath || path.startsWith(`${mount.containerPath}/`));
  }

  function providerBadge(provider) {
    return provider === "huggingface" ? "provider-huggingface"
      : provider === "ollama" ? "provider-ollama"
      : provider === "llamacpp" ? "provider-llamacpp"
      : "provider-modelscope";
  }

  function cardHtml(provider) {
    const stateBadges = [
      provider.isDefault
        ? `<span class="lib-state is-ok"><span class="lib-dot lib-dot-ok"></span>Default</span>`
        : `<span class="lib-state is-info"><span class="lib-dot lib-dot-info"></span>Custom</span>`,
      provider.persistent === false
        ? `<span class="lib-state is-warn"><span class="lib-dot lib-dot-warn"></span>Temporary</span>`
        : "",
    ].filter(Boolean).join("");
    const hostPath = provider.hostPath || "";
    const showHost = Boolean(hostPath) && (data.inDocker || hostPath !== provider.path);
    let hostRow = "";
    if (showHost) {
      hostRow = `
        <div class="folder-path-row">
          <span class="folder-path-label">On your host</span>
          <code class="folder-path" title="${escapeHtml(hostPath)}">${escapeHtml(hostPath)}</code>
        </div>`;
    } else if (data.inDocker && !hostPath) {
      hostRow = `
        <div class="folder-path-row">
          <span class="folder-path-label">On your host</span>
          <span class="muted small">Not inside a host mount</span>
        </div>`;
    }
    const note = PROVIDER_NOTES[provider.provider] || "Models and downloads for this provider.";
    return `
      <article class="card folder-card${provider.persistent === false ? " is-temporary" : ""}" data-provider="${escapeHtml(provider.provider)}">
        <header class="folder-head">
          <div class="folder-title">
            <span class="provider-dot ${providerBadge(provider.provider)}" aria-hidden="true"></span>
            <h3>${escapeHtml(provider.label)}</h3>
          </div>
          <div class="folder-state-row">${stateBadges}</div>
        </header>
        <p class="folder-note muted small">${escapeHtml(note)}</p>
        <div class="folder-paths">
          <div class="folder-path-row">
            <span class="folder-path-label">${data.inDocker ? "In app" : "Folder"}</span>
            <code class="folder-path" title="${escapeHtml(provider.path)}">${escapeHtml(provider.path)}</code>
          </div>
          ${hostRow}
        </div>
        <footer class="folder-foot">
          <button type="button" class="btn btn-small" data-action="change" data-provider="${escapeHtml(provider.provider)}">${ICONS.folder} Change folder</button>
          <button type="button" class="btn btn-ghost btn-small" data-action="reset" data-provider="${escapeHtml(provider.provider)}" ${provider.isDefault ? "disabled" : ""}>Use default</button>
        </footer>
      </article>`;
  }

  function defaultFolderExample(base, name) {
    return `${String(base || "").replace(/\/+$/, "")}/${name}`.replace(/^\/\//, "/");
  }

  function defaultCardHtml() {
    if (!data) return "";
    const base = data.defaultModelsDir || data.dataDir || "";
    const isDataDir = base === data.dataDir;
    const example = defaultFolderExample(base, "huggingface");
    return `
      <section class="card folder-card folder-default-card" aria-label="Default models folder">
        <header class="folder-head">
          <div class="folder-title">
            <span class="folder-default-icon" aria-hidden="true">${ICONS.folder}</span>
            <h3>Default models folder</h3>
          </div>
          <div class="folder-state-row">
            ${isDataDir
              ? `<span class="lib-state is-ok"><span class="lib-dot lib-dot-ok"></span>App data folder</span>`
              : `<span class="lib-state is-info"><span class="lib-dot lib-dot-info"></span>Custom</span>`}
          </div>
        </header>
        <p class="folder-note muted small">Provider folders that use their default path go under this folder, for example <code>${escapeHtml(example)}</code>. Folders you changed by hand stay where they are.</p>
        <div class="folder-paths">
          <div class="folder-path-row">
            <span class="folder-path-label">Folder</span>
            <code class="folder-path" title="${escapeHtml(base)}">${escapeHtml(base)}</code>
          </div>
        </div>
        <footer class="folder-foot">
          <button type="button" class="btn btn-small" data-action="change-default">${ICONS.folder} Change default folder</button>
          <button type="button" class="btn btn-ghost btn-small" data-action="reset-default" ${isDataDir ? "disabled" : ""}>Use default</button>
        </footer>
      </section>`;
  }

  function render() {
    if (loadError) {
      root.innerHTML = `
        <div class="notice notice-error" role="alert">
          <strong>Could not load folders.</strong> ${escapeHtml(loadError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-action="reload">Try again</button></div>
        </div>`;
      return;
    }
    if (!data) return;

    const mounts = data.mounts || [];
    const mountChips = mounts.length
      ? `<div class="mounts">
           <span class="mount-label">Host mounts</span>
           ${mounts.map((mount) => `<span class="mount-chip"><code>${escapeHtml(mount.containerPath)}</code><span class="mount-arrow">→</span><code>${escapeHtml(mount.hostPath)}</code></span>`).join("")}
         </div>`
      : "";

    const intro = data.inDocker
      ? `<div class="notice notice-info folders-docker-note">
           <strong>Docker:</strong> folders inside a host mount are kept on your machine. Folders outside a mount are temporary and are lost when the container is rebuilt.
           ${mountChips}
         </div>`
      : `<div class="folders-intro">
           <span class="lib-dot lib-dot-ok" aria-hidden="true"></span>
           <span><strong>Local mode.</strong> Downloads go straight to folders on this computer. Set one default models folder, or change the folder for one provider. Pick any folder on any drive.</span>
         </div>`;

    root.innerHTML = `
      ${intro}
      ${defaultCardHtml()}
      <div class="folder-grid">
        ${data.providers.map(cardHtml).join("")}
      </div>`;
  }

  async function refresh() {
    try {
      data = await api("/api/folders");
      loadError = "";
      render();
    } catch (error) {
      loadError = error.message;
      render();
    }
  }

  function applyFolderUpdate(folder) {
    if (!data || !folder) return;
    const index = data.providers.findIndex((item) => item.provider === folder.provider);
    if (index >= 0) data.providers[index] = folder;
    render();
  }

  async function resetFolder(provider) {
    try {
      const result = await api(`/api/folders/${encodeURIComponent(provider)}/reset`, { method: "POST" });
      applyFolderUpdate(result.folder);
      toast(`${result.folder.label} folder reset to the default.`, "success");
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function resetDefaultFolder() {
    try {
      const result = await api("/api/folders/default/reset", { method: "POST" });
      if (data) {
        data.defaultModelsDir = result.defaultModelsDir;
        data.providers = result.providers;
      }
      render();
      toast("Default models folder reset to the app data folder.", "success");
    } catch (error) {
      toast(error.message, "error");
    }
  }

  // -------------------------------------------------------------------------
  // Folder picker modal
  // -------------------------------------------------------------------------

  function closePicker() {
    const returnTo = pickerReturnFocus;
    picker = null;
    pickerReturnFocus = null;
    modalRoot.innerHTML = "";
    document.removeEventListener("keydown", onModalKey);
    if (returnTo instanceof HTMLElement && returnTo.isConnected) returnTo.focus();
  }

  function onModalKey(event) {
    if (!picker) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closePicker();
      return;
    }
    if (event.key !== "Tab") return;
    const modal = modalRoot.querySelector(".modal");
    if (!modal) return;
    const items = Array.from(modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .filter((element) => element instanceof HTMLElement && element.getClientRects().length > 0);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !modal.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !modal.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  function selectedPathIsTemporary() {
    if (!picker || !data || !data.inDocker) return false;
    return !isInsideMount(picker.selectedPath);
  }

  function renderModal() {
    if (!picker) {
      modalRoot.innerHTML = "";
      return;
    }
    const state = picker;
    const temporary = selectedPathIsTemporary();
    const disabled = state.busy ? "disabled" : "";
    const examplePath = data && data.inDocker
      ? "/data/huggingface"
      : data && /windows/i.test(data.hostOS || "")
        ? "C:/Users/you/models"
        : "/home/you/models";

    const entriesHtml = state.entries.length
      ? state.entries.map((entry) => `
          <button type="button" class="dir-item" data-action="enter" data-path="${escapeHtml(entry.path)}" ${disabled}>
            <span class="dir-icon" aria-hidden="true">${ICONS.chevron}</span>
            <span class="dir-name">${escapeHtml(entry.name)}</span>
            ${entry.persistent ? "" : `<span class="badge badge-warn">Temporary</span>`}
          </button>`).join("")
      : `<p class="muted empty-dirs">No subfolders here.</p>`;

    const rootsHtml = state.roots.length
      ? `<div class="root-chips">
           <span class="mount-label">Jump to</span>
           ${state.roots.map((item) => `<button type="button" class="chip" data-action="root" data-path="${escapeHtml(item)}" ${disabled}>${escapeHtml(item)}</button>`).join("")}
         </div>`
      : "";

    const persistenceNote = temporary
      ? `<div class="picker-warning"><span class="badge badge-warn">Temporary</span> This path is outside a host mount. Downloads here are lost when the container is rebuilt.</div>`
      : "";

    modalRoot.innerHTML = `
      <div class="modal-backdrop" data-modal-backdrop>
        <div class="modal lib-folder-modal" role="dialog" aria-modal="true" aria-labelledby="picker-title">
          <header class="modal-header">
            <div>
              <p class="eyebrow">${escapeHtml(state.eyebrow || "Download folder for")}</p>
              <h2 id="picker-title">${escapeHtml(state.label)}</h2>
            </div>
            <button type="button" class="icon-btn" data-action="close" aria-label="Close folder picker">${ICONS.close}</button>
          </header>
          <div class="modal-body">
            <form class="path-input-row lib-picker-path" data-form="go" novalidate>
              <input type="text" name="path" value="${escapeHtml(state.typedPath)}" placeholder="${escapeHtml(examplePath)}" spellcheck="false" autocomplete="off" aria-label="Folder path" ${disabled}>
              <button type="submit" class="btn" ${disabled}>Go</button>
            </form>
            <p class="muted small lib-picker-hint">Type a full path and press Go, or pick a folder below.</p>
            ${rootsHtml}
            ${state.error ? `<div class="notice notice-error" role="alert">${escapeHtml(state.error)}</div>` : ""}
            ${state.notice ? `<div class="notice notice-info" role="status">${escapeHtml(state.notice)}</div>` : ""}
            <div class="dir-list" role="list" aria-label="Subfolders">
              ${state.parent ? `<button type="button" class="dir-item dir-up" data-action="enter" data-path="${escapeHtml(state.parent)}" ${disabled}><span class="dir-icon" aria-hidden="true">${ICONS.up}</span><span class="dir-name">..</span></button>` : ""}
              ${entriesHtml}
            </div>
            ${state.truncated ? `<p class="muted small">Only the first 1000 folders are shown. Type a path above to go directly to a folder.</p>` : ""}
            <div class="selected-line"><span class="lib-picker-selected-label">Selected folder</span><code title="${escapeHtml(state.selectedPath)}">${escapeHtml(state.selectedPath)}</code></div>
          </div>
          <footer class="modal-footer">
            <div class="modal-note">${persistenceNote}</div>
            <div class="modal-actions">
              <button type="button" class="btn btn-ghost" data-action="default" ${disabled}>Use default</button>
              <button type="button" class="btn btn-ghost" data-action="close" ${disabled}>Cancel</button>
              <button type="button" class="btn btn-primary" data-action="select" ${disabled}>${state.busy ? "Saving…" : "Select this folder"}</button>
            </div>
          </footer>
        </div>
      </div>`;

    const backdrop = modalRoot.querySelector("[data-modal-backdrop]");
    if (backdrop) {
      backdrop.addEventListener("click", (event) => {
        if (event.target === backdrop) closePicker();
      });
    }

    for (const button of modalRoot.querySelectorAll("[data-action]")) {
      button.addEventListener("click", () => {
        const action = button.dataset.action;
        if (action === "close") closePicker();
        else if (action === "enter" || action === "root") navigateTo(button.dataset.path || "");
        else if (action === "select") selectCurrent();
        else if (action === "default") selectDefault();
      });
    }

    const form = modalRoot.querySelector('[data-form="go"]');
    if (form) {
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const value = form.elements.path.value.trim();
        if (value) navigateTo(value);
      });
    }

    if (state.focusInput) {
      state.focusInput = false;
      const input = modalRoot.querySelector('input[name="path"]');
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
    const openModal = modalRoot.querySelector(".modal");
    if (openModal && !openModal.contains(document.activeElement)) {
      const target = openModal.querySelector('input:not([disabled]), button:not([disabled])');
      if (target instanceof HTMLElement) target.focus();
    }
  }

  async function navigateTo(path) {
    if (!picker) return;
    picker.busy = true;
    picker.error = "";
    if (path !== picker.path) picker.typedPath = path;
    renderModal();

    try {
      const result = await api(`/api/fs/list?path=${encodeURIComponent(path)}`);
      if (!picker) return;
      picker.path = result.path;
      picker.parent = result.parent;
      picker.roots = result.roots || [];
      picker.entries = result.entries || [];
      picker.truncated = Boolean(result.truncated);
      picker.selectedPath = result.path;
      picker.typedPath = result.path;
      picker.error = "";
      picker.notice = "";
    } catch (error) {
      if (!picker) return;
      picker.selectedPath = path.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
      picker.error = "";
      picker.notice = /not found/i.test(error.message)
        ? "This folder does not exist yet. Select this path to create it, or browse to a parent folder."
        : error.message;
    }
    picker.busy = false;
    renderModal();
  }

  async function openPickerFor({ target, label, eyebrow, path }) {
    picker = {
      provider: target,
      isDefault: target === "default",
      eyebrow,
      label,
      path,
      parent: null,
      roots: data
        ? (Array.isArray(data.roots) && data.roots.length ? data.roots : [data.dataDir, ...(data.mounts || []).map((mount) => mount.containerPath)])
        : [],
      entries: [],
      truncated: false,
      selectedPath: path,
      typedPath: path,
      error: "",
      notice: "",
      busy: true,
      focusInput: false,
    };
    pickerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.addEventListener("keydown", onModalKey);
    renderModal();
    await navigateTo(path);
    if (picker) {
      picker.focusInput = true;
      renderModal();
    }
  }

  function openPicker(providerId) {
    const provider = data && data.providers.find((item) => item.provider === providerId);
    if (!provider) return;
    void openPickerFor({
      target: provider.provider,
      label: provider.label,
      eyebrow: "Download folder for",
      path: provider.path,
    });
  }

  function openDefaultPicker() {
    if (!data) return;
    void openPickerFor({
      target: "default",
      label: "Default models folder",
      eyebrow: "Base folder for models",
      path: data.defaultModelsDir || data.dataDir,
    });
  }

  async function saveFolder(path) {
    if (!picker) return;
    const target = picker.provider;
    picker.busy = true;
    picker.error = "";
    picker.notice = "";
    renderModal();

    try {
      if (target === "default") {
        const result = await api("/api/folders/default", {
          method: "PUT",
          body: { path },
        });
        closePicker();
        if (data) {
          data.defaultModelsDir = result.defaultModelsDir;
          data.providers = result.providers;
        }
        render();
        toast("Default models folder saved.", "success");
      } else {
        const result = await api(`/api/folders/${encodeURIComponent(target)}`, {
          method: "PUT",
          body: { path },
        });
        const folder = result.folder;
        closePicker();
        applyFolderUpdate(folder);
        toast(`${folder.label} folder saved.`, "success");
      }
    } catch (error) {
      if (!picker) return;
      picker.busy = false;
      picker.error = error.message;
      renderModal();
    }
  }

  function selectCurrent() {
    if (!picker) return;
    saveFolder(picker.selectedPath);
  }

  function selectDefault() {
    if (!picker || !data) return;
    if (picker.provider === "default") {
      saveFolder(data.dataDir);
      return;
    }
    const provider = data.providers.find((item) => item.provider === picker.provider);
    if (provider) saveFolder(provider.defaultPath);
  }

  // -------------------------------------------------------------------------
  // Events and start
  // -------------------------------------------------------------------------

  root.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-action]") : null;
    if (!button) return;
    const action = button.dataset.action;
    if (action === "change") openPicker(button.dataset.provider || "");
    else if (action === "change-default") openDefaultPicker();
    else if (action === "reset") resetFolder(button.dataset.provider || "");
    else if (action === "reset-default") resetDefaultFolder();
    else if (action === "reload") refresh();
  });

  hydra.registerPanel("folders", { onShow: () => refresh() });
  await refresh();
}
