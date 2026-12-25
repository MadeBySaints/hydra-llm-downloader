// Backup tab: back up chats and settings, download a backup, restore or delete it.

function icon(paths, size = 16) {
  return `<svg class="pp-icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
}

const ICONS = {
  archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
};

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, registerPanel } = hydra;

  root.innerHTML = `
    <div class="panel-head pp-head">
      <div>
        <p class="eyebrow">Data safety</p>
        <h2>Backup &amp; restore</h2>
        <p>Save a copy of your chats and settings. Model files are not included because they are large and can be downloaded again. Tokens and API keys are left out on purpose; enter them again after a restore.</p>
      </div>
      <div class="panel-actions backup-head-actions">
        <button type="button" class="btn btn-primary btn-small" id="backup-create">Back up now</button>
        <button type="button" class="btn btn-ghost btn-small" id="backup-refresh">Refresh</button>
      </div>
    </div>
    <div class="card backup-summary" aria-label="How backups work">
      <div class="backup-summary-item">
        <span class="backup-summary-label">Where</span>
        <span class="backup-summary-value"><code>backups</code> folder inside your data folder</span>
      </div>
      <div class="backup-summary-item">
        <span class="backup-summary-label">Kept</span>
        <span class="backup-summary-value">Newest 20 backups</span>
      </div>
      <div class="backup-summary-item">
        <span class="backup-summary-label">Before a restore</span>
        <span class="backup-summary-value">A safety backup of the current data is made first</span>
      </div>
    </div>
    <div class="section-head backup-list-head">
      <span class="section-label">Saved backups</span>
      <span class="section-count" id="backup-count" hidden></span>
      <span class="section-rule"></span>
    </div>
    <div id="backup-note" aria-live="polite"></div>
    <div id="backup-list" class="backup-list">
      <p class="loading pp-loading" role="status"><span class="pp-spinner" aria-hidden="true"></span>Loading backups…</p>
    </div>
  `;

  const els = {
    create: root.querySelector("#backup-create"),
    refresh: root.querySelector("#backup-refresh"),
    count: root.querySelector("#backup-count"),
    note: root.querySelector("#backup-note"),
    list: root.querySelector("#backup-list"),
  };

  const state = {
    backups: null,
    loading: true,
    error: "",
    creating: false,
    busy: new Set(),
    busyAction: new Map(),
  };

  function formatDate(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  }

  function reasonLabel(reason) {
    if (!reason || reason === "manual") return "Manual backup";
    if (reason === "before-restore") return "Safety backup before restore";
    return String(reason);
  }

  function render() {
    els.create.disabled = state.creating;
    els.create.textContent = state.creating ? "Saving…" : "Back up now";
    els.list.setAttribute("aria-busy", state.creating ? "true" : "false");

    const loaded = Boolean(state.backups);
    const backups = state.backups || [];
    els.count.hidden = !loaded || backups.length === 0;
    if (loaded) {
      els.count.textContent = `${backups.length} ${backups.length === 1 ? "backup" : "backups"}`;
    }

    if (state.loading && !state.backups) {
      els.note.innerHTML = "";
      els.list.innerHTML = `<p class="loading pp-loading" role="status"><span class="pp-spinner" aria-hidden="true"></span>Loading backups…</p>`;
      return;
    }
    if (state.error && !state.backups) {
      els.note.innerHTML = "";
      els.list.innerHTML = `
        <div class="notice notice-error" role="alert">
          <strong>Could not load backups.</strong> ${escapeHtml(state.error)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-backup-action="refresh">Try again</button></div>
        </div>`;
      return;
    }
    if (!state.backups) return;

    els.note.innerHTML = state.error
      ? `<div class="notice notice-error" role="alert"><strong>Could not refresh backups.</strong> ${escapeHtml(state.error)}</div>`
      : "";

    if (backups.length === 0) {
      els.list.innerHTML = `
        <div class="empty-state backup-empty">
          <span class="empty-icon" aria-hidden="true">${icon(ICONS.archive, 18)}</span>
          <h2>No backups yet</h2>
          <p>Make your first backup to keep a safe copy of your chats and settings. Do it before you compact a chat, change folders, or update the app.</p>
          <div class="empty-actions">
            <button type="button" class="btn btn-primary" data-backup-action="create" ${state.creating ? "disabled" : ""}>${state.creating ? "Saving…" : "Back up now"}</button>
          </div>
        </div>`;
      return;
    }

    els.list.innerHTML = backups
      .map((backup) => {
        const busy = state.busy.has(backup.name);
        const action = state.busyAction.get(backup.name) || "";
        const disabled = busy ? "disabled" : "";
        const canRestore = backup.valid && !busy;
        const canDownload = backup.valid && !busy;
        const validBadge = backup.valid
          ? `<span class="badge badge-ok backup-valid"><span class="pp-dot" aria-hidden="true"></span>Valid</span>`
          : `<span class="badge badge-danger backup-valid"><span class="pp-dot" aria-hidden="true"></span>Unreadable</span>`;
        const chatCount = typeof backup.chatCount === "number" ? `${backup.chatCount} ${backup.chatCount === 1 ? "chat" : "chats"}` : "";
        const dateText = formatDate(backup.createdAt) || "Date unknown";
        const metaParts = [dateText, formatBytes(backup.sizeBytes), chatCount].filter(Boolean);
        const restoreLabel = action === "restore" ? "Restoring…" : "Restore";
        const deleteLabel = action === "delete" ? "Deleting…" : "Delete";
        return `
          <article class="card backup-card${backup.valid ? "" : " is-invalid"}${busy ? " is-busy" : ""}">
            <header class="backup-card-head">
              <span class="backup-card-icon" aria-hidden="true">${icon(ICONS.file, 16)}</span>
              <div class="backup-card-title">
                <div class="backup-title-row">
                  <h3>${escapeHtml(reasonLabel(backup.reason))}</h3>
                  ${validBadge}
                </div>
                <p class="backup-meta">${escapeHtml(metaParts.join(" · "))}</p>
              </div>
            </header>
            <code class="backup-file-name" title="${escapeHtml(backup.name)}">${escapeHtml(backup.name)}</code>
            <div class="backup-actions">
              ${canDownload
                ? `<a class="btn btn-small" href="/api/backups/${encodeURIComponent(backup.name)}/download" download>Download</a>`
                : `<button type="button" class="btn btn-small" disabled title="This backup cannot be downloaded.">Download</button>`}
              <button type="button" class="btn btn-primary btn-small" data-backup-action="restore" data-name="${escapeHtml(backup.name)}" ${canRestore ? disabled : "disabled"}>${restoreLabel}</button>
              <button type="button" class="btn btn-ghost btn-small backup-delete" data-backup-action="delete" data-name="${escapeHtml(backup.name)}" ${disabled}>${deleteLabel}</button>
            </div>
          </article>`;
      })
      .join("");
  }

  async function load({ silent = false } = {}) {
    if (!state.backups) {
      state.loading = true;
      render();
    }
    try {
      const data = await api("/api/backups");
      state.backups = Array.isArray(data && data.backups) ? data.backups : [];
      state.error = "";
      state.loading = false;
      render();
      if (!silent) toast("Backup list refreshed.", "info");
    } catch (error) {
      state.loading = false;
      state.error = error && error.message ? error.message : "Could not load backups.";
      render();
      if (!silent) toast(state.error, "error");
    }
  }

  async function createBackup() {
    if (state.creating) return;
    state.creating = true;
    render();
    try {
      const data = await api("/api/backups", { method: "POST", body: {} });
      const backup = data && data.backup ? data.backup : null;
      state.creating = false;
      toast(backup ? `Backup saved: ${backup.name}` : "Backup saved.", "success");
      await load({ silent: true });
    } catch (error) {
      state.creating = false;
      render();
      toast(error && error.message ? error.message : "Could not make a backup.", "error");
    }
  }

  async function restoreBackup(name) {
    if (!name || state.busy.has(name)) return;
    const ok = window.confirm(
      `Restore backup "${name}"?\n\nYour current chats and settings are replaced. A safety backup of the current data is made first. The page reloads when the restore is done.`,
    );
    if (!ok) return;
    state.busy.add(name);
    state.busyAction.set(name, "restore");
    render();
    try {
      const result = await api(`/api/backups/${encodeURIComponent(name)}/restore`, { method: "POST", body: {} });
      toast(`Restored ${result.chats} ${result.chats === 1 ? "chat" : "chats"}. Safety backup: ${result.safetyBackup}`, "success");
      setTimeout(() => location.reload(), 900);
    } catch (error) {
      state.busy.delete(name);
      state.busyAction.delete(name);
      render();
      toast(error && error.message ? error.message : "Could not restore the backup.", "error");
    }
  }

  async function deleteBackup(name) {
    if (!name || state.busy.has(name)) return;
    if (!window.confirm(`Delete backup "${name}"? This cannot be undone.`)) return;
    state.busy.add(name);
    state.busyAction.set(name, "delete");
    render();
    try {
      await api(`/api/backups/${encodeURIComponent(name)}`, { method: "DELETE" });
      state.busy.delete(name);
      state.busyAction.delete(name);
      toast("Backup deleted.", "success");
      await load({ silent: true });
    } catch (error) {
      state.busy.delete(name);
      state.busyAction.delete(name);
      render();
      toast(error && error.message ? error.message : "Could not delete the backup.", "error");
    }
  }

  els.create.addEventListener("click", () => createBackup());
  els.refresh.addEventListener("click", async () => {
    els.refresh.disabled = true;
    els.refresh.textContent = "Refreshing…";
    await load();
    els.refresh.disabled = false;
    els.refresh.textContent = "Refresh";
  });
  root.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-backup-action]") : null;
    if (!button) return;
    const action = button.dataset.backupAction;
    if (action === "create") createBackup();
    else if (action === "refresh") load();
    else if (action === "restore") restoreBackup(button.dataset.name || "");
    else if (action === "delete") deleteBackup(button.dataset.name || "");
  });

  registerPanel("backup", { onShow: () => load({ silent: true }) });
  render();
  await load({ silent: true });
}
