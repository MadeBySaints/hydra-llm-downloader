// Folders panel: per-provider download folders with a directory picker modal.

export async function mount(root, hydra) {
  const { api, toast, escapeHtml } = hydra;

  let data = null;
  let picker = null;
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
    const keptBadge = provider.persistent
      ? `<span class="badge badge-ok">kept</span>`
      : `<span class="badge badge-warn">temporary</span>`;
    const hostValue = provider.hostPath
      ? `<code class="path-value">${escapeHtml(provider.hostPath)}</code>`
      : `<span class="muted">${data.inDocker ? "Not inside a host mount" : "—"}</span>`;

    return `
      <article class="card folder-card" data-provider="${escapeHtml(provider.provider)}">
        <header class="card-head">
          <div class="card-title">
            <span class="provider-dot ${providerBadge(provider.provider)}" aria-hidden="true"></span>
            <h3>${escapeHtml(provider.label)}</h3>
          </div>
          ${keptBadge}
        </header>
        <dl class="kv">
          <div>
            <dt>Folder in app</dt>
            <dd><code class="path-value">${escapeHtml(provider.path)}</code></dd>
          </div>
          <div>
            <dt>On your host</dt>
            <dd>${hostValue}</dd>
          </div>
        </dl>
        <footer class="card-actions">
          <button type="button" class="btn btn-primary" data-action="change" data-provider="${escapeHtml(provider.provider)}">Change folder</button>
          <button type="button" class="btn btn-ghost" data-action="reset" data-provider="${escapeHtml(provider.provider)}" ${provider.isDefault ? "disabled" : ""}>Use default</button>
        </footer>
      </article>`;
  }

  function render() {
    if (loadError) {
      root.innerHTML = `
        <div class="notice notice-error">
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
      ? `<div class="notice notice-info">
           <strong>Docker:</strong> folders inside a host mount are kept on your machine. Folders outside a mount are temporary and are lost when the container is rebuilt.
           ${mountChips}
         </div>`
      : `<div class="notice">
           <strong>Local mode:</strong> downloads go straight to folders on this computer. Pick any folder on any drive. Each provider keeps its own folder.
         </div>`;

    root.innerHTML = `
      ${intro}
      <div class="card-grid">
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

  // -------------------------------------------------------------------------
  // Folder picker modal
  // -------------------------------------------------------------------------

  function closePicker() {
    picker = null;
    modalRoot.innerHTML = "";
    document.removeEventListener("keydown", onModalKey);
  }

  function onModalKey(event) {
    if (event.key === "Escape" && picker) {
      event.preventDefault();
      closePicker();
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
            <span class="dir-icon" aria-hidden="true">▸</span>
            <span class="dir-name">${escapeHtml(entry.name)}</span>
            ${entry.persistent ? "" : `<span class="badge badge-warn">temporary</span>`}
          </button>`).join("")
      : `<p class="muted empty-dirs">No subfolders here.</p>`;

    const rootsHtml = state.roots.length
      ? `<div class="root-chips">
           <span class="mount-label">Jump to</span>
           ${state.roots.map((item) => `<button type="button" class="chip" data-action="root" data-path="${escapeHtml(item)}" ${disabled}>${escapeHtml(item)}</button>`).join("")}
         </div>`
      : "";

    const persistenceNote = temporary
      ? `<div class="picker-warning"><span class="badge badge-warn">temporary</span> This path is outside a host mount. Downloads here are lost when the container is rebuilt.</div>`
      : "";

    modalRoot.innerHTML = `
      <div class="modal-backdrop" data-modal-backdrop>
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="picker-title">
          <header class="modal-header">
            <div>
              <p class="eyebrow">Download folder for</p>
              <h2 id="picker-title">${escapeHtml(state.label)}</h2>
            </div>
            <button type="button" class="icon-btn" data-action="close" aria-label="Close folder picker">✕</button>
          </header>
          <div class="modal-body">
            <form class="path-input-row" data-form="go" novalidate>
              <input type="text" name="path" value="${escapeHtml(state.typedPath)}" placeholder="${escapeHtml(examplePath)}" spellcheck="false" autocomplete="off" aria-label="Folder path" ${disabled}>
              <button type="submit" class="btn" ${disabled}>Go</button>
            </form>
            ${rootsHtml}
            ${state.error ? `<div class="notice notice-error" role="alert">${escapeHtml(state.error)}</div>` : ""}
            ${state.notice ? `<div class="notice notice-info" role="status">${escapeHtml(state.notice)}</div>` : ""}
            <div class="dir-list" role="list" aria-label="Subfolders">
              ${state.parent ? `<button type="button" class="dir-item dir-up" data-action="enter" data-path="${escapeHtml(state.parent)}" ${disabled}><span class="dir-icon" aria-hidden="true">↰</span><span class="dir-name">..</span></button>` : ""}
              ${entriesHtml}
            </div>
            ${state.truncated ? `<p class="muted small">Only the first 1000 folders are shown. Type a path above to go directly to a folder.</p>` : ""}
            <p class="muted small selected-line">Selected: <code>${escapeHtml(state.selectedPath)}</code></p>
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

  async function openPicker(providerId) {
    const provider = data && data.providers.find((item) => item.provider === providerId);
    if (!provider) return;
    picker = {
      provider: provider.provider,
      label: provider.label,
      path: provider.path,
      parent: null,
      roots: data
        ? (Array.isArray(data.roots) && data.roots.length ? data.roots : [data.dataDir, ...(data.mounts || []).map((mount) => mount.containerPath)])
        : [],
      entries: [],
      truncated: false,
      selectedPath: provider.path,
      typedPath: provider.path,
      error: "",
      notice: "",
      busy: true,
      focusInput: false,
    };
    document.addEventListener("keydown", onModalKey);
    renderModal();
    await navigateTo(provider.path);
    if (picker) {
      picker.focusInput = true;
      renderModal();
    }
  }

  async function saveFolder(path) {
    if (!picker) return;
    const provider = picker.provider;
    picker.busy = true;
    picker.error = "";
    picker.notice = "";
    renderModal();

    try {
      const result = await api(`/api/folders/${encodeURIComponent(provider)}`, {
        method: "PUT",
        body: { path },
      });
      const folder = result.folder;
      closePicker();
      applyFolderUpdate(folder);
      toast(`${folder.label} folder saved.`, "success");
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
    else if (action === "reset") resetFolder(button.dataset.provider || "");
    else if (action === "reload") refresh();
  });

  hydra.registerPanel("folders", { onShow: () => refresh() });
  await refresh();
}
