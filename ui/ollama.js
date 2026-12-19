// Ollama section at the top of the Downloads panel: status, pull form, active pulls, installed models.

export async function mount(root, hydra) {
  const { api, toast, escapeHtml, formatBytes, formatMBps } = hydra;

  root.innerHTML = `
    <div class="panel-head ol-head">
      <div>
        <h2>Ollama</h2>
        <p>Pull models through the Ollama API. With the bundled Compose profile, Ollama sends its downloads through Hydra's tunnel, so the total bandwidth limit applies.</p>
      </div>
      <span class="badge badge-muted" id="ol-conn-badge">Checking…</span>
    </div>
    <div id="ol-conn" class="ol-conn"></div>
    <div class="ol-grid">
      <section class="card ol-card">
        <header class="card-head">
          <div>
            <h3>Pull a model</h3>
            <p class="muted small">Enter an Ollama model name, for example <code>qwen3:8b</code> or <code>llama3.2:3b</code>.</p>
          </div>
        </header>
        <form id="ol-pull-form" class="ol-pull-form" novalidate>
          <input type="text" id="ol-model-input" name="model" placeholder="qwen3:8b" maxlength="120" spellcheck="false" autocomplete="off" aria-label="Ollama model name">
          <button type="submit" class="btn btn-primary" id="ol-pull-btn">Pull model</button>
        </form>
        <p class="form-error" id="ol-pull-error" role="alert"></p>
        <div id="ol-pulls" class="ol-pulls"></div>
      </section>
      <section class="card ol-card">
        <header class="card-head">
          <div>
            <h3>Installed models</h3>
            <p class="muted small">Models stored by the Ollama server. The bundled service keeps them in <code>/data/ollama</code> (set by <code>OLLAMA_MODELS</code>).</p>
          </div>
          <button type="button" class="btn btn-ghost btn-small" id="ol-refresh">Refresh</button>
        </header>
        <div id="ol-models" class="ol-models"><p class="loading">Loading Ollama models…</p></div>
      </section>
    </div>
  `;

  const els = {
    badge: root.querySelector("#ol-conn-badge"),
    conn: root.querySelector("#ol-conn"),
    form: root.querySelector("#ol-pull-form"),
    input: root.querySelector("#ol-model-input"),
    pullBtn: root.querySelector("#ol-pull-btn"),
    pullError: root.querySelector("#ol-pull-error"),
    pulls: root.querySelector("#ol-pulls"),
    models: root.querySelector("#ol-models"),
    refresh: root.querySelector("#ol-refresh"),
  };

  let status = null;
  let statusError = "";
  let models = null;
  let modelsError = "";
  let modelsLoading = true;
  let pulls = [];
  let pullsError = "";
  let activeIds = new Set();
  let pollTimer = null;
  let busy = false;
  const deleting = new Set();

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  function renderStatus() {
    if (statusError) {
      els.badge.className = "badge badge-warn";
      els.badge.textContent = "Status unknown";
      els.conn.innerHTML = `<div class="notice notice-error" role="alert"><strong>Could not check Ollama.</strong> ${escapeHtml(statusError)}</div>`;
      return;
    }
    if (!status) {
      els.badge.className = "badge badge-muted";
      els.badge.textContent = "Checking…";
      els.conn.innerHTML = "";
      return;
    }
    if (status.reachable) {
      els.badge.className = "badge badge-ok";
      els.badge.textContent = "Connected";
      const version = status.version ? ` · Ollama ${escapeHtml(status.version)}` : "";
      els.conn.innerHTML = `
        <div class="notice ol-conn-ok">
          <strong>Connected</strong> to <code class="path-value">${escapeHtml(status.url)}</code>${version}.
          ${status.inDocker ? "Using the bundled Ollama service? Pulls obey the total bandwidth limit through Hydra's tunnel." : ""}
        </div>`;
      return;
    }
    els.badge.className = "badge badge-warn";
    els.badge.textContent = "Not reachable";
    els.conn.innerHTML = `
      <div class="notice notice-warn" role="status">
        <strong>Ollama is not reachable at <code class="path-value">${escapeHtml(status.url)}</code>.</strong>
        ${status.hint ? `<span class="ol-conn-hint">${escapeHtml(status.hint)}</span>` : ""}
      </div>`;
  }

  function pullCard(pull) {
    const running = pull.status === "running";
    const label = running ? "Pulling" : pull.status === "done" ? "Done" : pull.status === "error" ? "Failed" : "Stopped";
    const badgeClass = running ? "badge-info" : pull.status === "done" ? "badge-ok" : pull.status === "error" ? "badge-danger" : "badge-muted";
    const percent = typeof pull.percent === "number" ? Math.min(100, Math.max(0, pull.percent)) : null;
    const bar = percent !== null
      ? `<div class="ol-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}" aria-label="Pull progress"><span style="width:${percent}%"></span></div>`
      : "";
    const sizeLine = pull.bytesTotal > 0
      ? `${formatBytes(pull.bytesDone)} / ${formatBytes(pull.bytesTotal)}${percent !== null ? ` · ${Math.round(percent)}%` : ""}`
      : pull.bytesDone > 0 ? formatBytes(pull.bytesDone) : "";
    const speed = running && pull.speedBps > 0 ? ` · ${formatMBps(pull.speedBps / 1e6)}` : "";
    const actions = running
      ? `<button type="button" class="btn btn-ghost btn-small" data-ol-action="abort" data-id="${escapeHtml(pull.id)}">Abort</button>`
      : (pull.status === "error" || pull.status === "aborted")
        ? `<button type="button" class="btn btn-ghost btn-small" data-ol-action="repull" data-model="${escapeHtml(pull.model)}">Pull again</button>`
        : "";
    const statusText = pull.statusText && !(pull.status === "done" && pull.statusText === "success")
      ? `<div class="ol-pull-status">${escapeHtml(pull.statusText)}</div>`
      : "";

    return `
      <article class="ol-pull" data-pull-id="${escapeHtml(pull.id)}">
        <div class="ol-pull-head">
          <span class="ol-pull-model">${escapeHtml(pull.model)}</span>
          <span class="badge ${badgeClass}">${escapeHtml(label)}</span>
        </div>
        ${bar}
        <div class="ol-pull-meta">
          ${sizeLine ? `<span>${escapeHtml(sizeLine)}${escapeHtml(speed)}</span>` : ""}
          ${actions}
        </div>
        ${statusText}
        ${pull.error ? `<div class="notice notice-error ol-error" role="alert">${escapeHtml(pull.error)}</div>` : ""}
      </article>`;
  }

  function renderPulls() {
    if (pullsError) {
      els.pulls.innerHTML = `<div class="notice notice-error" role="alert"><strong>Could not load pulls.</strong> ${escapeHtml(pullsError)}</div>`;
      return;
    }
    if (pulls.length === 0) {
      els.pulls.innerHTML = `<p class="muted small ol-empty">No pulls yet. Start one above, for example <code>qwen3:8b</code>.</p>`;
      return;
    }
    els.pulls.innerHTML = pulls.slice().reverse().map(pullCard).join("");
  }

  function formatDate(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  }

  function renderModels() {
    if (modelsError) {
      els.models.innerHTML = `
        <div class="notice notice-error" role="alert">
          <strong>Could not load Ollama models.</strong> ${escapeHtml(modelsError)}
          <div class="notice-actions"><button type="button" class="btn btn-small" data-ol-action="refresh">Try again</button></div>
        </div>`;
      return;
    }
    if (modelsLoading && !models) {
      els.models.innerHTML = `<p class="loading">Loading Ollama models…</p>`;
      return;
    }
    if (!models || models.length === 0) {
      els.models.innerHTML = `<p class="muted small ol-empty">No models installed in Ollama yet. Pull one above.</p>`;
      return;
    }
    els.models.innerHTML = models.map((model) => {
      const isDeleting = deleting.has(model.name);
      const details = model.details || {};
      const badges = [
        details.parameterSize ? `<span class="badge badge-muted">${escapeHtml(details.parameterSize)}</span>` : "",
        details.quantizationLevel ? `<span class="badge badge-info">${escapeHtml(details.quantizationLevel)}</span>` : "",
        details.family ? `<span class="badge badge-muted">${escapeHtml(details.family)}</span>` : "",
      ].join("");
      const modified = formatDate(model.modifiedAt);
      return `
        <article class="ol-model">
          <div class="ol-model-main">
            <span class="ol-model-name">${escapeHtml(model.name)}</span>
            <span class="ol-model-meta">
              <span>${escapeHtml(formatBytes(model.sizeBytes))}</span>
              ${badges}
              ${modified ? `<span title="Last modified">· ${escapeHtml(modified)}</span>` : ""}
            </span>
          </div>
          <div class="ol-model-actions">
            <button type="button" class="btn btn-ghost btn-small" data-ol-action="delete" data-name="${escapeHtml(model.name)}" ${isDeleting ? "disabled" : ""}>${isDeleting ? "Deleting…" : "Delete"}</button>
          </div>
        </article>`;
    }).join("");
  }

  // -------------------------------------------------------------------------
  // Data loading
  // -------------------------------------------------------------------------

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function syncPolling(activeCount) {
    if (activeCount > 0 && !pollTimer) {
      pollTimer = setInterval(() => {
        void loadPulls();
      }, 600);
    } else if (activeCount === 0) {
      stopPolling();
    }
  }

  async function loadStatus() {
    try {
      status = await api("/api/ollama/status");
      statusError = "";
    } catch (error) {
      status = null;
      statusError = error.message || String(error);
    }
    renderStatus();
  }

  async function loadModels() {
    modelsLoading = true;
    if (!models) renderModels();
    try {
      const result = await api("/api/ollama/models");
      models = Array.isArray(result.models) ? result.models : [];
      modelsError = "";
    } catch (error) {
      models = null;
      modelsError = error.message || String(error);
    }
    modelsLoading = false;
    renderModels();
  }

  function handleFinishedPulls(nextActive, previousActive) {
    let finished = false;
    for (const id of previousActive) {
      if (nextActive.has(id)) continue;
      const pull = pulls.find((item) => item.id === id);
      if (!pull) continue;
      finished = true;
      if (pull.status === "done") toast(`Model "${pull.model}" is ready.`, "success");
      else if (pull.status === "error") toast(`Pull failed for "${pull.model}".`, "error");
    }
    if (finished) void loadModels();
  }

  async function loadPulls() {
    try {
      const snapshot = await api("/api/ollama/pulls");
      pulls = Array.isArray(snapshot.pulls) ? snapshot.pulls : [];
      pullsError = "";
      const running = pulls.filter((pull) => pull.status === "running");
      const nextActive = new Set(running.map((pull) => pull.id));
      renderPulls();
      handleFinishedPulls(nextActive, activeIds);
      activeIds = nextActive;
      syncPolling(running.length);
    } catch (error) {
      pullsError = error.message || String(error);
      renderPulls();
    }
  }

  async function refreshAll() {
    await Promise.all([loadStatus(), loadPulls(), loadModels()]);
  }

  async function startPull(model) {
    els.pullError.textContent = "";
    if (busy) return;
    busy = true;
    els.pullBtn.disabled = true;
    els.pullBtn.textContent = "Starting…";
    try {
      const result = await api("/api/ollama/pulls", { method: "POST", body: { model } });
      if (result && result.reused) toast(`"${model}" is already being pulled.`, "info");
      else toast(`Pull started for "${model}".`, "success");
      await loadPulls();
    } catch (error) {
      els.pullError.textContent = error.message || String(error);
    } finally {
      busy = false;
      els.pullBtn.disabled = false;
      els.pullBtn.textContent = "Pull model";
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const model = els.input.value.trim();
    if (!model) {
      els.pullError.textContent = "Enter a model name, for example qwen3:8b.";
      els.input.focus();
      return;
    }
    void startPull(model).then(() => {
      if (!els.pullError.textContent && els.input.value.trim() === model) els.input.value = "";
    });
  });

  root.addEventListener("click", async (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-ol-action]") : null;
    if (!button) return;
    const action = button.dataset.olAction || "";

    if (action === "refresh") {
      await refreshAll();
      return;
    }

    if (action === "repull") {
      const model = button.dataset.model || "";
      if (model) await startPull(model);
      return;
    }

    if (action === "abort") {
      const id = button.dataset.id || "";
      button.disabled = true;
      try {
        await api(`/api/ollama/pulls/${encodeURIComponent(id)}/abort`, { method: "POST" });
        toast("Stopped waiting for the pull. Ollama may keep downloading in the background.", "info");
        await loadPulls();
      } catch (error) {
        toast(error.message || String(error), "error");
        button.disabled = false;
      }
      return;
    }

    if (action === "delete") {
      const name = button.dataset.name || "";
      if (!name || deleting.has(name)) return;
      if (!window.confirm(`Delete Ollama model "${name}"? Its files are removed from the Ollama server.`)) return;
      deleting.add(name);
      renderModels();
      try {
        await api("/api/ollama/models", { method: "DELETE", body: { name } });
        toast(`Deleted "${name}".`, "success");
        await loadModels();
      } catch (error) {
        toast(error.message || String(error), "error");
      } finally {
        deleting.delete(name);
        renderModels();
      }
    }
  });

  window.addEventListener("hashchange", () => {
    if (location.hash === "#downloads") void refreshAll();
  });

  // -------------------------------------------------------------------------
  // Start
  // -------------------------------------------------------------------------

  renderStatus();
  renderModels();
  renderPulls();
  await Promise.all([loadStatus(), loadPulls(), loadModels()]);
}
