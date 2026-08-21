#!/usr/bin/env node

import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { access, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspectTree } from "./lib/baseline.js";
import { collectDocuments, collectDocumentsWithDiagnostics, readJson, writeJson } from "./lib/fs-documents.js";
import { buildReasoningIndex } from "./lib/index-enricher.js";
import { retrieve } from "./lib/retriever.js";
import { answerQuery } from "./lib/answerer.js";
import { compareStrategies, evaluateFromPaths } from "./lib/evaluator.js";
import { SUPPORTED_EXTENSIONS } from "./lib/document-parsers.js";
import { UPLOAD_LIMITS, clearStoredDocuments, listStoredFiles, writeUploadedDocuments } from "./lib/corpus-store.js";
import { HttpError, assertPathWithin } from "./lib/errors.js";
import { checkLlmAvailability } from "./lib/llm-reasoner.js";
import {
  FixedWindowRateLimiter,
  QUERY_LIMITS,
  RATE_LIMITS,
  normalizeAnswerRequest,
  normalizeBenchmarkRequest,
  normalizeRetrieveRequest,
  resolveClientKey
} from "./lib/request-controls.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.join(__dirname, "web");
const VAR_ROOT = path.resolve("./var");
const RUNTIME_INDEX_PATH = path.join(VAR_ROOT, "runtime-index.json");
const RUNTIME_STATE_PATH = path.join(VAR_ROOT, "runtime-state.json");
const DEMO_INPUT_PATH = path.resolve("./examples");
const UPLOAD_ROOT = path.resolve("./uploads/corpus");
const DEFAULT_BENCHMARK_PATH = path.resolve("./benchmarks/public-proof-benchmark.json");
const WORKSPACE_ROOT = path.resolve(".");
const MAX_PAYLOAD_SIZE = Math.ceil((UPLOAD_LIMITS.maxTotalSizeBytes * 4) / 3) + 1024 * 1024;
const API_KEY = process.env.MYTHOS_API_KEY ?? "";
const CORS_ORIGIN = process.env.MYTHOS_CORS_ORIGIN ?? "*";
const apiRateLimiter = new FixedWindowRateLimiter({
  windowMs: RATE_LIMITS.windowMs,
  maxRequests: RATE_LIMITS.maxRequests
});
let corpusWriteQueue = Promise.resolve();
let llmHealthCache = null;

const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "application/javascript; charset=utf-8"],
  [".mjs", "application/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".ico", "image/x-icon"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".txt", "text/plain; charset=utf-8"]
]);

function runCorpusWrite(operation) {
  const next = corpusWriteQueue.then(operation, operation);
  corpusWriteQueue = next.catch(() => {});
  return next;
}

function normalizeIndexMode(value) {
  const mode = String(value ?? "auto").toLowerCase();
  if (!["auto", "extractive", "llm"].includes(mode)) {
    throw new HttpError(400, "indexMode must be 'auto', 'extractive', or 'llm'.");
  }
  return mode;
}

function bearerTokenMatches(received, expected) {
  const digest = (value) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(received), digest(expected));
}

function requireApiAccess(request, pathname) {
  if (!API_KEY || pathname === "/api/health") {
    return;
  }

  const authorization = String(request.headers.authorization ?? "");
  if (!bearerTokenMatches(authorization, `Bearer ${API_KEY}`)) {
    throw new HttpError(401, "A valid API bearer token is required.");
  }
}

async function getLlmHealth() {
  const now = Date.now();
  if (llmHealthCache && now - llmHealthCache.checkedAt < 15000) {
    return llmHealthCache.value;
  }

  const value = await checkLlmAvailability();
  llmHealthCache = {
    checkedAt: now,
    value
  };
  return value;
}

async function getResolvedLlmOverrides() {
  const health = await getLlmHealth();
  if (!health.available) {
    return undefined;
  }
  return {
    baseUrl: health.baseUrl,
    model: health.model,
    apiKey: health.apiKey || undefined,
    timeoutMs: health.timeoutMs
  };
}

function commonHeaders(contentType, options = {}) {
  const headers = {
    "content-type": contentType,
    "cache-control": options.cacheControl ?? "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-origin",
    "access-control-allow-origin": CORS_ORIGIN,
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type,authorization",
    "vary": "Origin"
  };

  headers["content-security-policy"] = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'"
  ].join("; ");

  return headers;
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, commonHeaders("application/json; charset=utf-8"));
  response.end(`${JSON.stringify(payload, null, 2)}\n`);
}

function sendText(response, statusCode, body, contentType = "text/plain; charset=utf-8", options = {}) {
  response.writeHead(statusCode, commonHeaders(contentType, options));
  response.end(body);
}

function sendNoContent(response) {
  response.writeHead(204, commonHeaders("text/plain; charset=utf-8"));
  response.end();
}

async function readBody(request) {
  const contentType = String(request.headers["content-type"] ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    throw new HttpError(415, "Requests must use 'content-type: application/json'.");
  }

  const chunks = [];
  let totalLength = 0;

  for await (const chunk of request) {
    totalLength += chunk.length;
    if (totalLength > MAX_PAYLOAD_SIZE) {
      throw new HttpError(413, `Payload too large. Maximum allowed body size is ${MAX_PAYLOAD_SIZE} bytes.`);
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {};
  }

  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Request body must be valid JSON.");
  }
}

function resolvePathWithin(rootPath, candidatePath, label) {
  const resolved = path.resolve(candidatePath);
  assertPathWithin(rootPath, resolved, label);
  return resolved;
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

    throw error;
  }
}

async function requireRuntimeIndex(indexPath) {
  const resolved = resolvePathWithin(WORKSPACE_ROOT, indexPath ?? RUNTIME_INDEX_PATH, "indexPath");
  if (!(await fileExists(resolved))) {
    throw new HttpError(404, "No active runtime index. Upload documents or load the demo corpus first.");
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
      enrichment: runtimeIndex?.enrichment ?? null,
      warnings: (runtimeIndex?.documents ?? []).flatMap((document) =>
        (document.metadata?.warnings ?? []).map((warning) => ({
          sourcePath: document.sourcePath,
          warning
        }))
      ),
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

function decodeUrlPathname(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, "Request path is not valid URI encoding.");
  }
}

function staticFilePathFor(pathname) {
  const decodedPath = decodeUrlPathname(pathname);
  if (decodedPath.includes("\0")) {
    throw new HttpError(400, "Request path is invalid.");
  }

  const relativePath = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  const resolvedPath = path.resolve(WEB_ROOT, relativePath);
  assertPathWithin(WEB_ROOT, resolvedPath, "static path");
  return resolvedPath;
}

async function serveStatic(response, pathname) {
  try {
    const filePath = staticFilePathFor(pathname);
    const stats = await stat(filePath);
    if (!stats.isFile()) {
      sendText(response, 404, "Not found");
      return;
    }

    const body = await readFile(filePath);
    const extension = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES.get(extension) ?? "application/octet-stream";
    sendText(response, 200, body, contentType, {
      cacheControl: extension === ".html" ? "no-store" : "public, max-age=300"
    });
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }
    sendText(response, 404, "Not found");
  }
}

async function handleBuildIndex(body) {
  const inputPath = body.inputPath ? resolvePathWithin(WORKSPACE_ROOT, body.inputPath, "inputPath") : DEMO_INPUT_PATH;
  const outputPath = body.outputPath ? resolvePathWithin(VAR_ROOT, body.outputPath, "outputPath") : RUNTIME_INDEX_PATH;

  const documents = await collectDocuments(inputPath);
  if (documents.length === 0) {
    throw new HttpError(422, "No supported documents were found in the selected input.");
  }
  const index = await buildReasoningIndex(documents, {
    mode: normalizeIndexMode(body.indexMode)
  });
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
  if (!body || !Array.isArray(body.files) || body.files.length === 0) {
    throw new HttpError(400, "No files were provided for upload.");
  }

  const writtenFiles = await writeUploadedDocuments(UPLOAD_ROOT, body.files);
  const { documents, failures } = await collectDocumentsWithDiagnostics(UPLOAD_ROOT);
  if (documents.length === 0) {
    const firstFailure = failures[0];
    const detail = firstFailure ? ` First parser error: ${firstFailure.path} (${firstFailure.error}).` : "";
    throw new HttpError(422, `Uploaded files did not contain any readable supported documents.${detail}`);
  }

  const index = await buildReasoningIndex(documents, {
    mode: normalizeIndexMode(body.indexMode)
  });
  await writeJson(RUNTIME_INDEX_PATH, index);
  await writeJson(RUNTIME_STATE_PATH, {
    source: "uploads",
    corpusLabel: "Uploaded corpus",
    updatedAt: new Date().toISOString()
  });

  const response = {
    ok: true,
    uploaded: writtenFiles.map((file) => ({
      name: file.name,
      relativePath: file.relativePath,
      extension: file.extension,
      size: file.size
    })),
    snapshot: await getRuntimeSnapshot()
  };

  if (failures.length > 0) {
    response.warnings = {
      skippedCount: failures.length,
      skippedFiles: failures.slice(0, 10)
    };
  }

  return response;
}

async function handleLoadDemo() {
  const documents = await collectDocuments(DEMO_INPUT_PATH);
  if (documents.length === 0) {
    throw new HttpError(500, "Demo corpus is empty or unreadable.");
  }
  const index = await buildReasoningIndex(documents, {
    mode: "auto"
  });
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
  const options = normalizeRetrieveRequest(body);
  if (!options.llm) {
    options.llm = await getResolvedLlmOverrides();
  }
  const index = await readJson(indexPath);
  const payload = await retrieve(index, options.query, options);

  return {
    ok: true,
    indexPath,
    payload
  };
}

async function handleAnswer(body) {
  const indexPath = await requireRuntimeIndex(body.indexPath);
  const options = normalizeAnswerRequest(body);
  if (!options.llm) {
    options.llm = await getResolvedLlmOverrides();
  }
  const index = await readJson(indexPath);
  const payload = await answerQuery(index, options.query, options);

  return {
    ok: true,
    indexPath,
    payload
  };
}

async function handleEvaluate(body) {
  const indexPath = await requireRuntimeIndex(body.indexPath);
  const benchmarkPath = resolvePathWithin(WORKSPACE_ROOT, body.benchmarkPath ?? DEFAULT_BENCHMARK_PATH, "benchmarkPath");
  const options = normalizeBenchmarkRequest(body);
  const payload = await evaluateFromPaths(
    {
      indexPath,
      benchmarkPath
    },
    options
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
  const benchmarkPath = resolvePathWithin(WORKSPACE_ROOT, body.benchmarkPath ?? DEFAULT_BENCHMARK_PATH, "benchmarkPath");
  const options = normalizeBenchmarkRequest(body);
  const [index, benchmark] = await Promise.all([readJson(indexPath), readJson(benchmarkPath)]);
  const payload = await compareStrategies(index, benchmark, options);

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
  const llmRuntime = await getLlmHealth();

  return {
    ok: true,
    defaults: {
      demoInputPath: DEMO_INPUT_PATH,
      uploadRoot: UPLOAD_ROOT,
      indexPath: RUNTIME_INDEX_PATH,
      benchmarkPath: DEFAULT_BENCHMARK_PATH
    },
    limits: {
      body: {
        maxPayloadSizeBytes: MAX_PAYLOAD_SIZE
      },
      upload: UPLOAD_LIMITS,
      query: QUERY_LIMITS,
      apiRate: RATE_LIMITS
    },
    features: {
      llmConfigured: llmRuntime.configured,
      llmAvailable: llmRuntime.available,
      llmStatus: llmRuntime.status,
      llmProvider: llmRuntime.provider,
      llmModel: llmRuntime.model,
      llmBaseUrl: llmRuntime.baseUrl,
      llmRequiresApiKey: llmRuntime.requiresApiKey,
      llmModels: llmRuntime.models ?? []
    },
    security: {
      apiKeyRequired: Boolean(API_KEY)
    },
    supportedExtensions: [...SUPPORTED_EXTENSIONS],
    ...snapshot
  };
}

async function handleHealth() {
  const startedAt = process.hrtime.bigint();
  return {
    ok: true,
    uptimeSeconds: Number(process.uptime().toFixed(3)),
    responseTimeMs: Number((Number(process.hrtime.bigint() - startedAt) / 1_000_000).toFixed(3)),
    timestamp: new Date().toISOString()
  };
}

const routes = {
  "GET /api/health": async () => handleHealth(),
  "GET /api/status": async () => handleStatus(),
  "POST /api/build-index": async (body) => runCorpusWrite(() => handleBuildIndex(body)),
  "POST /api/upload-documents": async (body) => runCorpusWrite(() => handleUploadDocuments(body)),
  "POST /api/load-demo": async () => runCorpusWrite(() => handleLoadDemo()),
  "POST /api/clear-corpus": async () => runCorpusWrite(() => handleClearCorpus()),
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
    const startedAt = process.hrtime.bigint();
    response.on("finish", () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
      console.log(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          method: request.method ?? "GET",
          path: request.url ?? "/",
          statusCode: response.statusCode,
          durationMs: Number(durationMs.toFixed(2)),
          remoteAddress: request.socket?.remoteAddress ?? null
        })
      );
    });

    try {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
      const routeKey = `${request.method ?? "GET"} ${url.pathname}`;

      if (request.method === "OPTIONS") {
        sendNoContent(response);
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        requireApiAccess(request, url.pathname);
        apiRateLimiter.consume(resolveClientKey(request));
      }

      if (routes[routeKey]) {
        const body = request.method === "POST" ? await readBody(request) : {};
        const payload = await routes[routeKey](body);
        sendJson(response, 200, payload);
        return;
      }

      if (!url.pathname.startsWith("/api/")) {
        await serveStatic(response, url.pathname);
        return;
      }

      sendText(response, 404, "Not found");
    } catch (error) {
      const statusCode =
        error instanceof HttpError
          ? error.statusCode
          : error && typeof error === "object" && "code" in error && error.code === "ENOENT"
            ? 404
            : 500;

      if (statusCode >= 500) {
        console.error(`[${new Date().toISOString()}] ${request.method ?? "GET"} ${request.url ?? "/"} failed`);
        console.error(error instanceof Error ? error.stack ?? error.message : String(error));
      }

      const productionMessage = statusCode >= 500 && process.env.NODE_ENV === "production" ? "Internal server error." : null;
      sendJson(response, statusCode, {
        ok: false,
        error: productionMessage ?? (error instanceof Error ? error.message : String(error)),
        statusCode
      });
    }
  });

  server.listen(port, () => {
    console.log(`Mythos Tree RAG server running at http://localhost:${port}`);
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) {
      return;
    }

    shuttingDown = true;
    console.log(`Received ${signal}; closing Mythos Tree RAG server.`);
    server.close((error) => {
      if (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
