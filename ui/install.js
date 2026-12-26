// Install tab: GUI downloads, command line installs and winget, with output.

const KIND_LABELS = {
  gui: "Download",
  cli: "Command line",
  winget: "winget",
};

const KIND_BADGES = {
  gui: "badge-info",
  cli: "badge-manual",
  winget: "badge-ok",
};

function icon(paths, size = 18) {
  return `<svg class="pp-icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
}

const TOOL_ICONS = {
  ollama: '<path d="M12 3v4"/><rect x="4" y="7" width="16" height="12" rx="3"/><path d="M9 12h.01M15 12h.01M9 16h6"/>',
  llamacpp: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  lmstudio: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  jan: '<path d="M21 8 12 3 3 8v8l9 5 9-5V8Z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  freellmapi: '<circle cx="5" cy="12" r="2"/><circle cx="19" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><path d="M7 12h5l5-6M12 12l5 6"/>',
  "claude-code": '<path d="M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8Z"/><path d="m19 15 .9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9Z"/>',
  "codex-cli": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  buffy: '<rect x="4" y="6" width="16" height="12" rx="4"/><path d="M9 12h.01M15 12h.01M9 16c1.8 1 4.2 1 6 0"/>',
  freecode: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5M13 5l-2 14"/>',
  capy: '<path d="M5 14c0-4 3-7 7-7s7 3 7 7v3H5Z"/><path d="M8 11h.01M16 11h.01M10 16h4"/>',
  default: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
};

const CONSOLE_ICON = '<path d="m5 8 3 3-3 3M11 14h5"/><rect x="3" y="4" width="18" height="16" rx="2"/>';

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, registerPanel } = hydra;

  root.innerHTML = `
    <div class="panel-head pp-head">
      <div>
        <p class="eyebrow">Local tools</p>
        <h2>Install tools</h2>
        <p>Set up local model tools in a way that suits you. Hydra checks what is already installed, runs fixed install commands when you ask, and shows the live output.</p>
      </div>
      <div class="panel-actions inst-head-actions">
        <span class="badge badge-muted pp-os-badge" id="inst-os-badge"><span class="pp-dot" aria-hidden="true"></span>Checking…</span>
        <button type="button" class="btn btn-ghost btn-small" id="inst-refresh" aria-label="Check installed tools again">Refresh</button>
      </div>
    </div>
    <div id="inst-note"></div>
    <div id="inst-tools" class="inst-list">
      <p class="loading pp-loading" role="status"><span class="pp-spinner" aria-hidden="true"></span>Checking this computer…</p>
    </div>
  `;

  const els = {
    badge: root.querySelector("#inst-os-badge"),
    refresh: root.querySelector("#inst-refresh"),
    note: root.querySelector("#inst-note"),
    tools: root.querySelector("#inst-tools"),
  };

  const state = {
    catalog: null,
    error: "",
    loading: true,
    pendingRun: null, // { toolId, methodId }
    jobs: new Map(), // toolId -> { id, status, label, command, output, exitCode, failures }
  };

  let copyResetTimer = null;

  function findTool(toolId) {
    if (!state.catalog) return null;
    return state.catalog.tools.find((tool) => tool.id === toolId) || null;
  }

  function findMethod(tool, methodId) {
    if (!tool) return null;
    return tool.methods.find((method) => method.id === methodId) || null;
  }

  function jobFor(toolId) {
    return state.jobs.get(toolId) || null;
  }

  function jobIsRunning(toolId) {
    const job = jobFor(toolId);
    return Boolean(job && job.status === "running");
  }

  function setOsBadge(kind, text) {
    els.badge.className = `badge ${kind} pp-os-badge`;
    els.badge.innerHTML = `<span class="pp-dot" aria-hidden="true"></span>${escapeHtml(text)}`;
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  function methodTitle(method) {
    return method.label || method.kind;
  }

  function methodHtml(tool, method, primaryId) {
    const job = jobFor(tool.id);
    const blocked = Boolean(state.pendingRun && state.pendingRun.toolId === tool.id) || Boolean(job && job.status === "running");
    const copyAttrs = `data-inst-copy-tool="${escapeHtml(tool.id)}" data-inst-copy-method="${escapeHtml(method.id)}"`;
    const kindLabel = KIND_LABELS[method.kind] || method.kind;
    const title = methodTitle(method);
    const showKind = method.kind !== "winget" || !title.toLowerCase().startsWith("winget");
    const kindHtml = showKind
      ? `<span class="badge ${KIND_BADGES[method.kind] || "badge-muted"} inst-kind">${escapeHtml(kindLabel)}</span>`
      : "";
    const commandHtml = method.command
      ? `
        <div class="inst-command">
          <div class="inst-command-bar">
            <span class="inst-command-label">Command</span>
            <button type="button" class="btn btn-ghost btn-small inst-copy-btn" ${copyAttrs} title="Copy command">Copy</button>
          </div>
          <pre tabindex="0" aria-label="Install command for ${escapeHtml(tool.name)}"><code>${escapeHtml(method.command)}</code></pre>
        </div>`
      : "";
    const isPrimary = primaryId && method.id === primaryId;
    const btnClass = isPrimary ? "btn btn-primary btn-small" : "btn btn-small";
    const actions = [];
    if (method.url) {
      actions.push(`<a class="${btnClass}" href="${escapeHtml(method.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(method.linkLabel || "Open download page")}</a>`);
    }
    if (method.runnable) {
      const pending = Boolean(state.pendingRun && state.pendingRun.toolId === tool.id && state.pendingRun.methodId === method.id);
      actions.push(
        `<button type="button" class="${btnClass}" data-inst-run-tool="${escapeHtml(tool.id)}" data-inst-run-method="${escapeHtml(method.id)}" ${blocked ? "disabled" : ""}>${pending ? "Starting…" : "Run install"}</button>`,
      );
    }
    const noteHtml = method.note ? `<p class="inst-method-note muted small">${escapeHtml(method.note)}</p>` : "";
    return `
      <div class="inst-method">
        <div class="inst-method-head">
          ${kindHtml}
          <h4 class="inst-method-label">${escapeHtml(title)}</h4>
        </div>
        <p class="inst-method-desc">${escapeHtml(method.description)}</p>
        ${commandHtml}
        ${noteHtml}
        ${actions.length ? `<div class="inst-method-actions">${actions.join("")}</div>` : ""}
      </div>`;
  }

  function consoleHtml(tool) {
    const job = jobFor(tool.id);
    if (!job) return "";
    const running = job.status === "running";
    const statusBadge = running
      ? `<span class="badge badge-info inst-status"><span class="pp-dot" aria-hidden="true"></span>Running</span>`
      : job.status === "done"
        ? `<span class="badge badge-ok inst-status"><span class="pp-dot" aria-hidden="true"></span>Done</span>`
        : `<span class="badge badge-danger inst-status"><span class="pp-dot" aria-hidden="true"></span>Failed${typeof job.exitCode === "number" ? ` (exit code ${escapeHtml(String(job.exitCode))})` : ""}</span>`;
    const dismiss = running
      ? ""
      : `<button type="button" class="btn btn-ghost btn-small" data-inst-dismiss="${escapeHtml(tool.id)}">Hide output</button>`;
    const output = job.output && job.output.trim() ? escapeHtml(job.output) : `<span class="inst-empty-output">${running ? "Waiting for output…" : "No output."}</span>`;
    return `
      <div class="inst-console" data-inst-console="${escapeHtml(tool.id)}">
        <div class="inst-console-head">
          <span class="inst-console-icon" aria-hidden="true">${icon(CONSOLE_ICON, 15)}</span>
          <span class="inst-console-title">${escapeHtml(job.label || "Install output")}</span>
          ${statusBadge}
          ${dismiss}
        </div>
        <pre role="log" tabindex="0" aria-label="Install output for ${escapeHtml(tool.name)}">${output}</pre>
      </div>`;
  }

  function toolBriefHtml(tool) {
    const pros = Array.isArray(tool.pros) ? tool.pros : [];
    const stats = Array.isArray(tool.stats) ? tool.stats : [];
    if (!pros.length && !stats.length) return "";
    const prosHtml = pros.length
      ? `<div class="inst-brief-block">
          <h4 class="inst-brief-title">Pros</h4>
          <ul class="inst-pros" aria-label="Pros of ${escapeHtml(tool.name)}">${pros.map((pro) => `<li>${escapeHtml(pro)}</li>`).join("")}</ul>
        </div>`
      : "";
    const statsHtml = stats.length
      ? `<div class="inst-brief-block">
          <h4 class="inst-brief-title">Key stats</h4>
          <dl class="inst-stats" aria-label="Key stats for ${escapeHtml(tool.name)}">${stats.map((stat) => `<div class="inst-stat"><dt>${escapeHtml(stat.label)}</dt><dd>${escapeHtml(stat.value)}</dd></div>`).join("")}</dl>
        </div>`
      : "";
    return `<div class="inst-brief">${prosHtml}${statsHtml}</div>`;
  }

  function toolHtml(tool) {
    const installedBadge = tool.installed
      ? `<span class="badge badge-ok inst-status"><span class="pp-dot" aria-hidden="true"></span>Installed</span>`
      : `<span class="badge badge-muted inst-status"><span class="pp-dot" aria-hidden="true"></span>Not found</span>`;
    const foundLine = tool.installed && tool.foundAt
      ? `<p class="inst-found"><span class="inst-found-label">Found at</span><code class="path-value">${escapeHtml(tool.foundAt)}</code></p>`
      : "";
    const primary =
      tool.methods.find((method) => method.runnable) ||
      tool.methods.find((method) => method.url) ||
      null;
    const primaryId = primary ? primary.id : null;
    return `
      <article class="card inst-card" data-inst-tool="${escapeHtml(tool.id)}">
        <header class="inst-card-head">
          <div class="inst-card-id">
            <span class="inst-tool-icon" aria-hidden="true">${icon(TOOL_ICONS[tool.id] || TOOL_ICONS.default)}</span>
            <div class="inst-card-title">
              <div class="inst-title-row">
                <h3>${escapeHtml(tool.name)}</h3>
                ${installedBadge}
              </div>
              <p class="inst-summary">${escapeHtml(tool.summary)}</p>
              ${foundLine}
            </div>
          </div>
        </header>
        ${toolBriefHtml(tool)}
        <div class="inst-methods">
          ${tool.methods.map((method) => methodHtml(tool, method, primaryId)).join("")}
        </div>
        <p class="inst-hint">${escapeHtml(tool.portHint)}</p>
        ${consoleHtml(tool)}
      </article>`;
  }

  function renderCatalog() {
    if (state.loading && !state.catalog) {
      setOsBadge("badge-muted", "Checking…");
      els.note.innerHTML = "";
      els.tools.innerHTML = `<p class="loading pp-loading" role="status"><span class="pp-spinner" aria-hidden="true"></span>Checking this computer…</p>`;
      return;
    }
    if (state.error && !state.catalog) {
      setOsBadge("badge-warn", "Unknown");
      els.note.innerHTML = `
        <div class="notice notice-error" role="alert">
          <strong>Could not load the install list.</strong> ${escapeHtml(state.error)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-inst-retry="1">Try again</button></div>
        </div>`;
      els.tools.innerHTML = "";
      return;
    }
    if (!state.catalog) return;
    const catalog = state.catalog;
    const osText = catalog.inDocker ? "Docker" : catalog.osLabel;
    setOsBadge(catalog.canRun ? "badge-info" : "badge-warn", osText);
    els.note.innerHTML = `<div class="notice ${catalog.canRun ? "notice-info" : "notice-warn"} pp-notice" role="status">${escapeHtml(catalog.note)}</div>`;
    const installedCount = catalog.tools.filter((tool) => tool.installed).length;
    const totalCount = catalog.tools.length;
    const overview = `
      <div class="section-head inst-overview">
        <span class="section-label">Tools</span>
        <span class="section-count">${installedCount} of ${totalCount} installed</span>
        <span class="section-rule"></span>
      </div>`;
    els.tools.innerHTML = overview + catalog.tools.map(toolHtml).join("");
    // Keep install output scrolled to the newest line.
    for (const pre of els.tools.querySelectorAll(".inst-console pre")) {
      pre.scrollTop = pre.scrollHeight;
    }
  }

  // -------------------------------------------------------------------------
  // Data loading and job polling
  // -------------------------------------------------------------------------

  async function refreshCatalog(silent = false) {
    if (!state.catalog) {
      state.loading = true;
      renderCatalog();
    }
    try {
      const data = await api("/api/install");
      state.catalog = data;
      state.error = "";
      state.loading = false;
      renderCatalog();
      if (!silent) toast("Checked installed tools.", "info");
    } catch (error) {
      state.loading = false;
      state.error = error && error.message ? error.message : "Could not load the install list.";
      renderCatalog();
      if (!silent) toast(state.error, "error");
    }
  }

  function startPolling(toolId, jobId) {
    const tick = async () => {
      const current = state.jobs.get(toolId);
      if (!current || current.id !== jobId) return;
      try {
        const data = await api(`/api/install/jobs/${encodeURIComponent(jobId)}`);
        const latest = state.jobs.get(toolId);
        if (!latest || latest.id !== jobId) return;
        const job = data && data.job ? data.job : null;
        if (!job) throw new Error("Install job not found.");
        latest.status = job.status;
        latest.output = typeof job.output === "string" ? job.output : "";
        latest.exitCode = job.exitCode;
        latest.failures = 0;
        state.jobs.set(toolId, latest);
        renderCatalog();
        if (job.status === "running") {
          setTimeout(tick, 700);
          return;
        }
        if (job.status === "done") {
          toast(`${job.toolName || "Tool"} install finished. Check the output below.`, "success");
        } else {
          toast(`${job.toolName || "Tool"} install failed (exit code ${job.exitCode ?? "?"}). Read the output below.`, "error");
        }
        // Re-check which tools are installed now. Keep the output on screen.
        await refreshCatalog(true);
      } catch (error) {
        const latest = state.jobs.get(toolId);
        if (!latest || latest.id !== jobId) return;
        latest.failures = (latest.failures || 0) + 1;
        if (latest.failures >= 5) {
          latest.status = "error";
          latest.output += `\nLost connection to the Hydra server: ${error && error.message ? error.message : "unknown error"}\n`;
          state.jobs.set(toolId, latest);
          renderCatalog();
          toast("Lost contact with the install job. Check the output below.", "error");
          return;
        }
        setTimeout(tick, 1200);
      }
    };
    setTimeout(tick, 500);
  }

  async function runInstall(tool, method) {
    if (state.pendingRun || jobIsRunning(tool.id)) return;
    const command = method.command || "";
    const ok = window.confirm(`Run this install on your computer?\n\n${tool.name}: ${method.label}\n${command}\n\nHydra starts this command and shows its output below.`);
    if (!ok) return;
    state.pendingRun = { toolId: tool.id, methodId: method.id };
    renderCatalog();
    try {
      const data = await api("/api/install/run", { method: "POST", body: { tool: tool.id, method: method.id } });
      const job = data && data.job ? data.job : null;
      state.pendingRun = null;
      if (!job || !job.id) throw new Error("The server did not return an install job.");
      state.jobs.set(tool.id, {
        id: job.id,
        status: job.status || "running",
        label: `${job.label || method.label} · ${job.command || command}`,
        command: job.command || command,
        output: typeof job.output === "string" ? job.output : "",
        exitCode: job.exitCode ?? null,
        failures: 0,
      });
      renderCatalog();
      startPolling(tool.id, job.id);
    } catch (error) {
      state.pendingRun = null;
      renderCatalog();
      toast(error && error.message ? error.message : "Could not start the install.", "error");
    }
  }

  async function copyText(text, button) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied to clipboard.", "info");
      if (button) {
        for (const other of els.tools.querySelectorAll(".inst-copy-btn.is-copied")) {
          if (other !== button) {
            other.textContent = "Copy";
            other.classList.remove("is-copied");
          }
        }
        button.textContent = "Copied";
        button.classList.add("is-copied");
        clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          if (button.isConnected) {
            button.textContent = "Copy";
            button.classList.remove("is-copied");
          }
        }, 1600);
      }
    } catch {
      toast("Could not copy. Select the command and copy it by hand.", "error");
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  els.refresh.addEventListener("click", async () => {
    els.refresh.disabled = true;
    els.refresh.textContent = "Refreshing…";
    await refreshCatalog(false);
    els.refresh.disabled = false;
    els.refresh.textContent = "Refresh";
  });

  root.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const retryBtn = target.closest("[data-inst-retry]");
    if (retryBtn) {
      refreshCatalog(false);
      return;
    }

    const runBtn = target.closest("[data-inst-run-tool]");
    if (runBtn) {
      const tool = findTool(runBtn.dataset.instRunTool || "");
      const method = findMethod(tool, runBtn.dataset.instRunMethod || "");
      if (tool && method) runInstall(tool, method);
      return;
    }

    const copyBtn = target.closest("[data-inst-copy-tool]");
    if (copyBtn) {
      const tool = findTool(copyBtn.dataset.instCopyTool || "");
      const method = findMethod(tool, copyBtn.dataset.instCopyMethod || "");
      if (method && method.command) copyText(method.command, copyBtn);
      return;
    }

    const dismissBtn = target.closest("[data-inst-dismiss]");
    if (dismissBtn) {
      const toolId = dismissBtn.dataset.instDismiss || "";
      if (!jobIsRunning(toolId)) {
        state.jobs.delete(toolId);
        renderCatalog();
      }
    }
  });

  async function onShow() {
    // Installed detection is fast and can change while the app stays open.
    await refreshCatalog(true);
  }

  registerPanel("install", { onShow: () => onShow() });
  renderCatalog();
}
