import { HttpError } from "./errors.js";

export const QUERY_LIMITS = {
  maxQueryLength: 4000,
  topK: { min: 1, max: 10, defaultValue: 4 },
  branchWidth: { min: 1, max: 6, defaultValue: 3 },
  documentLimit: { min: 1, max: 20, defaultValue: 6 },
  maxVisits: { min: 4, max: 64, defaultValue: 20 },
  maxDepth: { min: 1, max: 10, defaultValue: 8 },
  evidenceLimit: { min: 1, max: 8, defaultValue: 4 }
};

export const RATE_LIMITS = {
  windowMs: 60_000,
  maxRequests: 180
};

export const LLM_LIMITS = {
  timeoutMs: { min: 1000, max: 600_000, defaultValue: 300_000 }
};

function boundedInteger(value, bounds, label) {
  const numeric = Number(value ?? bounds.defaultValue);

  if (!Number.isFinite(numeric)) {
    throw new HttpError(400, `${label} must be a number.`);
  }

  const integerValue = Math.trunc(numeric);
  if (integerValue < bounds.min || integerValue > bounds.max) {
    throw new HttpError(400, `${label} must be between ${bounds.min} and ${bounds.max}.`);
  }

  return integerValue;
}

function normalizeReasoner(value) {
  const normalized = (value ?? "auto").toString().toLowerCase();
  if (normalized !== "auto" && normalized !== "heuristic" && normalized !== "llm") {
    throw new HttpError(400, "reasoner must be 'auto', 'heuristic', or 'llm'.");
  }

  return normalized;
}

const BUILT_IN_LLM_ORIGINS = new Set([
  "https://api.openai.com",
  "https://api.anthropic.com",
  "https://generativelanguage.googleapis.com"
]);

function configuredLlmOrigins() {
  const configured = [process.env.LLM_BASE_URL, process.env.MYTHOS_ALLOWED_LLM_ORIGINS]
    .filter(Boolean)
    .flatMap((value) => String(value).split(","));

  return configured.reduce((origins, value) => {
    try {
      const url = new URL(value.trim());
      if (url.protocol === "https:") {
        origins.add(url.origin);
      }
    } catch {
      // Invalid deployment configuration is ignored instead of weakening request validation.
    }
    return origins;
  }, new Set(BUILT_IN_LLM_ORIGINS));
}

function isLocalOllamaUrl(url) {
  return url.protocol === "http:" && url.port === "11434" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
}

export function validateLlmBaseUrl(value, allowedOrigins = configuredLlmOrigins()) {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new HttpError(400, "LLM baseUrl must be a URL.");
  }

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new HttpError(400, "LLM baseUrl must be a valid absolute URL.");
  }

  if (url.username || url.password || !["http:", "https:"].includes(url.protocol)) {
    throw new HttpError(400, "LLM baseUrl must use HTTP(S) without embedded credentials.");
  }

  if (!isLocalOllamaUrl(url) && !allowedOrigins.has(url.origin)) {
    throw new HttpError(400, "LLM baseUrl is not an approved provider endpoint.");
  }

  const cleanedPath = url.pathname.replace(/\/chat\/completions\/?$/i, "");
  url.pathname = cleanedPath;
  return url.href.replace(/\/+$/, "");
}

function normalizeLlmTimeoutMs(value) {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }

  return boundedInteger(value, LLM_LIMITS.timeoutMs, "llm.timeoutMs");
}

function normalizeLlmOverrides(llm) {
  if (!llm || typeof llm !== "object") {
    return undefined;
  }

  return {
    apiKey: typeof llm.apiKey === "string" ? llm.apiKey : undefined,
    baseUrl: validateLlmBaseUrl(llm.baseUrl),
    model: typeof llm.model === "string" ? llm.model : undefined,
    timeoutMs: normalizeLlmTimeoutMs(llm.timeoutMs)
  };
}

export function requireNonEmptyQuery(value) {
  if (typeof value !== "string") {
    throw new HttpError(400, "query must be a string.");
  }

  const query = value.trim();
  if (!query) {
    throw new HttpError(400, "query is required.");
  }

  if (query.length > QUERY_LIMITS.maxQueryLength) {
    throw new HttpError(400, `query must be at most ${QUERY_LIMITS.maxQueryLength} characters.`);
  }

  return query;
}

export function normalizeRetrieveRequest(body = {}) {
  return {
    query: requireNonEmptyQuery(body.query),
    topK: boundedInteger(body.topK, QUERY_LIMITS.topK, "topK"),
    branchWidth: boundedInteger(body.branchWidth, QUERY_LIMITS.branchWidth, "branchWidth"),
    documentLimit: boundedInteger(body.documentLimit, QUERY_LIMITS.documentLimit, "documentLimit"),
    maxVisits: boundedInteger(body.maxVisits, QUERY_LIMITS.maxVisits, "maxVisits"),
    maxDepth: boundedInteger(body.maxDepth, QUERY_LIMITS.maxDepth, "maxDepth"),
    reasoner: normalizeReasoner(body.reasoner),
    llm: normalizeLlmOverrides(body.llm)
  };
}

export function normalizeAnswerRequest(body = {}) {
  const retrievalOptions = normalizeRetrieveRequest(body);

  return {
    ...retrievalOptions,
    evidenceLimit: boundedInteger(body.evidenceLimit, QUERY_LIMITS.evidenceLimit, "evidenceLimit")
  };
}

export function normalizeBenchmarkRequest(body = {}) {
  return {
    topK: boundedInteger(body.topK, QUERY_LIMITS.topK, "topK"),
    branchWidth: boundedInteger(body.branchWidth, QUERY_LIMITS.branchWidth, "branchWidth"),
    documentLimit: boundedInteger(body.documentLimit, QUERY_LIMITS.documentLimit, "documentLimit"),
    maxVisits: boundedInteger(body.maxVisits, QUERY_LIMITS.maxVisits, "maxVisits"),
    reasoner: normalizeReasoner(body.reasoner)
  };
}

export class FixedWindowRateLimiter {
  constructor({ windowMs = RATE_LIMITS.windowMs, maxRequests = RATE_LIMITS.maxRequests } = {}) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
    this.entries = new Map();
    this.lastSweepAt = 0;
  }

  consume(key, now = Date.now()) {
    this.sweep(now);

    const safeKey = key || "unknown";
    const current = this.entries.get(safeKey);

    if (!current || now - current.windowStart >= this.windowMs) {
      this.entries.set(safeKey, {
        windowStart: now,
        count: 1
      });
      return;
    }

    if (current.count >= this.maxRequests) {
      throw new HttpError(429, "Too many requests. Please retry in about a minute.");
    }

    current.count += 1;
  }

  sweep(now = Date.now()) {
    if (now - this.lastSweepAt < this.windowMs) {
      return;
    }

    for (const [key, entry] of this.entries.entries()) {
      if (now - entry.windowStart >= this.windowMs) {
        this.entries.delete(key);
      }
    }

    this.lastSweepAt = now;
  }
}

export function resolveClientKey(request) {
  const forwarded = request.headers["x-forwarded-for"];
  if (process.env.TRUST_PROXY === "true" && typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }

  return request.socket?.remoteAddress ?? "unknown";
}
