// Install tab: GUI downloads, command line installs and winget, with output.

const KIND_LABELS = {
  gui: "GUI / download",
  cli: "Command line",
  winget: "winget",
};

const KIND_BADGES = {
  gui: "badge-info",
  cli: "badge-manual",
  winget: "badge-ok",
};

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, registerPanel } = hydra;

  root.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>Install tools</h2>
        <p>Install Ollama, llama.cpp and desktop apps for local models. Use the GUI installer, copy a command line install, or use winget on Windows. Hydra checks what is already installed.</p>
      </div>
      <div class="inst-head-actions">
        <span class="badge badge-muted" id="inst-os-badge">Checking…</span>
        <button type="button" class="btn btn-ghost btn-small" id="inst-refresh">Refresh</button>
      </div>
    </div>
    <div id="inst-note"></div>
    <div id="inst-tools" class="inst-list">
      <p class="loading">Checking this computer…</p>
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

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  function methodHtml(tool, method) {
    const job = jobFor(tool.id);
    const blocked = Boolean(state.pendingRun && state.pendingRun.toolId === tool.id) || Boolean(job && job.status === "running");
    const copyAttrs = `data-inst-copy-tool="${escapeHtml(tool.id)}" data-inst-copy-method="${escapeHtml(method.id)}"`;
    const commandHtml = method.command
      ? `
        <div class="inst-command">
          <code>${escapeHtml(method.command)}</code>
          <button type="button" class="btn btn-ghost btn-small" ${copyAttrs}>Copy</button>
        </div>`
      : "";
    const actions = [];
    if (method.url) {
      actions.push(`<a class="btn btn-primary btn-small" href="${escapeHtml(method.url)}" target="_blank" rel="noopener noreferrer">Open download page</a>`);
    }
    if (method.runnable) {
      const pending = Boolean(state.pendingRun && state.pendingRun.toolId === tool.id && state.pendingRun.methodId === method.id);
      actions.push(
        `<button type="button" class="btn btn-primary btn-small" data-inst-run-tool="${escapeHtml(tool.id)}" data-inst-run-method="${escapeHtml(method.id)}" ${blocked ? "disabled" : ""}>${pending ? "Starting…" : "Run install"}</button>`,
      );
    }
    const noteHtml = method.note ? `<p class="inst-method-note muted small">${escapeHtml(method.note)}</p>` : "";
    return `
      <div class="inst-method">
        <div class="inst-method-head">
          <span class="badge ${KIND_BADGES[method.kind] || "badge-muted"}">${escapeHtml(KIND_LABELS[method.kind] || method.kind)}</span>
          <span class="inst-method-label">${escapeHtml(method.label)}</span>
        </div>
        <p class="inst-method-desc muted small">${escapeHtml(method.description)}</p>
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
      ? `<span class="badge badge-info">Running</span>`
      : job.status === "done"
        ? `<span class="badge badge-ok">Done</span>`
        : `<span class="badge badge-danger">Failed${typeof job.exitCode === "number" ? ` (exit code ${escapeHtml(String(job.exitCode))})` : ""}</span>`;
    const dismiss = running
      ? ""
      : `<button type="button" class="btn btn-ghost btn-small" data-inst-dismiss="${escapeHtml(tool.id)}">Hide output</button>`;
    const output = job.output && job.output.trim() ? escapeHtml(job.output) : `<span class="inst-empty-output">${running ? "Waiting for output…" : "No output."}</span>`;
    return `
      <div class="inst-console" data-inst-console="${escapeHtml(tool.id)}">
        <div class="inst-console-head">
          <span class="inst-console-spacer"></span>
          <span class="inst-console-title">${escapeHtml(job.label || "Install output")}</span>
          ${statusBadge}
          ${dismiss}
        </div>
        <pre>${output}</pre>
      </div>`;
  }

  function toolHtml(tool) {
    const installedBadge = tool.installed
      ? `<span class="badge badge-ok">Installed</span>`
      : `<span class="badge badge-muted">Not found</span>`;
    const foundLine = tool.installed && tool.foundAt
      ? `<p class="muted small inst-found">Found: <code class="path-value">${escapeHtml(tool.foundAt)}</code></p>`
      : "";
    return `
      <article class="card inst-card" data-inst-tool="${escapeHtml(tool.id)}">
        <header class="inst-card-head">
          <div>
            <div class="inst-title-row">
              <h3>${escapeHtml(tool.name)}</h3>
              ${installedBadge}
            </div>
            <p class="inst-summary">${escapeHtml(tool.summary)}</p>
            ${foundLine}
          </div>
        </header>
        <div class="inst-methods">
          ${tool.methods.map((method) => methodHtml(tool, method)).join("")}
        </div>
        <p class="inst-hint muted small">${escapeHtml(tool.portHint)}</p>
        ${consoleHtml(tool)}
      </article>`;
  }

  function renderCatalog() {
    if (state.loading && !state.catalog) {
      els.badge.className = "badge badge-muted";
      els.badge.textContent = "Checking…";
      els.note.innerHTML = "";
      els.tools.innerHTML = `<p class="loading">Checking this computer…</p>`;
      return;
    }
    if (state.error && !state.catalog) {
      els.badge.className = "badge badge-warn";
      els.badge.textContent = "Unknown";
      els.note.innerHTML = `<div class="notice notice-error" role="alert"><strong>Could not load the install list.</strong> ${escapeHtml(state.error)}</div>`;
      els.tools.innerHTML = "";
      return;
    }
    if (!state.catalog) return;
    const catalog = state.catalog;
    const osText = catalog.inDocker ? "Docker" : catalog.osLabel;
    els.badge.className = `badge ${catalog.canRun ? "badge-info" : "badge-warn"}`;
    els.badge.textContent = osText;
    els.note.innerHTML = `<div class="notice ${catalog.canRun ? "notice-info" : "notice-warn"}" role="status">${escapeHtml(catalog.note)}</div>`;
    els.tools.innerHTML = catalog.tools.map(toolHtml).join("");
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

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied to clipboard.", "info");
    } catch {
      toast("Could not copy. Select the command and copy it by hand.", "error");
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  els.refresh.addEventListener("click", async () => {
    els.refresh.disabled = true;
    await refreshCatalog(false);
    els.refresh.disabled = false;
  });

  els.tools.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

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
      if (method && method.command) copyText(method.command);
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
