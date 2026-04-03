function extractJson(text) {
  const fenced = text.match(/```json\s*([\s\S]+?)```/i);
  if (fenced) {
    return JSON.parse(fenced[1]);
  }

  const inline = text.match(/\{[\s\S]+\}$/);
  if (inline) {
    return JSON.parse(inline[0]);
  }

  return JSON.parse(text);
}

export class OpenAICompatibleReasoner {
  constructor({
    apiKey = process.env.LLM_API_KEY,
    baseUrl = process.env.LLM_BASE_URL ?? "https://api.openai.com/v1",
    model = process.env.LLM_MODEL ?? "gpt-4.1-mini",
    timeoutMs = 30000
  } = {}) {
    if (!apiKey) {
      throw new Error("LLM_API_KEY is required for llm reasoning mode.");
    }

    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.model = model;
    this.timeoutMs = timeoutMs;
  }

  async rankChildren({ query, analysis, parent, candidates, limit }) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.model,
          temperature: 0.1,
          messages: [
            {
              role: "system",
              content:
                "You are a retrieval reasoner performing top-down tree search over long professional documents. Choose the branches most relevant to the user query. Prefer true relevance over topical resemblance. Return strict JSON."
            },
            {
              role: "user",
              content: JSON.stringify(
                {
                  task: "Rank the child nodes that should be expanded next.",
                  query,
                  queryAnalysis: analysis
                    ? {
                        intents: analysis.intents,
                        answerType: analysis.answerType,
                        terms: analysis.terms,
                        phrases: analysis.phrases
                      }
                    : undefined,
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
                    childCount: candidate.children.length
                  })),
                  responseShape: {
                    rationale: "string",
                    selected: [
                      {
                        id: "candidate id",
                        score: "0 to 1",
                        reason: "why this branch matters"
                      }
                    ]
                  }
                },
                null,
                2
              )
            }
          ]
        })
      });

      if (!response.ok) {
        const body = await response.text();
        throw new Error(`LLM request failed with ${response.status}: ${body}`);
      }

      const body = await response.json();
      const content = body.choices?.[0]?.message?.content;

      if (!content) {
        throw new Error("LLM response did not contain message content.");
      }

      const parsed = extractJson(content);
      const selected = Array.isArray(parsed.selected) ? parsed.selected : [];

      return {
        strategy: "llm",
        rationale: parsed.rationale ?? "LLM ranked the candidate branches.",
        selected: selected
          .filter((entry) => typeof entry.id === "string")
          .slice(0, limit)
          .map((entry) => ({
            id: entry.id,
            score: Number.isFinite(Number(entry.score)) ? Number(entry.score) : 0.5,
            reason: entry.reason ?? "Selected by LLM."
          }))
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
