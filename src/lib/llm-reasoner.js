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
  if (status === 401 || status === 403) {
    return `LLM authentication failed (${status}). Check your LLM_API_KEY.`;
  }
  if (status === 429) {
    return `LLM rate limit exceeded (429). Wait a moment and retry, or switch to a higher-quota plan.`;
  }
  if (status === 404) {
    return `LLM model endpoint not found (404). Check LLM_BASE_URL and LLM_MODEL.`;
  }
  if (status >= 500) {
    return `LLM service error (${status}). The provider may be experiencing issues.`;
  }
  return `LLM request failed with ${status}: ${body}`;
}

async function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434/v1";
const DEFAULT_OLLAMA_MODEL = "qwen3:4b";
const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";

function trimTrailingSlash(value) {
  return value.replace(/\/+$/, "");
}

function isLocalOllamaBaseUrl(baseUrl) {
  try {
    const url = new URL(baseUrl);
    return url.port === "11434" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

export function resolveLlmRuntimeConfig(overrides = {}) {
  const apiKey = overrides.apiKey ?? process.env.LLM_API_KEY ?? "";
  const explicitBaseUrl = overrides.baseUrl ?? process.env.LLM_BASE_URL ?? process.env.OLLAMA_BASE_URL ?? "";
  const configuredBaseUrl = explicitBaseUrl || (apiKey ? DEFAULT_OPENAI_BASE_URL : DEFAULT_OLLAMA_BASE_URL);
  const baseUrl = trimTrailingSlash(configuredBaseUrl);
  const usesLocalOllama = isLocalOllamaBaseUrl(baseUrl);
  const model =
    overrides.model ??
    process.env.LLM_MODEL ??
    process.env.OLLAMA_MODEL ??
    (usesLocalOllama ? DEFAULT_OLLAMA_MODEL : "gpt-4.1-mini");
  const timeoutMs = Number(overrides.timeoutMs ?? process.env.LLM_TIMEOUT_MS ?? 45000);
  const provider = usesLocalOllama ? "ollama" : "openai-compatible";
  const requiresApiKey = !usesLocalOllama;
  const configured = usesLocalOllama ? Boolean(explicitBaseUrl) : Boolean(apiKey);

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
    this.maxRetries = Number(options.maxRetries ?? 3);
    this.metering = { totalCalls: 0, totalTokens: 0, totalLatencyMs: 0, errors: 0 };
  }

  async chat({ system, user, temperature = 0.1, maxTokens = 1600 }) {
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
        const response = await fetch(`${this.baseUrl}/chat/completions`, {
          method: "POST",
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
  if (!runtime.configured) {
    return {
      ...runtime,
      available: false,
      status: "not-configured"
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.min(runtime.timeoutMs, 2500));
  try {
    const response = await fetch(`${runtime.baseUrl}/models`, {
      headers: runtime.apiKey ? { authorization: `Bearer ${runtime.apiKey}` } : {},
      signal: controller.signal
    });
    return {
      ...runtime,
      available: response.ok,
      status: response.ok ? "available" : `http-${response.status}`
    };
  } catch {
    return {
      ...runtime,
      available: false,
      status: "unreachable"
    };
  } finally {
    clearTimeout(timeout);
  }
}
