import { buildIndex } from "./indexer.js";
import { OpenAICompatibleClient, resolveLlmRuntimeConfig, detectOllamaModel } from "./llm-reasoner.js";
import { normalizeWhitespace, preview } from "./text-core.js";

function flattenNodes(index) {
  const nodes = [];

  function visit(node) {
    nodes.push(node);
    for (const child of node.children ?? []) {
      visit(child);
    }
  }

  for (const document of index.documents ?? []) {
    visit(document);
  }

  return nodes;
}

function collectNodeText(node, limit = 4200) {
  const parts = [];

  function visit(current) {
    if (parts.join(" ").length >= limit) {
      return;
    }

    if (current.content) {
      parts.push(current.content);
    }

    for (const child of current.children ?? []) {
      visit(child);
    }
  }

  visit(node);
  return preview(normalizeWhitespace(parts.join("\n\n")), limit);
}

function enrichmentCandidates(index) {
  return flattenNodes(index).filter((node) => {
    if (node.kind === "paragraph") {
      return false;
    }

    return Boolean(node.content || node.children?.length);
  });
}

function applySummaryBatch(batch, parsed) {
  const byId = new Map(batch.map((node) => [node.id, node]));
  let updated = 0;

  for (const entry of Array.isArray(parsed.nodes) ? parsed.nodes : []) {
    const node = byId.get(entry.id);
    if (!node || typeof entry.summary !== "string" || !entry.summary.trim()) {
      continue;
    }

    node.summary = preview(normalizeWhitespace(entry.summary), 480);
    if (Array.isArray(entry.topics)) {
      node.keywords = [
        ...new Set([
          ...entry.topics.filter((topic) => typeof topic === "string").map((topic) => topic.trim().toLowerCase()).filter(Boolean),
          ...node.keywords
        ])
      ].slice(0, 14);
    }
    updated += 1;
  }

  return updated;
}

export async function enrichIndex(index, options = {}) {
  try {
    await detectOllamaModel(options.llm?.baseUrl);
  } catch {
    // Ignore
  }
  const requestedMode = options.mode ?? "auto";
  const runtime = resolveLlmRuntimeConfig(options.llm);
  const shouldUseLlm = requestedMode === "llm" || (requestedMode === "auto" && runtime.configured);

  if (!shouldUseLlm) {
    index.enrichment = {
      mode: "extractive",
      provider: null,
      model: null,
      enrichedNodes: 0,
      warnings: []
    };
    return index;
  }

  if (!runtime.configured) {
    throw new Error("LLM index enrichment was requested, but no LLM endpoint is configured.");
  }

  const client = new OpenAICompatibleClient(options.llm);
  const candidates = enrichmentCandidates(index);
  const batchSize = Math.max(1, Math.min(10, Number(options.batchSize ?? 6)));
  const warnings = [];
  let enrichedNodes = 0;

  for (let offset = 0; offset < candidates.length; offset += batchSize) {
    const batch = candidates.slice(offset, offset + batchSize);

    try {
      const parsed = await client.json({
        system:
          "You create semantic summaries for a vectorless hierarchical retrieval index. Summaries must state what questions the node can answer, preserve names, numbers, obligations, exceptions, and definitions, and never invent facts. Return only valid JSON.",
        user: JSON.stringify(
          {
            task: "Summarize each index node independently.",
            nodes: batch.map((node) => ({
              id: node.id,
              title: node.title,
              breadcrumb: node.breadcrumb,
              pages: [node.pageStart, node.pageEnd],
              text: collectNodeText(node)
            })),
            responseShape: {
              nodes: [
                {
                  id: "node id",
                  summary: "two to four precise sentences",
                  topics: ["specific topic", "specific entity"]
                }
              ]
            }
          },
          null,
          2
        ),
        maxTokens: 2200
      });

      enrichedNodes += applySummaryBatch(batch, parsed);
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error));
      break;
    }
  }

  index.enrichment = {
    mode: enrichedNodes > 0 ? "llm" : "extractive",
    provider: runtime.provider,
    model: runtime.model,
    enrichedNodes,
    warnings
  };
  return index;
}

export async function buildReasoningIndex(documents, options = {}) {
  const index = buildIndex(documents);
  return enrichIndex(index, options);
}
