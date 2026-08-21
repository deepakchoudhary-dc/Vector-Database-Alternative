const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const elements = {
  runtimeBadge: $("#runtimeBadge"),
  corpusSummary: $("#corpusSummary"),
  runtimeWarnings: $("#runtimeWarnings"),
  fileCount: $("#fileCount"),
  corpusFiles: $("#corpusFiles"),
  dropzone: $("#dropzone"),
  filePicker: $("#filePicker"),
  folderPicker: $("#folderPicker"),
  pickFilesBtn: $("#pickFilesBtn"),
  pickFolderBtn: $("#pickFolderBtn"),
  queuePanel: $("#queuePanel"),
  queueMeta: $("#queueMeta"),
  queueList: $("#queueList"),
  indexModeInput: $("#indexModeInput"),
  clearQueueBtn: $("#clearQueueBtn"),
  uploadBtn: $("#uploadBtn"),
  loadDemoBtn: $("#loadDemoBtn"),
  clearCorpusBtn: $("#clearCorpusBtn"),
  statusStrip: $("#statusStrip"),
  llmBadge: $("#llmBadge"),
  securityBtn: $("#securityBtn"),
  themeToggle: $("#themeToggle"),
  sidebarToggle: $("#sidebarToggle"),
  sidebar: $("#sidebar"),
  queryView: $("#queryView"),
  validationView: $("#validationView"),
  architectureView: $("#architectureView"),
  queryEmptyState: $("#queryEmptyState"),
  queryOutput: $("#queryOutput"),
  queryForm: $("#queryForm"),
  queryInput: $("#queryInput"),
  reasonerInput: $("#reasonerInput"),
  topKInput: $("#topKInput"),
  branchWidthInput: $("#branchWidthInput"),
  documentLimitInput: $("#documentLimitInput"),
  answerBtn: $("#answerBtn"),
  retrieveBtn: $("#retrieveBtn"),
  queryMetrics: $("#queryMetrics"),
  answerTitle: $("#answerTitle"),
  answerConfidence: $("#answerConfidence"),
  answerSurface: $("#answerSurface"),
  answerWarnings: $("#answerWarnings"),
  resultsMeta: $("#resultsMeta"),
  resultsSurface: $("#resultsSurface"),
  traceMeta: $("#traceMeta"),
  traceSurface: $("#traceSurface"),
  citationSurface: $("#citationSurface"),
  evaluateBtn: $("#evaluateBtn"),
  compareBtn: $("#compareBtn"),
  validationSurface: $("#validationSurface"),
  treeBtn: $("#treeBtn"),
  treeSurface: $("#treeSurface"),
  toast: $("#toast"),
  securityDialog: $("#securityDialog"),
  saveApiKeyBtn: $("#saveApiKeyBtn"),
  llmProviderInput: $("#llmProviderInput"),
  llmBaseUrlInput: $("#llmBaseUrlInput"),
  llmModelInput: $("#llmModelInput"),
  llmApiKeyInput: $("#llmApiKeyInput"),
  llmTimeoutInput: $("#llmTimeoutInput"),
  serverTokenInput: $("#serverTokenInput")
};

const state = {
  status: null,
  queuedFiles: [],
  llmProvider: localStorage.getItem("mythos-llm-provider") ?? "none",
  llmBaseUrl: localStorage.getItem("mythos-llm-base-url") ?? "",
  llmModel: localStorage.getItem("mythos-llm-model") ?? "",
  // Keep optional key in sessionStorage so browser refresh doesn't wipe key during active session
  llmApiKey: sessionStorage.getItem("mythos-llm-api-key") ?? "",
  llmTimeout: localStorage.getItem("mythos-llm-timeout") ?? "",
  serverToken: sessionStorage.getItem("mythos-server-token") ?? "",
  toastTimer: null,
  darkMode: localStorage.getItem("mythos-dark") ?? "auto"
};

// Clear credentials left behind by versions that persisted them in localStorage.
localStorage.removeItem("mythos-llm-api-key");
/* ── Theme ──────────────────────────────────────────────────────── */

function applyTheme() {
  const mode = state.darkMode;
  if (mode === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
    elements.themeToggle.textContent = "☾";
  } else if (mode === "light") {
    document.documentElement.setAttribute("data-theme", "light");
    elements.themeToggle.textContent = "☀";
  } else {
    document.documentElement.removeAttribute("data-theme");
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    elements.themeToggle.textContent = prefersDark ? "☾" : "☀";
  }
}

function toggleTheme() {
  const cycle = { auto: "dark", dark: "light", light: "auto" };
  state.darkMode = cycle[state.darkMode] ?? "auto";
  localStorage.setItem("mythos-dark", state.darkMode);
  applyTheme();
}

/* ── Utilities ──────────────────────────────────────────────────── */

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBytes(size) {
  if (!Number.isFinite(Number(size)) || Number(size) <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(Math.floor(Math.log(Number(size)) / Math.log(1024)), units.length - 1);
  const value = Number(size) / 1024 ** exponent;
  return `${value.toFixed(value >= 10 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function formatScore(value) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(3) : "n/a";
}

function formatPercent(value) {
  return Number.isFinite(Number(value)) ? `${Math.round(Number(value) * 100)}%` : "n/a";
}

function renderAnswerText(text) {
  return escapeHtml(text).replace(/\[(\d+)\]/g, (_, number) => {
    return `<button class="citation-link" type="button" data-citation="${number}" aria-label="Open citation ${number}">[${number}]</button>`;
  });
}

/* ── Toast ──────────────────────────────────────────────────────── */

function showToast(message, type = "info") {
  clearTimeout(state.toastTimer);
  const icon = type === "error" ? "⚠" : "✓";
  elements.toast.innerHTML = `<span class="toast__icon">${icon}</span> ${escapeHtml(message)}`;
  elements.toast.classList.toggle("is-error", type === "error");
  elements.toast.hidden = false;
  state.toastTimer = setTimeout(() => {
    elements.toast.hidden = true;
  }, 5000);
}

/* ── API Request ────────────────────────────────────────────────── */

async function request(url, options = {}) {
  const headers = {
    ...(options.body ? { "content-type": "application/json" } : {}),
    ...(state.serverToken ? { authorization: `Bearer ${state.serverToken}` } : {}),
    ...(options.headers ?? {})
  };
  const response = await fetch(url, {
    ...options,
    headers
  });
  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json") ? await response.json() : { error: await response.text() };

  if (!response.ok) {
    if (response.status === 401) {
      elements.securityDialog.showModal();
    }
    throw new Error(payload.error ?? `Request failed with ${response.status}.`);
  }

  return payload;
}

/* ── Button State ───────────────────────────────────────────────── */

function setBusy(button, busyLabel) {
  button.dataset.label = button.textContent;
  button.innerHTML = `<span class="spinner"></span>${escapeHtml(busyLabel)}`;
  button.disabled = true;
}

function clearBusy(button) {
  button.textContent = button.dataset.label ?? button.textContent;
  button.disabled = false;
}

/* ── Loading Skeleton ───────────────────────────────────────────── */

function showSkeleton(target, count = 3) {
  target.innerHTML = Array.from({ length: count }, () => `
    <div class="skeleton-card skeleton">
      <div class="skeleton-line skeleton-line--full skeleton"></div>
      <div class="skeleton-line skeleton-line--medium skeleton"></div>
      <div class="skeleton-line skeleton-line--short skeleton"></div>
    </div>
  `).join("");
}

/* ── Corpus ─────────────────────────────────────────────────────── */

function hasActiveCorpus() {
  return Boolean(state.status?.runtime?.source);
}

function requireCorpus() {
  if (hasActiveCorpus()) {
    return true;
  }

  showToast("Upload documents or load the conference corpus first.", "error");
  return false;
}

/* ── Render Functions ───────────────────────────────────────────── */

function renderWarnings(target, warnings) {
  const normalized = (warnings ?? []).filter(Boolean);
  target.hidden = normalized.length === 0;
  target.innerHTML = normalized
    .map((warning) => `<div class="warning-item">${escapeHtml(typeof warning === "string" ? warning : warning.warning)}</div>`)
    .join("");
}

function renderStatus(status) {
  state.status = status;
  const runtime = status.runtime;
  const stats = runtime.indexStats;
  const active = Boolean(runtime.source);
  const llmAvailable = Boolean(status.features?.llmAvailable);
  const llmConfigured = Boolean(status.features?.llmConfigured);
  const enrichment = runtime.enrichment;

  elements.runtimeBadge.textContent = active ? "Live" : "No index";
  elements.runtimeBadge.className = `status-pill ${active ? "" : "status-pill--muted"}`;
  elements.corpusSummary.textContent = active
    ? `${runtime.corpusLabel} | ${stats?.documentCount ?? 0} documents | ${stats?.nodeCount ?? 0} tree nodes${stats?.pageCount ? ` | ${stats.pageCount} pages` : ""}`
    : "Upload documents or load the conference corpus.";

  const warnings = [
    ...(runtime.warnings ?? []),
    ...(enrichment?.warnings ?? []).map((warning) => ({ warning }))
  ];
  renderWarnings(elements.runtimeWarnings, warnings);

  const activeSource = runtime.source; // "demo", "uploads", etc.
  elements.fileCount.textContent = String(status.corpus.fileCount ?? 0);
  if ((status.corpus.files ?? []).length === 0) {
    elements.corpusFiles.innerHTML = '<div class="empty-copy">No uploaded files. Load the conference corpus or upload custom files above.</div>';
  } else {
    const isUploadsActive = activeSource === "uploads";
    elements.corpusFiles.innerHTML = status.corpus.files
      .map(
        (file) => `
          <div class="file-item ${isUploadsActive ? "file-item--active" : "file-item--inactive"}" style="${isUploadsActive ? "" : "opacity: 0.6; cursor: not-allowed;"}">
            <div class="file-item__name" title="${escapeHtml(file.relativePath)}" style="${isUploadsActive ? "" : "text-decoration: line-through;"}">${escapeHtml(file.relativePath)}</div>
            <div class="file-item__meta">
              ${escapeHtml(file.extension)} | ${escapeHtml(formatBytes(file.size))}
              ${isUploadsActive ? ' | <span style="color:var(--green);font-weight:600;">Active</span>' : ' | <span style="color:var(--muted);">Inactive</span>'}
            </div>
          </div>
        `
      )
      .join("");

    if (!isUploadsActive && active) {
      elements.corpusFiles.insertAdjacentHTML("afterbegin", `
        <div class="warning-item" style="margin-bottom: 12px; font-size: 0.8rem; padding: 10px; border-radius: 8px; background: var(--amber-soft); color: var(--amber); line-height: 1.4;">
          ⚠️ Custom uploaded files are <strong>inactive</strong> because the <strong>${escapeHtml(runtime.corpusLabel ?? "Demo corpus")}</strong> is currently loaded. Drop files again or choose files to query them!
        </div>
      `);
    }
  }

  const userLlmProvider = state.llmProvider;
  const userLlmBaseUrl = state.llmBaseUrl;
  const userLlmModel = state.llmModel;
  const hasUserLlm = userLlmProvider !== "none" && Boolean(userLlmBaseUrl && userLlmModel);

  if (hasUserLlm) {
    elements.llmBadge.textContent = `UI Override: ${userLlmModel}`;
    elements.llmBadge.className = "status-pill";
    elements.reasonerInput.querySelector('option[value="llm"]').disabled = false;
  } else {
    if (llmAvailable) {
      elements.llmBadge.textContent = `${status.features.llmProvider} | ${status.features.llmModel}`;
      elements.llmBadge.className = "status-pill";
    } else if (llmConfigured) {
      elements.llmBadge.textContent = `LLM ${status.features.llmStatus}`;
      elements.llmBadge.className = "status-pill status-pill--warning";
    } else {
      elements.llmBadge.textContent = "Deterministic mode";
      elements.llmBadge.className = "status-pill status-pill--muted";
    }

    const llmOption = elements.reasonerInput.querySelector('option[value="llm"]');
    llmOption.disabled = !llmAvailable;
    if (!llmAvailable && elements.reasonerInput.value === "llm") {
      elements.reasonerInput.value = "auto";
    }
  }

  elements.statusStrip.innerHTML = [
    ["Index", active ? new Date(runtime.updatedAt).toLocaleString() : "Not built"],
    ["Construction", enrichment?.mode ?? "n/a"],
    ["LLM endpoint", hasUserLlm ? "Grounded (UI Override)" : (llmAvailable ? "Available" : status.features?.llmStatus ?? "Not configured")],
    ["Formats", `${status.supportedExtensions.length} supported`]
  ]
    .map(
      ([label, value]) => `
        <div class="system-status__row">
          <span>${escapeHtml(label)}</span>
          <span>${escapeHtml(value)}</span>
        </div>
      `
    )
    .join("");
}

async function refreshStatus() {
  const status = await request("/api/status");
  renderStatus(status);
}

/* ── Queue ──────────────────────────────────────────────────────── */

function queueLimits() {
  return {
    maxFiles: state.status?.limits?.upload?.maxFiles ?? 64,
    maxFileSizeBytes: state.status?.limits?.upload?.maxFileSizeBytes ?? 10 * 1024 * 1024,
    maxTotalSizeBytes: state.status?.limits?.upload?.maxTotalSizeBytes ?? 30 * 1024 * 1024
  };
}

function queueError() {
  const limits = queueLimits();
  if (state.queuedFiles.length === 0) {
    return "Choose at least one supported file.";
  }
  if (state.queuedFiles.length > limits.maxFiles) {
    return `Maximum ${limits.maxFiles} files per upload.`;
  }

  let total = 0;
  for (const entry of state.queuedFiles) {
    if (entry.size > limits.maxFileSizeBytes) {
      return `${entry.name} exceeds ${formatBytes(limits.maxFileSizeBytes)}.`;
    }
    total += entry.size;
  }

  return total > limits.maxTotalSizeBytes ? `Upload exceeds ${formatBytes(limits.maxTotalSizeBytes)} in total.` : null;
}

function renderQueue() {
  elements.queuePanel.hidden = state.queuedFiles.length === 0;
  if (state.queuedFiles.length === 0) {
    return;
  }

  const total = state.queuedFiles.reduce((sum, entry) => sum + entry.size, 0);
  elements.queueMeta.textContent = `${state.queuedFiles.length} files | ${formatBytes(total)}`;
  elements.queueList.innerHTML = state.queuedFiles
    .map(
      (entry) => `
        <div class="file-item">
          <div class="file-item__name">${escapeHtml(entry.relativePath)}</div>
          <div class="file-item__meta">${escapeHtml(formatBytes(entry.size))}</div>
        </div>
      `
    )
    .join("");
}

function queueFiles(fileList) {
  const supported = new Set(state.status?.supportedExtensions ?? []);
  const existing = new Set(state.queuedFiles.map((entry) => `${entry.relativePath}:${entry.size}:${entry.lastModified}`));
  let skipped = 0;

  for (const file of [...fileList]) {
    const extension = `.${file.name.split(".").pop()?.toLowerCase() ?? ""}`;
    if (supported.size > 0 && !supported.has(extension)) {
      skipped += 1;
      continue;
    }

    const entry = {
      file,
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
      relativePath: file.webkitRelativePath || file.name
    };
    const key = `${entry.relativePath}:${entry.size}:${entry.lastModified}`;
    if (!existing.has(key)) {
      state.queuedFiles.push(entry);
      existing.add(key);
    }
  }

  renderQueue();
  if (skipped > 0) {
    showToast(`${skipped} unsupported file(s) were skipped.`, "error");
  }

  const error = queueError();
  if (error) {
    showToast(error, "error");
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result ?? "");
      const separator = value.indexOf(",");
      separator === -1 ? reject(new Error(`Could not encode ${file.name}.`)) : resolve(value.slice(separator + 1));
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

/* ── Upload ─────────────────────────────────────────────────────── */

async function handleUpload() {
  const error = queueError();
  if (error) {
    showToast(error, "error");
    return;
  }

  setBusy(elements.uploadBtn, "Building reasoning tree...");
  try {
    const files = [];
    for (const entry of state.queuedFiles) {
      files.push({
        name: entry.name,
        relativePath: entry.relativePath,
        dataBase64: await fileToBase64(entry.file)
      });
    }

    const response = await request("/api/upload-documents", {
      method: "POST",
      body: JSON.stringify({
        files,
        indexMode: elements.indexModeInput.value
      })
    });
    state.queuedFiles = [];
    renderQueue();
    await refreshStatus();
    showToast(
      response.warnings?.skippedCount
        ? `Index built with ${response.warnings.skippedCount} skipped file(s).`
        : "Reasoning tree built successfully."
    );
  } catch (uploadError) {
    showToast(uploadError.message, "error");
  } finally {
    clearBusy(elements.uploadBtn);
  }
}

async function handleLoadDemo() {
  setBusy(elements.loadDemoBtn, "Loading...");
  try {
    await request("/api/load-demo", {
      method: "POST",
      body: "{}"
    });
    await refreshStatus();
    showToast("Conference corpus is ready.");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    clearBusy(elements.loadDemoBtn);
  }
}

async function handleClearCorpus() {
  setBusy(elements.clearCorpusBtn, "Clearing...");
  try {
    await request("/api/clear-corpus", {
      method: "POST",
      body: "{}"
    });
    await refreshStatus();
    showToast("Uploaded corpus cleared.");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    clearBusy(elements.clearCorpusBtn);
  }
}

/* ── Query ──────────────────────────────────────────────────────── */

function queryOptions() {
  const userLlmProvider = state.llmProvider;
  const userLlmBaseUrl = state.llmBaseUrl;
  const userLlmModel = state.llmModel;
  const userLlmApiKey = state.llmApiKey;
  const userLlmTimeout = state.llmTimeout;

  return {
    query: elements.queryInput.value.trim(),
    reasoner: elements.reasonerInput.value,
    topK: Number(elements.topKInput.value),
    branchWidth: Number(elements.branchWidthInput.value),
    documentLimit: Number(elements.documentLimitInput.value),
    llm: (userLlmProvider !== "none" && userLlmBaseUrl && userLlmModel) ? {
      baseUrl: userLlmBaseUrl,
      model: userLlmModel,
      apiKey: userLlmApiKey,
      timeoutMs: userLlmTimeout ? Number(userLlmTimeout) : undefined
    } : undefined
  };
}

function renderMetrics(payload) {
  const stats = payload.retrieval?.stats ?? payload.stats ?? {};
  const confidence = payload.confidence;
  const prunedRatio = stats.totalNodes ? stats.prunedNodes / stats.totalNodes : 0;
  const metrics = [
    ["Traversal", `${stats.visitedNodes ?? 0} / ${stats.totalNodes ?? "?"}`],
    ["Tree pruned", formatPercent(prunedRatio)],
    ["Reasoner", stats.reasonerMode ?? "n/a"],
    ["Confidence", Number.isFinite(Number(confidence)) ? formatPercent(confidence) : `${stats.returnedNodes ?? 0} results`]
  ];

  elements.queryMetrics.innerHTML = metrics
    .map(
      ([label, value]) => `
        <div class="metric-card">
          <div class="metric-card__label">${escapeHtml(label)}</div>
          <div class="metric-card__value">${escapeHtml(value)}</div>
        </div>
      `
    )
    .join("");
}

function renderResults(results, stats) {
  elements.resultsMeta.textContent = `${results.length} returned | ${stats.visitedNodes ?? 0} visited`;
  if (results.length === 0) {
    elements.resultsSurface.innerHTML = '<div class="empty-card">No sufficiently relevant section was found.</div>';
    return;
  }

  elements.resultsSurface.innerHTML = results
    .map(
      (result) => `
        <article class="result-card">
          <div class="result-card__top">
            <div>
              <div class="result-card__title">${escapeHtml(result.title)}</div>
              <div class="breadcrumb">${escapeHtml(result.breadcrumb.join(" / "))}</div>
            </div>
            <span class="score-pill">${escapeHtml(formatScore(result.score))}</span>
          </div>
          <p>${escapeHtml(result.contentPreview)}</p>
          <div class="chip-row">
            ${(result.matches ?? []).slice(0, 6).map((match) => `<span class="chip">${escapeHtml(match)}</span>`).join("")}
          </div>
          <div class="source-location">${escapeHtml(result.sourcePath)}${result.pageStart ? ` | ${result.pageStart === result.pageEnd ? `page ${result.pageStart}` : `pages ${result.pageStart}-${result.pageEnd}`}` : ""}</div>
        </article>
      `
    )
    .join("");
}

function renderTrace(trace) {
  elements.traceMeta.textContent = `${trace.length} decisions`;
  if (trace.length === 0) {
    elements.traceSurface.innerHTML = '<div class="empty-card">No branch decisions were recorded.</div>';
    return;
  }

  elements.traceSurface.innerHTML = trace
    .map(
      (step) => `
        <article class="trace-card">
          <div class="trace-card__top">
            <div>
              <strong>${escapeHtml(step.parentTitle)}</strong>
              <div class="trace-card__meta">${escapeHtml(step.type ?? "branch-expansion")} | ${escapeHtml(step.strategy)}</div>
            </div>
            <span class="step-pill">${escapeHtml(step.step)}</span>
          </div>
          <p>${escapeHtml(step.rationale)}</p>
          <div class="chip-row">
            ${(step.selected ?? []).map((entry) => `<span class="chip">${escapeHtml(entry.title ?? entry.id)} | ${escapeHtml(Number(entry.score ?? 0).toFixed(2))}</span>`).join("")}
          </div>
        </article>
      `
    )
    .join("");
}

function renderCitations(citations) {
  elements.citationSurface.innerHTML = citations.length
    ? citations
        .map(
          (citation) => `
            <article id="citation-${citation.number}" class="citation-card">
              <div class="citation-card__top">
                <div>
                  <div class="citation-card__title">[${citation.number}] ${escapeHtml(citation.title)}</div>
                  <div class="breadcrumb">${escapeHtml(citation.breadcrumb.join(" / "))}</div>
                </div>
                <span class="score-pill">${escapeHtml(citation.lines)}</span>
              </div>
              <p>${escapeHtml(citation.snippet)}</p>
              <div class="source-location">${escapeHtml(citation.sourcePath)}</div>
            </article>
          `
        )
        .join("")
    : '<div class="empty-card">No citations were produced.</div>';
}

function showQueryOutput() {
  elements.queryEmptyState.hidden = true;
  elements.queryOutput.hidden = false;
}

function renderAnswer(payload, query) {
  showQueryOutput();
  renderMetrics(payload);
  elements.answerTitle.textContent = query;
  elements.answerConfidence.textContent = `${formatPercent(payload.confidence)} | ${escapeHtml(payload.generation?.mode ?? "grounded")}`;
  elements.answerSurface.innerHTML = renderAnswerText(payload.answer);
  renderWarnings(elements.answerWarnings, [
    ...(payload.generation?.warnings ?? []),
    ...(payload.retrieval?.stats?.warnings ?? [])
  ]);
  renderResults(payload.retrieval.results ?? [], payload.retrieval.stats ?? {});
  renderTrace(payload.retrieval.trace ?? []);
  renderCitations(payload.citations ?? []);
}

function renderRetrieval(payload, query) {
  showQueryOutput();
  renderMetrics(payload);
  elements.answerTitle.textContent = query;
  elements.answerConfidence.textContent = "Retrieval only";
  elements.answerSurface.textContent =
    payload.results.length > 0
      ? "The reasoning trace and retrieved evidence are shown below. No answer synthesis was requested."
      : "No sufficiently relevant evidence was found.";
  renderWarnings(elements.answerWarnings, payload.stats?.warnings ?? []);
  renderResults(payload.results ?? [], payload.stats ?? {});
  renderTrace(payload.trace ?? []);
  renderCitations([]);
}

/* ── Answer & Retrieve ──────────────────────────────────────────── */

async function handleAnswer(event) {
  event?.preventDefault();
  if (!requireCorpus()) {
    return;
  }

  const options = queryOptions();
  if (!options.query) {
    showToast("Enter a question first.", "error");
    return;
  }

  setBusy(elements.answerBtn, "Reasoning...");
  showQueryOutput();
  showSkeleton(elements.resultsSurface);
  showSkeleton(elements.traceSurface, 2);

  try {
    const response = await request("/api/answer", {
      method: "POST",
      body: JSON.stringify(options)
    });
    renderAnswer(response.payload, options.query);
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    clearBusy(elements.answerBtn);
  }
}

async function handleRetrieve() {
  if (!requireCorpus()) {
    return;
  }

  const options = queryOptions();
  if (!options.query) {
    showToast("Enter a question first.", "error");
    return;
  }

  setBusy(elements.retrieveBtn, "Inspecting...");
  showQueryOutput();
  showSkeleton(elements.resultsSurface);
  showSkeleton(elements.traceSurface, 2);

  try {
    const response = await request("/api/retrieve", {
      method: "POST",
      body: JSON.stringify(options)
    });
    renderRetrieval(response.payload, options.query);
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    clearBusy(elements.retrieveBtn);
  }
}

/* ── Validation ─────────────────────────────────────────────────── */

function renderEvaluation(payload) {
  elements.validationSurface.innerHTML = `
    <div class="score-grid">
      ${[
        ["Cases", payload.stats.caseCount],
        ["Retrieval pass", formatPercent(payload.stats.retrievalPassRate)],
        ["Answer pass", formatPercent(payload.stats.answerPassRate)],
        ["Average visits", payload.stats.averageVisitedNodes]
      ]
        .map(
          ([label, value]) => `
            <div class="score-card">
              <div class="score-card__label">${escapeHtml(label)}</div>
              <div class="score-card__value">${escapeHtml(value)}</div>
            </div>
          `
        )
        .join("")}
    </div>
  `;
}

function renderComparison(payload) {
  const cards = Object.entries(payload.strategies ?? {}).map(
    ([name, stats]) => `
      <div class="strategy-card ${name === "mythos" ? "is-primary" : ""}">
        <strong>${escapeHtml(name === "mythos" ? "🌳 Mythos Tree" : name === "baseline-flat-chunk" ? "📦 Flat Chunk" : "📄 Flat Node")}</strong>
        <div class="score-card__value">${escapeHtml(formatPercent(stats.answerPassRate))}</div>
        <div class="source-location">retrieval ${escapeHtml(formatPercent(stats.retrievalPassRate))}</div>
      </div>
    `
  );
  elements.validationSurface.innerHTML = `
    <div class="strategy-grid">${cards.join("")}</div>
    <div class="warning-item" style="margin-top: 16px;">Benchmark scores are regression evidence, not a universal quality claim. Add representative documents and adversarial questions before publishing results.</div>
  `;
}

async function handleEvaluate() {
  if (!requireCorpus()) {
    return;
  }
  setBusy(elements.evaluateBtn, "Running...");
  try {
    const response = await request("/api/evaluate", {
      method: "POST",
      body: JSON.stringify({ reasoner: "heuristic" })
    });
    renderEvaluation(response.payload);
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    clearBusy(elements.evaluateBtn);
  }
}

async function handleCompare() {
  if (!requireCorpus()) {
    return;
  }
  setBusy(elements.compareBtn, "Comparing...");
  try {
    const response = await request("/api/compare", {
      method: "POST",
      body: JSON.stringify({ reasoner: "heuristic" })
    });
    renderComparison(response.payload);
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    clearBusy(elements.compareBtn);
  }
}

/* ── Interactive Tree ───────────────────────────────────────────── */

function renderTreeNode(node) {
  const kindClass = `tree-node__kind--${node.kind}`;
  const hasChildren = (node.children ?? []).length > 0;
  const childList = hasChildren
    ? `<ul class="tree-list">${node.children.map(renderTreeNode).join("")}</ul>`
    : "";

  return `
    <li>
      <div class="tree-node__line" ${hasChildren ? 'data-collapsible="true"' : ''}>
        <div style="display:flex;align-items:center;gap:8px;">
          ${hasChildren ? '<span class="tree-node__toggle" style="font-size:0.7rem;color:var(--muted);width:14px;">▼</span>' : '<span style="width:14px;"></span>'}
          <span class="tree-node__title">${escapeHtml(node.title)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="tree-node__kind ${kindClass}">${escapeHtml(node.kind)}</span>
          ${node.childCount > 0 ? `<span class="tree-node__meta">${escapeHtml(node.childCount)} children</span>` : ''}
        </div>
      </div>
      ${childList}
    </li>
  `;
}

async function handleTree() {
  if (!requireCorpus()) {
    return;
  }
  setBusy(elements.treeBtn, "Loading...");
  try {
    const response = await request("/api/tree", {
      method: "POST",
      body: "{}"
    });
    elements.treeSurface.innerHTML = `<ul class="tree-list tree-list--root">${response.payload.documents.map(renderTreeNode).join("")}</ul>`;
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    clearBusy(elements.treeBtn);
  }
}

/* ── Tree collapse/expand ───────────────────────────────────────── */
document.addEventListener("click", (event) => {
  const line = event.target.closest("[data-collapsible]");
  if (!line) return;

  const sibling = line.nextElementSibling;
  if (sibling && sibling.tagName === "UL") {
    const isHidden = sibling.style.display === "none";
    sibling.style.display = isHidden ? "" : "none";
    const toggle = line.querySelector(".tree-node__toggle");
    if (toggle) {
      toggle.textContent = isHidden ? "▼" : "▶";
    }
  }
});

/* ── View Switching ─────────────────────────────────────────────── */

function setView(viewName) {
  const views = {
    query: elements.queryView,
    validation: elements.validationView,
    architecture: elements.architectureView
  };
  for (const [name, view] of Object.entries(views)) {
    view.hidden = name !== viewName;
  }
  $$(".workspace-nav__item").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === viewName);
  });
}

/* ── Dropzone ───────────────────────────────────────────────────── */

function bindDropzone() {
  ["dragenter", "dragover"].forEach((eventName) => {
    elements.dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      elements.dropzone.classList.add("is-active");
    });
  });
  ["dragleave", "drop"].forEach((eventName) => {
    elements.dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      elements.dropzone.classList.remove("is-active");
    });
  });
  elements.dropzone.addEventListener("drop", (event) => queueFiles(event.dataTransfer.files));
  elements.dropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      elements.filePicker.click();
    }
  });
}

function resizeQueryInput() {
  elements.queryInput.style.height = "auto";
  elements.queryInput.style.height = `${Math.min(elements.queryInput.scrollHeight, 160)}px`;
}

/* ── Event Binding ──────────────────────────────────────────────── */

elements.pickFilesBtn.addEventListener("click", () => elements.filePicker.click());
elements.pickFolderBtn.addEventListener("click", () => elements.folderPicker.click());
elements.filePicker.addEventListener("change", (event) => {
  queueFiles(event.target.files);
  event.target.value = "";
});
elements.folderPicker.addEventListener("change", (event) => {
  queueFiles(event.target.files);
  event.target.value = "";
});
elements.clearQueueBtn.addEventListener("click", () => {
  state.queuedFiles = [];
  renderQueue();
});
elements.uploadBtn.addEventListener("click", handleUpload);
elements.loadDemoBtn.addEventListener("click", handleLoadDemo);
elements.clearCorpusBtn.addEventListener("click", handleClearCorpus);
elements.queryForm.addEventListener("submit", handleAnswer);
elements.retrieveBtn.addEventListener("click", handleRetrieve);
elements.evaluateBtn.addEventListener("click", handleEvaluate);
elements.compareBtn.addEventListener("click", handleCompare);
elements.treeBtn.addEventListener("click", handleTree);
elements.queryInput.addEventListener("input", resizeQueryInput);
elements.queryInput.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    handleAnswer(event);
  }
});
elements.answerSurface.addEventListener("click", (event) => {
  const button = event.target.closest("[data-citation]");
  if (!button) {
    return;
  }
  const card = $(`#citation-${button.dataset.citation}`);
  if (card) {
    card.classList.add("is-highlighted");
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => card.classList.remove("is-highlighted"), 2000);
  }
});
$$(".workspace-nav__item").forEach((button) => {
  button.addEventListener("click", () => setView(button.dataset.view));
});
elements.securityBtn.addEventListener("click", () => {
  elements.llmProviderInput.value = state.llmProvider;
  elements.llmBaseUrlInput.value = state.llmBaseUrl;
  elements.llmModelInput.value = state.llmModel;
  elements.llmApiKeyInput.value = state.llmApiKey;
  elements.llmTimeoutInput.value = state.llmTimeout;
  elements.serverTokenInput.value = state.serverToken;
  elements.securityDialog.showModal();
});

elements.llmProviderInput.addEventListener("change", () => {
  const provider = elements.llmProviderInput.value;
  if (provider === "ollama") {
    elements.llmBaseUrlInput.value = "http://127.0.0.1:11434/v1";
    const availableModels = state.status?.features?.llmModels ?? [];
    if (availableModels.length > 0) {
      elements.llmModelInput.value = availableModels[0];
    } else {
      elements.llmModelInput.value = "qwen3:4b";
    }
    elements.llmApiKeyInput.value = "";
    elements.llmApiKeyInput.placeholder = "Not required for local Ollama";
    elements.llmTimeoutInput.value = "300000";
  } else if (provider === "openai") {
    elements.llmBaseUrlInput.value = "https://api.openai.com/v1";
    elements.llmModelInput.value = "gpt-4o-mini";
    elements.llmApiKeyInput.placeholder = "sk-proj-... (OpenAI Key)";
    elements.llmTimeoutInput.value = "120000";
  } else if (provider === "anthropic") {
    elements.llmBaseUrlInput.value = "https://api.anthropic.com/v1";
    elements.llmModelInput.value = "claude-3-5-sonnet";
    elements.llmApiKeyInput.placeholder = "sk-ant-... (Anthropic Key)";
    elements.llmTimeoutInput.value = "120000";
  } else if (provider === "gemini") {
    elements.llmBaseUrlInput.value = "https://generativelanguage.googleapis.com/v1beta/openai";
    elements.llmModelInput.value = "gemini-2.0-flash";
    elements.llmApiKeyInput.placeholder = "AIzaSy... (Gemini Key)";
    elements.llmTimeoutInput.value = "120000";
  } else if (provider === "none") {
    elements.llmBaseUrlInput.value = "";
    elements.llmModelInput.value = "";
    elements.llmApiKeyInput.value = "";
    elements.llmApiKeyInput.placeholder = "Leave empty for local Ollama";
    elements.llmTimeoutInput.value = "";
  }
});

elements.saveApiKeyBtn.addEventListener("click", (event) => {
  event.preventDefault();
  state.llmProvider = elements.llmProviderInput.value;
  let rawBaseUrl = elements.llmBaseUrlInput.value.trim().replace(/\/chat\/completions\/?$/i, "");
  state.llmBaseUrl = rawBaseUrl.replace(/\/+$/, "");
  state.llmModel = elements.llmModelInput.value.trim();
  state.llmApiKey = elements.llmApiKeyInput.value.trim();
  state.llmTimeout = elements.llmTimeoutInput.value.trim();
  state.serverToken = elements.serverTokenInput.value.trim();

  localStorage.setItem("mythos-llm-provider", state.llmProvider);

  if (state.llmBaseUrl) {
    localStorage.setItem("mythos-llm-base-url", state.llmBaseUrl);
  } else {
    localStorage.removeItem("mythos-llm-base-url");
  }

  if (state.llmModel) {
    localStorage.setItem("mythos-llm-model", state.llmModel);
  } else {
    localStorage.removeItem("mythos-llm-model");
  }

  if (state.llmApiKey) {
    sessionStorage.setItem("mythos-llm-api-key", state.llmApiKey);
  } else {
    sessionStorage.removeItem("mythos-llm-api-key");
  }
  localStorage.removeItem("mythos-llm-api-key");

  if (state.llmTimeout) {
    localStorage.setItem("mythos-llm-timeout", state.llmTimeout);
  } else {
    localStorage.removeItem("mythos-llm-timeout");
  }

  if (state.serverToken) {
    sessionStorage.setItem("mythos-server-token", state.serverToken);
  } else {
    sessionStorage.removeItem("mythos-server-token");
  }

  elements.securityDialog.close();
  refreshStatus().catch((error) => showToast(error.message, "error"));
  showToast("Settings saved. Keys stay only in this browser session.");
});

// Theme toggle
elements.themeToggle.addEventListener("click", toggleTheme);

// Sidebar toggle for mobile
elements.sidebarToggle.addEventListener("click", () => {
  elements.sidebar.classList.toggle("is-collapsed");
  elements.sidebarToggle.textContent = elements.sidebar.classList.contains("is-collapsed") ? "▼ Show sidebar" : "▲ Toggle sidebar";
});

/* ── Init ───────────────────────────────────────────────────────── */

applyTheme();
bindDropzone();
renderQueue();
resizeQueryInput();
refreshStatus().catch((error) => {
  showToast(error.message, "error");
  elements.statusStrip.innerHTML = `<div class="system-status__row"><span>Status</span><span>${escapeHtml(error.message)}</span></div>`;
});
