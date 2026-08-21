function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]+?)```/i);
  if (fenced) {
    return JSON.parse(fenced[1]);
  }

  const objectStart = text.indexOf("{");
  const objectEnd = text.lastIndexOf("}");
  if (objectStart !== -1 && objectEnd > objectStart) {
    return JSON.parse(text.slice(objectStart, objectEnd + 1));
  }

  return JSON.parse(text);
}

function classifyHttpError(status, body) {
  const detail = body ? ` Details: ${body}` : "";
  if (status === 401 || status === 403) {
    return `LLM authentication failed (${status}).${detail || " Check your LLM_API_KEY."}`;
  }
  if (status === 429) {
    return `LLM rate limit exceeded (429).${detail || " Wait a moment and retry, or switch to a higher-quota plan."}`;
  }
  if (status === 404) {
    return `LLM model endpoint not found (404).${detail || " Check LLM_BASE_URL and LLM_MODEL."}`;
  }
  if (status >= 500) {
    return `LLM service error (${status}).${detail || " The provider may be experiencing issues."}`;
  }
  return `LLM request failed with ${status}:${detail}`;
}

async function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1";
const DEFAULT_OLLAMA_MODEL = "llama3";

function trimTrailingSlash(value) {
  return value.replace(/\/+$/, "");
}

export function normalizeBaseUrl(inputUrl) {
  if (!inputUrl || typeof inputUrl !== "string") {
    return "";
  }

  let url = inputUrl.trim();
  url = trimTrailingSlash(url);
  url = url.replace(/\/chat\/completions\/?$/i, "");
  url = trimTrailingSlash(url);

  if (url.includes("://localhost:")) {
    url = url.replace("://localhost:", "://127.0.0.1:");
  } else if (url.includes("://localhost/")) {
    url = url.replace("://localhost/", "://127.0.0.1/");
  } else if (url === "http://localhost") {
    url = "http://127.0.0.1";
  }

  return url;
}

function isLocalOllamaBaseUrl(baseUrl) {
  try {
    const url = new URL(baseUrl);
    return url.port === "11434" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

export function selectBestModel(models) {
  if (!models || models.length === 0) return null;

  // Filter out embedding models
  const chatModels = models.filter((name) => {
    const lower = name.toLowerCase();
    return !lower.includes("embed") && !lower.includes("mxbai") && !lower.includes("bge") && !lower.includes("minilm");
  });

  if (chatModels.length === 0) {
    return models[0];
  }

  // Prioritize good chat/reasoning models
  const priorities = ["llama3", "llama", "gemma", "qwen", "mistral", "phi3", "phi", "deepseek"];
  for (const prio of priorities) {
    const found = chatModels.find((name) => name.toLowerCase().includes(prio));
    if (found) {
      return found;
    }
  }

  return chatModels[0];
}

let _cachedOllamaModel = null;
let _availableModels = [];
let _detectionPromise = null;

export async function detectOllamaModel(baseUrl = DEFAULT_OLLAMA_BASE_URL) {
  const url = normalizeBaseUrl(baseUrl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(`${url}/models`, { signal: controller.signal });
    if (response.ok) {
      const body = await response.json();
      const models = (Array.isArray(body.data) ? body.data.map((m) => m.id) : []).filter(Boolean);
      if (models.length > 0) {
        _availableModels = models;
        _cachedOllamaModel = selectBestModel(models);
        return _cachedOllamaModel;
      }
    }
  } catch {
    // Ignore and try native next
  } finally {
    clearTimeout(timeout);
  }

  // Try native api tags
  try {
    const parsedUrl = new URL(url);
    const nativeUrl = `${parsedUrl.protocol}//${parsedUrl.host}/api/tags`;
    const controller2 = new AbortController();
    const timeout2 = setTimeout(() => controller2.abort(), 3000);
    const response = await fetch(nativeUrl, { signal: controller2.signal });
    if (response.ok) {
      const body = await response.json();
      if (body && Array.isArray(body.models)) {
        const models = body.models.map((m) => m.name).filter(Boolean);
        if (models.length > 0) {
          _availableModels = models;
          _cachedOllamaModel = selectBestModel(models);
          return _cachedOllamaModel;
        }
      }
    }
    clearTimeout(timeout2);
  } catch {
    // Ignore
  }

  return null;
}

// Start auto-detection immediately at startup
_detectionPromise = detectOllamaModel()
  .then((model) => {
    if (model) {
      console.log(`[LLM Startup] Detected local Ollama model: ${model}. Active models: ${_availableModels.join(", ")}`);
    } else {
      console.log(`[LLM Startup] No local Ollama models detected. Make sure Ollama is running and has models installed.`);
    }
    return model;
  })
  .catch((err) => {
    console.log(`[LLM Startup] Warning: Local model detection encountered an error: ${err.message}`);
    return null;
  });

export function resolveLlmRuntimeConfig(overrides = {}) {
  function inferProvider(baseUrl) {
    try {
      const hostname = new URL(baseUrl).hostname.toLowerCase();
      if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") return "ollama";
      if (hostname === "api.openai.com") return "openai";
      if (hostname === "api.anthropic.com") return "anthropic";
      if (hostname === "generativelanguage.googleapis.com") return "gemini";
    } catch {
      // The request validator returns clearer endpoint errors for user-supplied URLs.
    }
    return "compatible";
  }

  const apiKey = overrides.apiKey ?? process.env.LLM_API_KEY ?? "";
  const explicitBaseUrl = overrides.baseUrl ?? process.env.LLM_BASE_URL ?? process.env.OLLAMA_BASE_URL ?? "";
  const configuredBaseUrl = explicitBaseUrl || DEFAULT_OLLAMA_BASE_URL;
  const baseUrl = normalizeBaseUrl(configuredBaseUrl);
  const model =
    overrides.model ??
    process.env.LLM_MODEL ??
    process.env.OLLAMA_MODEL ??
    _cachedOllamaModel ??
    DEFAULT_OLLAMA_MODEL;
  const timeoutMs = Number(overrides.timeoutMs ?? process.env.LLM_TIMEOUT_MS ?? 300000);
  const provider = inferProvider(baseUrl);
  const requiresApiKey = provider !== "ollama";
  const configured = Boolean(model) && (!requiresApiKey || Boolean(apiKey));

  return {
    apiKey,
    baseUrl,
    model,
    timeoutMs,
    provider,
    requiresApiKey,
    configured
  };
}

export class OpenAICompatibleClient {
  constructor(options = {}) {
    const runtime = resolveLlmRuntimeConfig(options);
    if (!runtime.configured) {
      throw new Error("LLM mode is not configured. Set LLM_BASE_URL and LLM_MODEL, plus LLM_API_KEY for remote endpoints.");
    }

    Object.assign(this, runtime);
    this.maxRetries = Number(options.maxRetries ?? (runtime.provider === "ollama" ? 1 : 3));
    this.metering = { totalCalls: 0, totalTokens: 0, totalLatencyMs: 0, errors: 0 };
  }

  async chat({ system, user, temperature = 0.1, maxTokens = this.provider === "ollama" ? 800 : 1600 }) {
    let lastError = null;

    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      if (attempt > 0) {
        const backoffMs = Math.min(1000 * 2 ** (attempt - 1), 8000);
        await sleepMs(backoffMs + Math.random() * 200);
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
      const startedAt = Date.now();

      try {
        const endpoint = `${this.baseUrl}/chat/completions`;
        const response = await fetch(endpoint, {
          method: "POST",
          redirect: "error",
          headers: {
            "content-type": "application/json",
            ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {})
          },
          signal: controller.signal,
          body: JSON.stringify({
            model: this.model,
            temperature,
            max_tokens: maxTokens,
            messages: [
              {
                role: "system",
                content: system
              },
              {
                role: "user",
                content: user
              }
            ]
          })
        });

        const latencyMs = Date.now() - startedAt;

        if (!response.ok) {
          const body = (await response.text()).slice(0, 800);
          const errorMessage = classifyHttpError(response.status, body);

          if (response.status === 429 || response.status >= 500) {
            lastError = new Error(errorMessage);
            this.metering.errors += 1;
            continue;
          }

          throw new Error(errorMessage);
        }

        const body = await response.json();
        const content = body.choices?.[0]?.message?.content;
        if (typeof content !== "string" || !content.trim()) {
          throw new Error("LLM response did not contain message content.");
        }

        const usage = body.usage ?? {};
        this.metering.totalCalls += 1;
        this.metering.totalTokens += (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0);
        this.metering.totalLatencyMs += latencyMs;

        return content.trim();
      } catch (error) {
        if (error?.name === "AbortError") {
          lastError = new Error(`LLM request timed out after ${this.timeoutMs} ms.`);
          this.metering.errors += 1;
          continue;
        }

        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }

    this.metering.errors += 1;
    throw lastError ?? new Error(`LLM request failed after ${this.maxRetries} retries.`);
  }

  async json(options) {
    const raw = await this.chat(options);
    try {
      return extractJson(raw);
    } catch {
      throw new Error(`LLM returned invalid JSON. Raw response: ${raw.slice(0, 300)}`);
    }
  }

  getMetering() {
    return { ...this.metering };
  }
}

export class OpenAICompatibleReasoner {
  constructor(options = {}) {
    this.client = new OpenAICompatibleClient(options);
    this.provider = this.client.provider;
    this.model = this.client.model;
  }

  async rankChildren({ query, analysis, parent, candidates, limit }) {
    const parsed = await this.client.json({
      system:
        "You perform vectorless retrieval by reasoning over a hierarchical document index. Select branches that can contain evidence answering the query, not branches that merely share vocabulary. Return only valid JSON.",
      user: JSON.stringify(
        {
          task: "Choose and rank the child nodes to inspect next.",
          query,
          queryIntent: {
            intents: analysis?.intents ?? [],
            answerType: analysis?.answerType ?? "fact"
          },
          parent: {
            id: parent.id,
            title: parent.title,
            summary: parent.summary,
            breadcrumb: parent.breadcrumb
          },
          limit,
          candidates: candidates.map((candidate) => ({
            id: candidate.id,
            title: candidate.title,
            summary: candidate.summary,
            keywords: candidate.keywords,
            breadcrumb: candidate.breadcrumb,
            childCount: candidate.children.length,
            pages: [candidate.pageStart, candidate.pageEnd]
          })),
          responseShape: {
            rationale: "short string",
            selected: [
              {
                id: "candidate id",
                score: 0.9,
                reason: "short evidence-oriented reason"
              }
            ]
          }
        },
        null,
        2
      ),
      maxTokens: 1200
    });
    const candidateIds = new Set(candidates.map((candidate) => candidate.id));
    const selected = Array.isArray(parsed.selected) ? parsed.selected : [];

    return {
      strategy: "llm",
      rationale: parsed.rationale ?? "The model selected the branches most likely to contain answer evidence.",
      selected: selected
        .filter((entry) => typeof entry.id === "string" && candidateIds.has(entry.id))
        .slice(0, limit)
        .map((entry) => ({
          id: entry.id,
          score: Math.max(0, Math.min(1, Number.isFinite(Number(entry.score)) ? Number(entry.score) : 0.5)),
          reason: entry.reason ?? "Selected by the reasoning model."
        }))
    };
  }
}

export async function checkLlmAvailability(options = {}) {
  const runtime = resolveLlmRuntimeConfig(options);
  if (_detectionPromise) {
    try {
      await _detectionPromise;
    } catch {
      // Ignore
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.min(runtime.timeoutMs, 8000));
  try {
    const response = await fetch(`${runtime.baseUrl}/models`, {
      redirect: "error",
      headers: runtime.apiKey ? { authorization: `Bearer ${runtime.apiKey}` } : {},
      signal: controller.signal
    });
    let models = [];
    if (response.ok) {
      try {
        const body = await response.json();
        models = (Array.isArray(body.data) ? body.data.map((m) => m.id) : Array.isArray(body) ? body.map((m) => m.id ?? m) : []).filter(Boolean);
      } catch {
        // Ignore
      }
    } else {
      // Try native api tags
      try {
        const parsedUrl = new URL(runtime.baseUrl);
        const nativeUrl = `${parsedUrl.protocol}//${parsedUrl.host}/api/tags`;
        const controller2 = new AbortController();
        const timeout2 = setTimeout(() => controller2.abort(), 3000);
        const nativeResponse = await fetch(nativeUrl, { signal: controller2.signal });
        if (nativeResponse.ok) {
          const body = await nativeResponse.json();
          if (body && Array.isArray(body.models)) {
            models = body.models.map((m) => m.name).filter(Boolean);
          }
        }
        clearTimeout(timeout2);
      } catch {
        // Ignore
      }
    }

    let resolvedModel = runtime.model;
    if (models.length > 0) {
      _availableModels = models;
      if (!models.includes(runtime.model)) {
        const modelBase = runtime.model.split(":")[0];
        const match = models.find((m) => m === runtime.model || m.startsWith(modelBase));
        resolvedModel = match || models[0];
      }
      _cachedOllamaModel = resolvedModel;
    }

    const available = response.ok || models.length > 0 || (runtime.requiresApiKey && Boolean(runtime.apiKey));
    return {
      ...runtime,
      model: resolvedModel,
      available,
      status: available ? "available" : `http-${response.status}`,
      models
    };
  } catch (error) {
    // If connection failed, check native tags as fallback
    try {
      const parsedUrl = new URL(runtime.baseUrl);
      const nativeUrl = `${parsedUrl.protocol}//${parsedUrl.host}/api/tags`;
      const controller2 = new AbortController();
      const timeout2 = setTimeout(() => controller2.abort(), 3000);
      const response = await fetch(nativeUrl, { signal: controller2.signal });
      let models = [];
      if (response.ok) {
        const body = await response.json();
        if (body && Array.isArray(body.models)) {
          models = body.models.map((m) => m.name).filter(Boolean);
        }
      }
      clearTimeout(timeout2);
      if (models.length > 0) {
        _availableModels = models;
        let resolvedModel = runtime.model;
        if (!models.includes(runtime.model)) {
          const modelBase = runtime.model.split(":")[0];
          const match = models.find((m) => m === runtime.model || m.startsWith(modelBase));
          resolvedModel = match || models[0];
        }
        _cachedOllamaModel = resolvedModel;
        return {
          ...runtime,
          model: resolvedModel,
          available: true,
          status: "available",
          models
        };
      }
    } catch {
      // Ignore
    }

    return {
      ...runtime,
      available: Boolean(runtime.apiKey),
      status: runtime.apiKey ? "available" : "unreachable",
      models: []
    };
  } finally {
    clearTimeout(timeout);
  }
}
