#!/usr/bin/env node

import { createServer } from "node:http";
import { access, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspectTree } from "./lib/baseline.js";
import { collectDocuments, readJson, writeJson } from "./lib/fs-documents.js";
import { buildIndex } from "./lib/indexer.js";
import { retrieve } from "./lib/retriever.js";
import { answerQuery } from "./lib/answerer.js";
import { compareStrategies, evaluateFromPaths } from "./lib/evaluator.js";
import { SUPPORTED_EXTENSIONS } from "./lib/document-parsers.js";
import { clearStoredDocuments, listStoredFiles, writeUploadedDocuments } from "./lib/corpus-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.join(__dirname, "web");
const VAR_ROOT = path.resolve("./var");
const RUNTIME_INDEX_PATH = path.join(VAR_ROOT, "runtime-index.json");
const RUNTIME_STATE_PATH = path.join(VAR_ROOT, "runtime-state.json");
const DEMO_INPUT_PATH = path.resolve("./examples");
const UPLOAD_ROOT = path.resolve("./uploads/corpus");
const DEFAULT_BENCHMARK_PATH = path.resolve("./benchmarks/public-proof-benchmark.json");

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(`${JSON.stringify(payload, null, 2)}\n`);
}

function sendText(response, statusCode, body, contentType = "text/plain; charset=utf-8") {
  response.writeHead(statusCode, {
    "content-type": contentType,
    "cache-control": "no-store"
  });
  response.end(body);
}

async function readBody(request) {
  const chunks = [];
  let totalLength = 0;
  const MAX_PAYLOAD_SIZE = 30 * 1024 * 1024;

  for await (const chunk of request) {
    totalLength += chunk.length;
    if (totalLength > MAX_PAYLOAD_SIZE) {
      throw new Error("Payload Too Large");
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {};
  }

  return JSON.parse(raw);
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readOptionalJson(filePath) {
  try {
    return await readJson(filePath);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return null;
    }

    return null;
  }
}

async function requireRuntimeIndex(indexPath) {
  const resolved = path.resolve(indexPath ?? RUNTIME_INDEX_PATH);
  if (!(await fileExists(resolved))) {
    throw new Error("No active runtime index. Upload documents or load the demo corpus first.");
  }

  return resolved;
}

async function getRuntimeSnapshot() {
  const [uploadedFiles, runtimeState, runtimeIndex] = await Promise.all([
    listStoredFiles(UPLOAD_ROOT),
    readOptionalJson(RUNTIME_STATE_PATH),
    readOptionalJson(RUNTIME_INDEX_PATH)
  ]);

  return {
    runtime: {
      source: runtimeState?.source ?? null,
      updatedAt: runtimeState?.updatedAt ?? null,
      indexPath: RUNTIME_INDEX_PATH,
      indexStats: runtimeIndex?.stats ?? null,
      corpusLabel: runtimeState?.corpusLabel ?? null
    },
    corpus: {
      uploadRoot: UPLOAD_ROOT,
      fileCount: uploadedFiles.length,
      files: uploadedFiles.map((file) => ({
        name: file.name,
        relativePath: file.relativePath,
        extension: file.extension,
        size: file.size
      }))
    }
  };
}

async function serveStatic(response, filePath) {
  try {
    const body = await readFile(filePath);
    const extension = path.extname(filePath).toLowerCase();
    const contentType =
      extension === ".html"
        ? "text/html; charset=utf-8"
        : extension === ".css"
          ? "text/css; charset=utf-8"
          : extension === ".js"
            ? "application/javascript; charset=utf-8"
            : "application/octet-stream";
    sendText(response, 200, body, contentType);
  } catch (error) {
    sendText(response, 404, "Not found");
  }
}

async function handleBuildIndex(body) {
  const inputPath = path.resolve(body.inputPath ?? DEMO_INPUT_PATH);
  const outputPath = path.resolve(body.outputPath ?? RUNTIME_INDEX_PATH);
  
  if (inputPath !== DEMO_INPUT_PATH && !inputPath.startsWith(path.resolve("."))) {
    throw new Error("Invalid inputPath");
  }
  if (outputPath !== RUNTIME_INDEX_PATH && !outputPath.startsWith(path.resolve("."))) {
    throw new Error("Invalid outputPath");
  }
  
  const documents = await collectDocuments(inputPath);
  if (documents.length === 0) {
    throw new Error("No supported documents were found in the selected input.");
  }
  const index = buildIndex(documents);
  await writeJson(outputPath, index);
  await writeJson(RUNTIME_STATE_PATH, {
    source: inputPath === DEMO_INPUT_PATH ? "demo" : "filesystem",
    corpusLabel: inputPath === DEMO_INPUT_PATH ? "Demo corpus" : path.relative(path.resolve("."), inputPath),
    updatedAt: new Date().toISOString()
  });

  return {
    ok: true,
    inputPath,
    outputPath,
    stats: index.stats
  };
}

async function handleUploadDocuments(body) {
  if (!Array.isArray(body.files) || body.files.length === 0) {
    throw new Error("No files were provided for upload.");
  }

  const writtenFiles = await writeUploadedDocuments(UPLOAD_ROOT, body.files);
  const documents = await collectDocuments(UPLOAD_ROOT);
  if (documents.length === 0) {
    throw new Error("Uploaded files did not contain any supported documents.");
  }

  const index = buildIndex(documents);
  await writeJson(RUNTIME_INDEX_PATH, index);
  await writeJson(RUNTIME_STATE_PATH, {
    source: "uploads",
    corpusLabel: "Uploaded corpus",
    updatedAt: new Date().toISOString()
  });

  return {
    ok: true,
    uploaded: writtenFiles.map((file) => ({
      name: file.name,
      relativePath: file.relativePath,
      extension: file.extension,
      size: file.size
    })),
    snapshot: await getRuntimeSnapshot()
  };
}

async function handleLoadDemo() {
  const documents = await collectDocuments(DEMO_INPUT_PATH);
  const index = buildIndex(documents);
  await writeJson(RUNTIME_INDEX_PATH, index);
  await writeJson(RUNTIME_STATE_PATH, {
    source: "demo",
    corpusLabel: "Demo corpus",
    updatedAt: new Date().toISOString()
  });

  return {
    ok: true,
    snapshot: await getRuntimeSnapshot()
  };
}

async function handleClearCorpus() {
  const runtimeState = await readOptionalJson(RUNTIME_STATE_PATH);
  await clearStoredDocuments(UPLOAD_ROOT);

  if (runtimeState?.source === "uploads") {
    await rm(RUNTIME_INDEX_PATH, { force: true });
    await rm(RUNTIME_STATE_PATH, { force: true });
  }

  return {
    ok: true,
    snapshot: await getRuntimeSnapshot()
  };
}

async function handleRetrieve(body) {
  const indexPath = await requireRuntimeIndex(body.indexPath);
  const index = await readJson(indexPath);
  const payload = await retrieve(index, body.query, {
    topK: body.topK,
    branchWidth: body.branchWidth,
    maxVisits: body.maxVisits,
    maxDepth: body.maxDepth,
    reasoner: body.reasoner ?? "heuristic"
  });

  return {
    ok: true,
    indexPath,
    payload
  };
}

async function handleAnswer(body) {
  const indexPath = await requireRuntimeIndex(body.indexPath);
  const index = await readJson(indexPath);
  const payload = await answerQuery(index, body.query, {
    topK: body.topK,
    branchWidth: body.branchWidth,
    maxVisits: body.maxVisits,
    maxDepth: body.maxDepth,
    reasoner: body.reasoner ?? "heuristic",
    evidenceLimit: body.evidenceLimit
  });

  return {
    ok: true,
    indexPath,
    payload
  };
}

async function handleEvaluate(body) {
  const indexPath = await requireRuntimeIndex(body.indexPath);
  const benchmarkPath = path.resolve(body.benchmarkPath ?? DEFAULT_BENCHMARK_PATH);
  const payload = await evaluateFromPaths(
    {
      indexPath,
      benchmarkPath
    },
    {
      topK: body.topK,
      branchWidth: body.branchWidth,
      maxVisits: body.maxVisits,
      reasoner: body.reasoner ?? "heuristic"
    }
  );

  return {
    ok: true,
    indexPath,
    benchmarkPath,
    payload
  };
}

async function handleCompare(body) {
  const indexPath = await requireRuntimeIndex(body.indexPath);
  const benchmarkPath = path.resolve(body.benchmarkPath ?? DEFAULT_BENCHMARK_PATH);
  const [index, benchmark] = await Promise.all([readJson(indexPath), readJson(benchmarkPath)]);
  const payload = await compareStrategies(index, benchmark, {
    topK: body.topK,
    branchWidth: body.branchWidth,
    maxVisits: body.maxVisits,
    reasoner: body.reasoner ?? "heuristic"
  });

  return {
    ok: true,
    indexPath,
    benchmarkPath,
    payload
  };
}

async function handleTree(body) {
  const indexPath = await requireRuntimeIndex(body.indexPath);
  const index = await readJson(indexPath);
  return {
    ok: true,
    indexPath,
    payload: inspectTree(index)
  };
}

async function handleStatus() {
  const snapshot = await getRuntimeSnapshot();

  return {
    ok: true,
    defaults: {
      demoInputPath: DEMO_INPUT_PATH,
      uploadRoot: UPLOAD_ROOT,
      indexPath: RUNTIME_INDEX_PATH,
      benchmarkPath: DEFAULT_BENCHMARK_PATH
    },
    supportedExtensions: [...SUPPORTED_EXTENSIONS],
    ...snapshot
  };
}

const routes = {
  "GET /api/status": async () => handleStatus(),
  "POST /api/build-index": async (body) => handleBuildIndex(body),
  "POST /api/upload-documents": async (body) => handleUploadDocuments(body),
  "POST /api/load-demo": async () => handleLoadDemo(),
  "POST /api/clear-corpus": async () => handleClearCorpus(),
  "POST /api/retrieve": async (body) => handleRetrieve(body),
  "POST /api/answer": async (body) => handleAnswer(body),
  "POST /api/evaluate": async (body) => handleEvaluate(body),
  "POST /api/compare": async (body) => handleCompare(body),
  "POST /api/tree": async (body) => handleTree(body)
};

function parseArgs(argv) {
  const args = {};

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      continue;
    }

    const key = token.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) {
      args[key] = true;
      continue;
    }

    args[key] = next;
    index += 1;
  }

  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const port = Number(args.port ?? process.env.PORT ?? 3030);

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
      const routeKey = `${request.method ?? "GET"} ${url.pathname}`;

      if (routes[routeKey]) {
        const body = request.method === "POST" ? await readBody(request) : {};
        const payload = await routes[routeKey](body);
        sendJson(response, 200, payload);
        return;
      }

      if (url.pathname === "/" || url.pathname === "/index.html") {
        await serveStatic(response, path.join(WEB_ROOT, "index.html"));
        return;
      }

      if (url.pathname === "/app.js") {
        await serveStatic(response, path.join(WEB_ROOT, "app.js"));
        return;
      }

      if (url.pathname === "/styles.css") {
        await serveStatic(response, path.join(WEB_ROOT, "styles.css"));
        return;
      }

      sendText(response, 404, "Not found");
    } catch (error) {
      sendJson(response, 500, {
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  });

  server.listen(port, () => {
    console.log(`Mythos Tree RAG server running at http://localhost:${port}`);
  });
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
