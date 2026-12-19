// Backup tab: back up chats and settings, download a backup, restore or delete it.

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, registerPanel } = hydra;

  root.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>Backup &amp; restore</h2>
        <p>Save a copy of your chats and settings. Model files are not included because they are large and can be downloaded again. Saved tokens and API keys are left out of backups on purpose; enter them again after a restore.</p>
      </div>
      <div class="inst-head-actions">
        <button type="button" class="btn btn-primary btn-small" id="backup-create">Back up now</button>
        <button type="button" class="btn btn-ghost btn-small" id="backup-refresh">Refresh</button>
      </div>
    </div>
    <div class="notice">
      Backups are stored in the <code>backups</code> folder inside your data folder. Up to 20 recent backups are kept. Before every restore HydraLLMStudio makes a safety backup of the current data.
    </div>
    <div id="backup-note"></div>
    <div id="backup-list" class="backup-list">
      <p class="loading">Loading backups…</p>
    </div>
  `;

  const els = {
    create: root.querySelector("#backup-create"),
    refresh: root.querySelector("#backup-refresh"),
    note: root.querySelector("#backup-note"),
    list: root.querySelector("#backup-list"),
  };

  const state = {
    backups: null,
    loading: true,
    error: "",
    creating: false,
    busy: new Set(),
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
    if (state.loading && !state.backups) {
      els.list.innerHTML = `<p class="loading">Loading backups…</p>`;
      return;
    }
    if (state.error && !state.backups) {
      els.list.innerHTML = `
        <div class="notice notice-error" role="alert">
          <strong>Could not load backups.</strong> ${escapeHtml(state.error)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-backup-action="refresh">Try again</button></div>
        </div>`;
      return;
    }
    const backups = state.backups || [];
    if (backups.length === 0) {
      els.list.innerHTML = `
        <div class="empty-state">
          <h2>No backups yet</h2>
          <p>Press <strong>Back up now</strong> to save your chats and settings. Make one before you compact a chat, change folders, or update the app.</p>
        </div>`;
      return;
    }
    els.list.innerHTML = backups
      .map((backup) => {
        const busy = state.busy.has(backup.name);
        const disabled = busy ? "disabled" : "";
        const validBadge = backup.valid
          ? `<span class="badge badge-ok">Backup</span>`
          : `<span class="badge badge-danger">Unreadable</span>`;
        const chatCount = typeof backup.chatCount === "number" ? `${backup.chatCount} ${backup.chatCount === 1 ? "chat" : "chats"}` : "";
        return `
          <article class="card backup-card">
            <header class="backup-card-head">
              <div>
                <h3>${escapeHtml(reasonLabel(backup.reason))}</h3>
                <p class="muted small">${escapeHtml(formatDate(backup.createdAt) || backup.name)} · ${escapeHtml(formatBytes(backup.sizeBytes))}${chatCount ? ` · ${escapeHtml(chatCount)}` : ""}</p>
                <code class="path-value">${escapeHtml(backup.name)}</code>
              </div>
              ${validBadge}
            </header>
            <div class="backup-actions">
              <a class="btn btn-ghost btn-small${backup.valid ? "" : " is-disabled"}" href="/api/backups/${encodeURIComponent(backup.name)}/download" download ${backup.valid ? "" : "aria-disabled=\"true\""}>Download</a>
              <button type="button" class="btn btn-primary btn-small" data-backup-action="restore" data-name="${escapeHtml(backup.name)}" ${backup.valid ? disabled : "disabled"}>Restore</button>
              <button type="button" class="btn btn-ghost btn-small" data-backup-action="delete" data-name="${escapeHtml(backup.name)}" ${disabled}>Delete</button>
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
      if (state.backups) {
        render();
      } else {
        render();
      }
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
    render();
    try {
      const result = await api(`/api/backups/${encodeURIComponent(name)}/restore`, { method: "POST", body: {} });
      toast(`Restored ${result.chats} ${result.chats === 1 ? "chat" : "chats"}. Safety backup: ${result.safetyBackup}`, "success");
      setTimeout(() => location.reload(), 900);
    } catch (error) {
      state.busy.delete(name);
      render();
      toast(error && error.message ? error.message : "Could not restore the backup.", "error");
    }
  }

  async function deleteBackup(name) {
    if (!name || state.busy.has(name)) return;
    if (!window.confirm(`Delete backup "${name}"? This cannot be undone.`)) return;
    state.busy.add(name);
    render();
    try {
      await api(`/api/backups/${encodeURIComponent(name)}`, { method: "DELETE" });
      state.busy.delete(name);
      toast("Backup deleted.", "success");
      await load({ silent: true });
    } catch (error) {
      state.busy.delete(name);
      render();
      toast(error && error.message ? error.message : "Could not delete the backup.", "error");
    }
  }

  els.create.addEventListener("click", () => createBackup());
  els.refresh.addEventListener("click", () => load());
  root.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-backup-action]") : null;
    if (!button) return;
    const action = button.dataset.backupAction;
    if (action === "refresh") load();
    else if (action === "restore") restoreBackup(button.dataset.name || "");
    else if (action === "delete") deleteBackup(button.dataset.name || "");
  });

  registerPanel("backup", { onShow: () => load({ silent: true }) });
  render();
  await load({ silent: true });
}
