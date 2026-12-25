// Harnesses & model visibility section, mounted into #harness-root in the Folders panel.

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes } = hydra;

  const STATE_LABELS = { visible: "Ready", action: "Setup needed", unavailable: "Unavailable" };
  const STATE_BADGES = { visible: "badge-ok", action: "badge-warn", unavailable: "badge-muted" };
  const PROVIDER_LABELS = { huggingface: "Hugging Face", ollama: "Ollama", llamacpp: "llama.cpp", modelscope: "ModelScope" };
  const KIND_LABELS = { cli: "CLI", runtime: "Runtime", app: "App", library: "Library" };
  const OS_TABS = [
    { id: "windows", label: "Windows" },
    { id: "macos", label: "macOS" },
    { id: "linux", label: "Linux" },
  ];
  const ICONS = {
    box: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 7v10l8 4 8-4V7Z"/><path d="m4 7 8 4 8-4"/><path d="M12 11v10"/></svg>`,
  };

  let data = null;
  let lastJson = "";
  let error = "";
  let busy = false;
  let inFlight = false;
  let stateOs = null;
  let lastFetch = 0;
  let requestSeq = 0;
  const expanded = new Set();

  function detectClientOS() {
    const text = `${navigator.userAgentData && navigator.userAgentData.platform ? navigator.userAgentData.platform : ""} ${navigator.platform || ""} ${navigator.userAgent || ""}`.toLowerCase();
    if (text.includes("win")) return "windows";
    if (text.includes("mac")) return "macos";
    if (text.includes("linux") || text.includes("x11")) return "linux";
    return null;
  }

  function currentOs() {
    return stateOs || (data && data.defaultOS) || detectClientOS() || "windows";
  }

  function osLabel(id) {
    const found = OS_TABS.find((tab) => tab.id === id);
    return found ? found.label : "Windows";
  }

  function renderHarnessCards(os) {
    return data.harnesses.map((def) => `
      <article class="card harness-card">
        <header class="harness-card-head">
          <h4>${escapeHtml(def.name)}</h4>
          <span class="badge badge-muted">${escapeHtml(KIND_LABELS[def.kind] || def.kind)}</span>
        </header>
        <p class="harness-note">${escapeHtml(def.notes)}</p>
        <dl class="harness-facts">
          <div>
            <dt>Env var</dt>
            <dd>${def.envVar ? `<code>${escapeHtml(def.envVar)}</code>` : `<span class="muted">none</span>`}</dd>
          </div>
          <div>
            <dt>Default host folder</dt>
            <dd><code>${escapeHtml((def.defaultFolders && def.defaultFolders[os]) || "")}</code></dd>
          </div>
        </dl>
      </article>`).join("");
  }

  function renderCommands(model, os) {
    const tabs = OS_TABS.map((tab) => `
      <button type="button" class="hm-os-tab ${tab.id === os ? "is-active" : ""}" role="tab" aria-selected="${tab.id === os ? "true" : "false"}" data-action="os" data-os="${tab.id}">${tab.label}</button>`).join("");

    const blocks = model.visibility.filter((vis) => vis.commands && vis.commands[os]);
    const blocksHtml = blocks.length
      ? blocks.map((vis) => `
          <div class="hm-cmd-block">
            <div class="hm-cmd-head">
              <div class="hm-cmd-title">
                <span class="badge ${STATE_BADGES[vis.state] || "badge-muted"}">${escapeHtml(STATE_LABELS[vis.state] || vis.state)}</span>
                <strong>${escapeHtml(vis.harnessName)}</strong>
              </div>
              <button type="button" class="btn btn-small" data-action="copy" data-key="${escapeHtml(model.key)}" data-harness="${escapeHtml(vis.harnessId)}" aria-label="Copy ${escapeHtml(vis.harnessName)} command">Copy</button>
            </div>
            <pre class="hm-cmd">${escapeHtml(vis.commands[os])}</pre>
          </div>`).join("")
      : `<p class="muted small">No commands for this system. Read the reason for each harness above.</p>`;

    return `
      <div class="hm-commands">
        <div class="hm-commands-head">
          <div class="hm-os-tabs" role="tablist" aria-label="Command system">${tabs}</div>
          <span class="muted small">Copy into a terminal on your host.</span>
        </div>
        ${blocksHtml}
      </div>`;
  }

  function renderModelCard(model) {
    const os = currentOs();
    const isOpen = expanded.has(model.key);
    const badges = [
      model.quant ? `<span class="badge badge-info">${escapeHtml(model.quant)}</span>` : "",
      model.isMmproj ? `<span class="badge badge-manual">vision projector</span>` : "",
      `<span class="badge badge-muted">${escapeHtml(PROVIDER_LABELS[model.provider] || model.provider)}</span>`,
    ].filter(Boolean).join("");

    const metaParts = [formatBytes(model.sizeBytes), model.file];
    if (model.sourceRepo) metaParts.push(`from ${model.sourceRepo}`);
    if (model.verified === true) metaParts.push("SHA-256 verified");

    const samePath = !data.inDocker && model.hostPath && model.hostPath === model.path;
    const hostLine = model.hostPath
      ? `<code class="hm-path-code" title="${escapeHtml(model.hostPath)}">${escapeHtml(model.hostPath)}</code>`
      : `<span class="badge badge-warn">Not on host</span>`;
    const pathsHtml = samePath
      ? `<div class="hm-path-row"><span class="hm-path-label">Path</span><code class="hm-path-code" title="${escapeHtml(model.hostPath)}">${escapeHtml(model.hostPath)}</code></div>`
      : `<div class="hm-path-row"><span class="hm-path-label">In app</span><code class="hm-path-code" title="${escapeHtml(model.path)}">${escapeHtml(model.path)}</code></div>
         <div class="hm-path-row"><span class="hm-path-label">On host</span>${hostLine}</div>`;

    const visRows = model.visibility.map((vis) => `
      <div class="hm-vis-row" role="listitem">
        <div class="hm-vis-head">
          <span class="hm-vis-name">${escapeHtml(vis.harnessName)}</span>
          <span class="badge ${STATE_BADGES[vis.state] || "badge-muted"}">${escapeHtml(STATE_LABELS[vis.state] || vis.state)}</span>
        </div>
        <p class="hm-vis-reason muted">${escapeHtml(vis.reason)}</p>
      </div>`).join("");

    return `
      <article class="card hm-card">
        <header class="hm-head">
          <div class="hm-title">
            <div class="hm-title-row">
              <h4>${escapeHtml(model.name)}</h4>
              ${badges}
            </div>
            <p class="hm-meta muted small">${escapeHtml(metaParts.join(" · "))}</p>
          </div>
          <button type="button" class="btn btn-small hm-toggle" data-action="toggle" data-key="${escapeHtml(model.key)}" aria-expanded="${isOpen ? "true" : "false"}">${isOpen ? "Hide commands" : "Show commands"}</button>
        </header>
        <div class="hm-paths">${pathsHtml}</div>
        <div class="hm-vis-list" role="list" aria-label="Harness visibility">
          ${visRows}
        </div>
        ${isOpen ? renderCommands(model, os) : ""}
      </article>`;
  }

  function render() {
    const os = currentOs();
    let body;

    if (error && !data) {
      body = `
        <div class="notice notice-error" role="alert">
          <strong>Could not check harnesses.</strong> ${escapeHtml(error)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-action="retry">Try again</button></div>
        </div>`;
    } else if (!data) {
      body = `<p class="loading">Checking downloaded models…</p>`;
    } else {
      const modelCount = data.models.length;
      const modelsHtml = modelCount
        ? data.models.map(renderModelCard).join("")
        : `<div class="empty-state lib-empty-state harness-empty">
             <span class="hm-icon-tile" aria-hidden="true">${ICONS.box}</span>
             <h2>No models found yet</h2>
             <p>Download a GGUF model from Models, then come back here to see which harnesses can use it.</p>
             <div class="empty-actions lib-empty-actions"><a class="btn btn-primary btn-small" href="#models">Browse Models</a></div>
           </div>`;
      const dockerNote = data.inDocker
        ? `<div class="notice notice-info"><strong>Docker:</strong> apps on your host can only use files that sit on a host mount (shown as “On host”). Files outside a mount are temporary.</div>`
        : "";
      const refreshError = error
        ? `<div class="notice notice-error" role="alert"><strong>Refresh failed.</strong> ${escapeHtml(error)}</div>`
        : "";
      body = `
        ${dockerNote}
        ${refreshError}
        <div class="harness-block">
          <header class="harness-subhead">
            <span class="section-label">Harness reference</span>
            <span class="section-count">${data.harnesses.length}</span>
            <span class="section-rule"></span>
            <span class="muted small harness-os-note">Folder hints for ${escapeHtml(osLabel(os))}</span>
          </header>
          <div class="harness-overview">${renderHarnessCards(os)}</div>
        </div>
        <div class="harness-block">
          <header class="harness-subhead">
            <span class="section-label">Downloaded models</span>
            <span class="section-count">${modelCount}</span>
            <span class="section-rule"></span>
          </header>
          <div class="harness-models">${modelsHtml}</div>
        </div>`;
    }

    const ollamaInfo = data && data.ollama
      ? `<p class="harness-live"><span class="hm-dot ${data.ollama.reachable ? "is-ok" : "is-off"}" aria-hidden="true"></span>Ollama live check: ${data.ollama.reachable ? `reachable at ${escapeHtml(data.ollama.url)}` : `not reachable at ${escapeHtml(data.ollama.url)}`}.</p>`
      : "";

    root.innerHTML = `
      <section class="harness-section" aria-label="Harnesses and model visibility">
        <div class="panel-head harness-head">
          <div>
            <p class="eyebrow">Compatibility</p>
            <h2>Harnesses &amp; model visibility</h2>
            <p>See which apps and runtimes can use each downloaded GGUF. Hydra checks files and folder locations; it does not change harness settings.</p>
            ${ollamaInfo}
          </div>
          <button type="button" class="btn" data-action="refresh" ${busy ? "disabled" : ""}>${busy ? "Refreshing…" : "Refresh"}</button>
        </div>
        ${body}
      </section>`;
  }

  async function refresh(silent = false) {
    if (silent && inFlight) return;
    inFlight = true;
    const seq = ++requestSeq;
    if (!silent) {
      busy = true;
      error = "";
      render();
    }
    try {
      const result = await api("/api/harness");
      if (seq !== requestSeq) return;
      const json = JSON.stringify(result);
      data = result;
      error = "";
      if (!stateOs) stateOs = result.defaultOS || detectClientOS() || "windows";
      if (silent && json === lastJson) {
        lastFetch = Date.now();
        return;
      }
      lastJson = json;
    } catch (err) {
      if (seq !== requestSeq) return;
      error = err && err.message ? err.message : String(err);
    } finally {
      if (seq === requestSeq) {
        inFlight = false;
        busy = false;
        lastFetch = Date.now();
        render();
      }
    }
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fall through to the selection-based fallback
    }
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.top = "0";
      area.style.left = "0";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.focus();
      area.select();
      const ok = typeof document.execCommand === "function" ? document.execCommand("copy") : false;
      area.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  root.addEventListener("click", async (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-action]") : null;
    if (!target) return;
    const action = target.dataset.action;

    if (action === "refresh" || action === "retry") {
      refresh(false);
    } else if (action === "toggle") {
      const key = target.dataset.key || "";
      if (expanded.has(key)) expanded.delete(key);
      else expanded.add(key);
      render();
    } else if (action === "os") {
      stateOs = target.dataset.os || "windows";
      render();
    } else if (action === "copy") {
      const key = target.dataset.key || "";
      const harnessId = target.dataset.harness || "";
      const model = data && data.models.find((item) => item.key === key);
      const vis = model && model.visibility.find((item) => item.harnessId === harnessId);
      const os = currentOs();
      const text = vis && vis.commands ? vis.commands[os] : "";
      if (!text) {
        toast("No command to copy for this system.", "error");
        return;
      }
      const ok = await copyText(text);
      if (ok) toast("Command copied to the clipboard.", "success");
      else toast("Could not copy automatically. Select the command text and copy it by hand.", "error");
    }
  });

  // Light refresh while the Folders panel is open, plus when it is opened.
  const foldersTab = document.querySelector('.tab[data-panel="folders"]');
  if (foldersTab) {
    foldersTab.addEventListener("click", () => setTimeout(() => refresh(true), 40));
  }
  window.addEventListener("focus", () => {
    const panel = hydra.getPanelElement("folders");
    if (panel && !panel.hidden && data) refresh(true);
  });
  window.setInterval(() => {
    if (document.visibilityState !== "visible") return;
    const panel = hydra.getPanelElement("folders");
    if (!panel || panel.hidden) return;
    if (Date.now() - lastFetch < 3500) return;
    refresh(true);
  }, 4000);

  render();
  await refresh(false);
}
