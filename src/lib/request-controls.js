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
    llm: body.llm && typeof body.llm === "object" ? {
      apiKey: typeof body.llm.apiKey === "string" ? body.llm.apiKey : undefined,
      baseUrl: typeof body.llm.baseUrl === "string" ? body.llm.baseUrl : undefined,
      model: typeof body.llm.model === "string" ? body.llm.model : undefined,
      timeoutMs: typeof body.llm.timeoutMs === "number" ? body.llm.timeoutMs : undefined
    } : undefined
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
