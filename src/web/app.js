const elements = {
  statusStrip: document.querySelector("#statusStrip"),
  runtimeBadge: document.querySelector("#runtimeBadge"),
  corpusSummary: document.querySelector("#corpusSummary"),
  corpusFiles: document.querySelector("#corpusFiles"),
  queueMeta: document.querySelector("#queueMeta"),
  queueList: document.querySelector("#queueList"),
  filePicker: document.querySelector("#filePicker"),
  folderPicker: document.querySelector("#folderPicker"),
  uploadBtn: document.querySelector("#uploadBtn"),
  clearQueueBtn: document.querySelector("#clearQueueBtn"),
  loadDemoBtn: document.querySelector("#loadDemoBtn"),
  clearCorpusBtn: document.querySelector("#clearCorpusBtn"),
  pickFilesBtn: document.querySelector("#pickFilesBtn"),
  pickFolderBtn: document.querySelector("#pickFolderBtn"),
  dropzone: document.querySelector("#dropzone"),
  queryInput: document.querySelector("#queryInput"),
  topKInput: document.querySelector("#topKInput"),
  branchWidthInput: document.querySelector("#branchWidthInput"),
  answerBtn: document.querySelector("#answerBtn"),
  retrieveBtn: document.querySelector("#retrieveBtn"),
  answerMeta: document.querySelector("#answerMeta"),
  answerSurface: document.querySelector("#answerSurface"),
  traceMeta: document.querySelector("#traceMeta"),
  traceSurface: document.querySelector("#traceSurface"),
  resultsMeta: document.querySelector("#resultsMeta"),
  resultsSurface: document.querySelector("#resultsSurface"),
  evaluateBtn: document.querySelector("#evaluateBtn"),
  compareBtn: document.querySelector("#compareBtn"),
  treeBtn: document.querySelector("#treeBtn"),
  validationMeta: document.querySelector("#validationMeta"),
  validationSurface: document.querySelector("#validationSurface"),
  treeMeta: document.querySelector("#treeMeta"),
  treeSurface: document.querySelector("#treeSurface")
};

const state = {
  queuedFiles: [],
  status: null
};

async function request(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      "content-type": "application/json"
    },
    ...options
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error ?? "Request failed");
  }

  return payload;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBytes(size) {
  if (!Number.isFinite(size) || size <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1);
  const value = size / 1024 ** exponent;
  return `${value.toFixed(value >= 10 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function formatScore(value) {
  return Number.isFinite(value) ? value.toFixed(3) : "n/a";
}

function relativeTimeLabel(isoString) {
  if (!isoString) {
    return "Not built yet";
  }

  const value = new Date(isoString);
  if (Number.isNaN(value.getTime())) {
    return isoString;
  }

  return value.toLocaleString();
}

function currentQueryOptions() {
  return {
    query: elements.queryInput.value.trim(),
    topK: Number(elements.topKInput.value || 4),
    branchWidth: Number(elements.branchWidthInput.value || 3)
  };
}

function setBusy(button, label) {
  button.dataset.originalLabel = button.textContent;
  button.textContent = label;
  button.disabled = true;
}

function clearBusy(button) {
  if (button.dataset.originalLabel) {
    button.textContent = button.dataset.originalLabel;
  }
  button.disabled = false;
}

function setSurfaceMessage(target, message) {
  target.classList.add("empty-state");
  target.innerHTML = escapeHtml(message);
}

function renderStatus(status) {
  state.status = status;
  const metrics = [
    {
      label: "Active source",
      value: status.runtime.source ? `${status.runtime.corpusLabel}` : "No active corpus"
    },
    {
      label: "Index nodes",
      value: status.runtime.indexStats ? String(status.runtime.indexStats.nodeCount) : "Not built"
    },
    {
      label: "Uploaded files",
      value: String(status.corpus.fileCount)
    },
    {
      label: "Benchmark",
      value: "public-proof-benchmark"
    }
  ];

  elements.statusStrip.innerHTML = metrics
    .map(
      (metric) => `
        <div class="metric-card">
          <div class="metric-card__label">${escapeHtml(metric.label)}</div>
          <div class="metric-card__value">${escapeHtml(metric.value)}</div>
        </div>
      `
    )
    .join("");

  elements.runtimeBadge.textContent = status.runtime.source ? status.runtime.corpusLabel : "No active index";
  elements.runtimeBadge.className = `badge ${status.runtime.source ? "badge--live" : ""}`;

  const summaryItems = [
    {
      label: "Last indexed",
      value: relativeTimeLabel(status.runtime.updatedAt)
    },
    {
      label: "Documents",
      value: status.runtime.indexStats ? String(status.runtime.indexStats.documentCount) : "0"
    },
    {
      label: "Nodes",
      value: status.runtime.indexStats ? String(status.runtime.indexStats.nodeCount) : "0"
    },
    {
      label: "Formats",
      value: status.supportedExtensions.join(", ")
    }
  ];

  elements.corpusSummary.innerHTML = summaryItems
    .map(
      (item) => `
        <article class="summary-card">
          <div class="summary-card__label">${escapeHtml(item.label)}</div>
          <div class="summary-card__value">${escapeHtml(item.value)}</div>
        </article>
      `
    )
    .join("");

  if (status.corpus.files.length === 0) {
    setSurfaceMessage(elements.corpusFiles, "No uploaded documents yet. Use files, a folder, or load the demo corpus.");
  } else {
    elements.corpusFiles.classList.remove("empty-state");
    elements.corpusFiles.innerHTML = status.corpus.files
      .map(
        (file) => `
          <article class="file-row">
            <div class="file-row__title">${escapeHtml(file.relativePath)}</div>
            <div class="file-row__meta">${escapeHtml(file.extension)} | ${escapeHtml(formatBytes(file.size))}</div>
          </article>
        `
      )
      .join("");
  }
}

function uniqueQueuedFiles(files) {
  const seen = new Set();
  return files.filter((file) => {
    const key = `${file.relativePath || file.name}:${file.size}:${file.lastModified}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function renderQueue() {
  if (state.queuedFiles.length === 0) {
    elements.queueMeta.textContent = "No files selected";
    setSurfaceMessage(elements.queueList, "Select files or a folder to stage a corpus.");
    return;
  }

  const totalBytes = state.queuedFiles.reduce((sum, file) => sum + file.size, 0);
  elements.queueMeta.textContent = `${state.queuedFiles.length} file(s) | ${formatBytes(totalBytes)}`;
  elements.queueList.classList.remove("empty-state");
  elements.queueList.innerHTML = state.queuedFiles
    .map(
      (file) => `
        <article class="file-row">
          <div class="file-row__title">${escapeHtml(file.relativePath || file.name)}</div>
          <div class="file-row__meta">${escapeHtml(file.name)} | ${escapeHtml(formatBytes(file.size))}</div>
        </article>
      `
    )
    .join("");
}

function queueFiles(fileList) {
  const incoming = [...fileList].map((file) => ({
    file,
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
    relativePath: file.webkitRelativePath || file.name
  }));

  state.queuedFiles = uniqueQueuedFiles([...state.queuedFiles, ...incoming]);
  renderQueue();
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";

  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize);
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
}

async function buildUploadPayload() {
  const payloadFiles = [];

  for (const entry of state.queuedFiles) {
    const buffer = await entry.file.arrayBuffer();
    payloadFiles.push({
      name: entry.name,
      relativePath: entry.relativePath,
      dataBase64: arrayBufferToBase64(buffer)
    });
  }

  return payloadFiles;
}

function renderTrace(trace) {
  if (!trace || trace.length === 0) {
    setSurfaceMessage(elements.traceSurface, "No reasoning trace is available yet.");
    elements.traceMeta.textContent = "No trace yet";
    return;
  }

  elements.traceMeta.textContent = `${trace.length} expansion step(s)`;
  elements.traceSurface.classList.remove("empty-state");
  elements.traceSurface.innerHTML = trace
    .map(
      (step) => `
        <article class="trace-step">
          <div class="trace-step__top">
            <div class="trace-step__index">Step ${escapeHtml(step.step)}</div>
            <div class="trace-step__strategy">${escapeHtml(step.strategy)}</div>
          </div>
          <h4>${escapeHtml(step.parentTitle)}</h4>
          <p>${escapeHtml(step.rationale)}</p>
          <div class="chip-row">
            ${
              step.selected.length > 0
                ? step.selected
                    .map(
                      (item) => `<div class="chip">${escapeHtml(item.title)} | ${escapeHtml(item.score.toFixed(2))}</div>`
                    )
                    .join("")
                : '<div class="chip chip--muted">No expansion</div>'
            }
          </div>
        </article>
      `
    )
    .join("");
}

function renderResults(results, stats) {
  if (!results || results.length === 0) {
    setSurfaceMessage(elements.resultsSurface, "No sections were returned for this query.");
    elements.resultsMeta.textContent = "No results";
    return;
  }

  elements.resultsMeta.textContent = `${results.length} result(s) | ${stats?.visitedNodes ?? "?"} node visits`;
  elements.resultsSurface.classList.remove("empty-state");
  elements.resultsSurface.innerHTML = results
    .map(
      (result) => `
        <article class="result-card">
          <div class="result-card__header">
            <div>
              <div class="result-card__title">${escapeHtml(result.title)}</div>
              <div class="result-card__breadcrumb">${escapeHtml(result.breadcrumb.join(" > "))}</div>
            </div>
            <div class="score-pill">${escapeHtml(formatScore(result.score))}</div>
          </div>
          <p class="result-card__preview">${escapeHtml(result.contentPreview)}</p>
          <div class="chip-row">
            ${result.matches.length > 0 ? result.matches.map((match) => `<div class="chip">${escapeHtml(match)}</div>`).join("") : '<div class="chip chip--muted">No explicit lexical hits</div>'}
          </div>
          <div class="result-card__meta">${escapeHtml(result.sourcePath)}${result.lineStart ? ` | lines ${result.lineStart}-${result.lineEnd ?? result.lineStart}` : ""}</div>
        </article>
      `
    )
    .join("");
}

function renderAnswer(payload) {
  elements.answerMeta.textContent = `Confidence ${formatScore(payload.confidence)} | ${payload.citations.length} citation(s)`;
  elements.answerSurface.classList.remove("empty-state");
  elements.answerSurface.innerHTML = `
    <article class="answer-card">
      <div class="answer-card__text">${escapeHtml(payload.answer)}</div>
      <div class="citation-list">
        ${payload.citations
          .map(
            (citation) => `
              <article class="citation-card">
                <div class="citation-card__top">
                  <div class="citation-card__number">[${escapeHtml(citation.number)}]</div>
                  <div class="citation-card__title">${escapeHtml(citation.title)}</div>
                </div>
                <div class="citation-card__meta">${escapeHtml(citation.breadcrumb.join(" > "))}</div>
                <p>${escapeHtml(citation.snippet)}</p>
              </article>
            `
          )
          .join("")}
      </div>
    </article>
  `;

  renderResults(payload.retrieval.results, payload.retrieval.stats);
  renderTrace(payload.retrieval.trace);
}

function renderEvaluation(payload) {
  elements.validationMeta.textContent = `${payload.stats.caseCount} cases | retrieval ${payload.stats.retrievalPassRate} | answer ${payload.stats.answerPassRate}`;
  elements.validationSurface.classList.remove("empty-state");
  elements.validationSurface.innerHTML = `
    <div class="scoreboard">
      <article class="score-card">
        <div class="score-card__label">Retrieval pass rate</div>
        <div class="score-card__value">${escapeHtml(payload.stats.retrievalPassRate)}</div>
      </article>
      <article class="score-card">
        <div class="score-card__label">Answer pass rate</div>
        <div class="score-card__value">${escapeHtml(payload.stats.answerPassRate)}</div>
      </article>
      <article class="score-card">
        <div class="score-card__label">Average confidence</div>
        <div class="score-card__value">${escapeHtml(payload.stats.averageConfidence)}</div>
      </article>
      <article class="score-card">
        <div class="score-card__label">Average node visits</div>
        <div class="score-card__value">${escapeHtml(payload.stats.averageVisitedNodes)}</div>
      </article>
    </div>
    <div class="category-list">
      ${(payload.categories ?? [])
        .map(
          (entry) => `
            <article class="category-card">
              <div class="category-card__title">${escapeHtml(entry.category)}</div>
              <div class="category-card__meta">${escapeHtml(String(entry.caseCount))} case(s)</div>
              <div class="category-card__stats">
                retrieval ${escapeHtml(entry.retrievalPassRate)} | answer ${escapeHtml(entry.answerPassRate)} | confidence ${escapeHtml(entry.averageConfidence)}
              </div>
            </article>
          `
        )
        .join("")}
    </div>
  `;
}

function renderComparison(payload) {
  elements.validationMeta.textContent = `Mythos answer ${payload.mythos.answerPassRate} | best baseline ${payload.winner.bestBaselineAnswer}`;
  elements.validationSurface.classList.remove("empty-state");
  const strategies = Object.entries(payload.strategies ?? {});
  elements.validationSurface.innerHTML = `
    <div class="scoreboard">
      ${strategies
        .map(
          ([name, stats]) => `
            <article class="score-card ${name === "mythos" ? "score-card--primary" : ""}">
              <div class="score-card__label">${escapeHtml(name)}</div>
              <div class="score-card__value">${escapeHtml(stats.answerPassRate)}</div>
              <div class="score-card__sub">retrieval ${escapeHtml(stats.retrievalPassRate)} | confidence ${escapeHtml(stats.averageConfidence)}</div>
            </article>
          `
        )
        .join("")}
    </div>
    <div class="category-list">
      ${(payload.categories ?? [])
        .map(
          (entry) => `
            <article class="category-card">
              <div class="category-card__title">${escapeHtml(entry.category)}</div>
              <div class="category-card__meta">${escapeHtml(String(entry.caseCount))} case(s)</div>
              <div class="category-card__stats">
                ${Object.entries(entry.strategies)
                  .map(
                    ([name, stats]) =>
                      `${escapeHtml(name)}: retrieval ${escapeHtml(stats.retrievalPassRate)}, answer ${escapeHtml(stats.answerPassRate)}`
                  )
                  .join(" | ")}
              </div>
            </article>
          `
        )
        .join("")}
    </div>
  `;
}

function renderTreeNode(node) {
  return `
    <li class="tree-node">
      <div class="tree-node__line">
        <span class="tree-node__title">${escapeHtml(node.title)}</span>
        <span class="tree-node__meta">${escapeHtml(node.kind)} | ${escapeHtml(String(node.childCount))} child</span>
      </div>
      ${
        node.children?.length
          ? `<ul class="tree-list">${node.children.map((child) => renderTreeNode(child)).join("")}</ul>`
          : ""
      }
    </li>
  `;
}

function renderTree(payload) {
  elements.treeMeta.textContent = `${payload.documents.length} document root(s)`;
  elements.treeSurface.classList.remove("empty-state");
  elements.treeSurface.innerHTML = `<ul class="tree-list">${payload.documents.map((document) => renderTreeNode(document)).join("")}</ul>`;
}

async function refreshStatus() {
  const payload = await request("/api/status");
  renderStatus(payload);
}

async function handleUpload() {
  if (state.queuedFiles.length === 0) {
    setSurfaceMessage(elements.queueList, "Queue is empty. Add files or a folder first.");
    return;
  }

  setBusy(elements.uploadBtn, "Uploading...");
  try {
    const payloadFiles = await buildUploadPayload();
    await request("/api/upload-documents", {
      method: "POST",
      body: JSON.stringify({
        files: payloadFiles
      })
    });
    state.queuedFiles = [];
    renderQueue();
    await refreshStatus();
    setSurfaceMessage(elements.validationSurface, "Uploaded corpus indexed. Run retrieval or validation.");
  } catch (error) {
    setSurfaceMessage(elements.queueList, error.message);
  } finally {
    clearBusy(elements.uploadBtn);
  }
}

async function handleLoadDemo() {
  setBusy(elements.loadDemoBtn, "Loading demo...");
  try {
    await request("/api/load-demo", {
      method: "POST",
      body: JSON.stringify({})
    });
    await refreshStatus();
  } catch (error) {
    setSurfaceMessage(elements.validationSurface, error.message);
  } finally {
    clearBusy(elements.loadDemoBtn);
  }
}

async function handleClearCorpus() {
  setBusy(elements.clearCorpusBtn, "Clearing...");
  try {
    await request("/api/clear-corpus", {
      method: "POST",
      body: JSON.stringify({})
    });
    state.queuedFiles = [];
    renderQueue();
    await refreshStatus();
  } catch (error) {
    setSurfaceMessage(elements.corpusFiles, error.message);
  } finally {
    clearBusy(elements.clearCorpusBtn);
  }
}

async function handleRetrieve() {
  const queryOptions = currentQueryOptions();
  if (!queryOptions.query) {
    setSurfaceMessage(elements.resultsSurface, "Enter a question first.");
    return;
  }

  setBusy(elements.retrieveBtn, "Retrieving...");
  try {
    const payload = await request("/api/retrieve", {
      method: "POST",
      body: JSON.stringify(queryOptions)
    });
    renderResults(payload.payload.results, payload.payload.stats);
    renderTrace(payload.payload.trace);
  } catch (error) {
    setSurfaceMessage(elements.resultsSurface, error.message);
    setSurfaceMessage(elements.traceSurface, error.message);
  } finally {
    clearBusy(elements.retrieveBtn);
  }
}

async function handleAnswer() {
  const queryOptions = currentQueryOptions();
  if (!queryOptions.query) {
    setSurfaceMessage(elements.answerSurface, "Enter a question first.");
    return;
  }

  setBusy(elements.answerBtn, "Answering...");
  try {
    const payload = await request("/api/answer", {
      method: "POST",
      body: JSON.stringify(queryOptions)
    });
    renderAnswer(payload.payload);
  } catch (error) {
    setSurfaceMessage(elements.answerSurface, error.message);
    setSurfaceMessage(elements.resultsSurface, error.message);
    setSurfaceMessage(elements.traceSurface, error.message);
  } finally {
    clearBusy(elements.answerBtn);
  }
}

async function handleEvaluate() {
  setBusy(elements.evaluateBtn, "Evaluating...");
  try {
    const payload = await request("/api/evaluate", {
      method: "POST",
      body: JSON.stringify({})
    });
    renderEvaluation(payload.payload);
  } catch (error) {
    setSurfaceMessage(elements.validationSurface, error.message);
  } finally {
    clearBusy(elements.evaluateBtn);
  }
}

async function handleCompare() {
  setBusy(elements.compareBtn, "Comparing...");
  try {
    const payload = await request("/api/compare", {
      method: "POST",
      body: JSON.stringify({})
    });
    renderComparison(payload.payload);
  } catch (error) {
    setSurfaceMessage(elements.validationSurface, error.message);
  } finally {
    clearBusy(elements.compareBtn);
  }
}

async function handleTree() {
  setBusy(elements.treeBtn, "Inspecting...");
  try {
    const payload = await request("/api/tree", {
      method: "POST",
      body: JSON.stringify({})
    });
    renderTree(payload.payload);
  } catch (error) {
    setSurfaceMessage(elements.treeSurface, error.message);
  } finally {
    clearBusy(elements.treeBtn);
  }
}

function bindDragAndDrop() {
  ["dragenter", "dragover"].forEach((eventName) => {
    elements.dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      elements.dropzone.classList.add("dropzone--active");
    });
  });

  ["dragleave", "drop"].forEach((eventName) => {
    elements.dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      elements.dropzone.classList.remove("dropzone--active");
    });
  });

  elements.dropzone.addEventListener("drop", (event) => {
    queueFiles(event.dataTransfer.files);
  });
}

elements.pickFilesBtn.addEventListener("click", () => elements.filePicker.click());
elements.pickFolderBtn.addEventListener("click", () => elements.folderPicker.click());
elements.filePicker.addEventListener("change", (event) => queueFiles(event.target.files));
elements.folderPicker.addEventListener("change", (event) => queueFiles(event.target.files));
elements.clearQueueBtn.addEventListener("click", () => {
  state.queuedFiles = [];
  renderQueue();
});
elements.uploadBtn.addEventListener("click", () => handleUpload());
elements.loadDemoBtn.addEventListener("click", () => handleLoadDemo());
elements.clearCorpusBtn.addEventListener("click", () => handleClearCorpus());
elements.retrieveBtn.addEventListener("click", () => handleRetrieve());
elements.answerBtn.addEventListener("click", () => handleAnswer());
elements.evaluateBtn.addEventListener("click", () => handleEvaluate());
elements.compareBtn.addEventListener("click", () => handleCompare());
elements.treeBtn.addEventListener("click", () => handleTree());

renderQueue();
bindDragAndDrop();
refreshStatus().catch((error) => {
  elements.statusStrip.innerHTML = `<div class="metric-card"><div class="metric-card__label">Status</div><div class="metric-card__value">${escapeHtml(error.message)}</div></div>`;
});
