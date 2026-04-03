import { analyzeQuery, describeNodeMatch, scoreNodeAgainstAnalysis, scoreTextAgainstQuery } from "./query-analysis.js";
import { normalizeWhitespace, preview, splitIntoSentences } from "./text-core.js";

function renderNode(node) {
  if (node.kind === "paragraph") {
    return node.content;
  }

  const headingPrefix = node.kind === "section" ? `${"#".repeat(Math.max(2, node.level + 1))} ` : "";
  const parts = [node.kind === "document" ? `# ${node.title}` : `${headingPrefix}${node.title}`];

  if (node.content) {
    parts.push(node.content);
  }

  for (const child of node.children ?? []) {
    parts.push(renderNode(child));
  }

  return parts.filter(Boolean).join("\n\n");
}

function buildChunks(index, options = {}) {
  const chunkSize = Number(options.chunkSize ?? 650);
  const chunkOverlap = Number(options.chunkOverlap ?? 120);
  const chunks = [];

  for (const document of index.documents ?? []) {
    const text = normalizeWhitespace(renderNode(document));
    let offset = 0;
    let chunkIndex = 1;

    while (offset < text.length) {
      const slice = text.slice(offset, offset + chunkSize).trim();
      if (!slice) {
        break;
      }

      chunks.push({
        id: `${document.id}:chunk:${chunkIndex}`,
        title: `${document.title} chunk ${chunkIndex}`,
        breadcrumb: [document.title, `chunk ${chunkIndex}`],
        sourcePath: document.sourcePath,
        content: slice,
        summary: preview(slice, 220),
        kind: "chunk"
      });

      if (offset + chunkSize >= text.length) {
        break;
      }

      offset += Math.max(1, chunkSize - chunkOverlap);
      chunkIndex += 1;
    }
  }

  return chunks;
}

function buildFlatNodes(index, options = {}) {
  const includeKinds = new Set(options.includeKinds ?? ["section", "paragraph"]);
  const nodes = [];

  function walk(node) {
    if (includeKinds.has(node.kind)) {
      nodes.push(node);
    }

    for (const child of node.children ?? []) {
      walk(child);
    }
  }

  for (const document of index.documents ?? []) {
    walk(document);
  }

  return nodes;
}

function scoreChunk(chunk, analysis) {
  const title = scoreTextAgainstQuery(chunk.title, analysis);
  const content = scoreTextAgainstQuery(chunk.content, analysis);
  const breadcrumb = scoreTextAgainstQuery(chunk.breadcrumb.join(" "), analysis);
  const score = Math.min(1, title.score * 0.2 + content.score * 0.7 + breadcrumb.score * 0.1);
  const matches = [...new Set([...title.exactMatches, ...content.exactMatches, ...content.cueMatches, ...content.phraseMatches])];

  return {
    score,
    matches
  };
}

function buildChunkResult(chunk, analysis) {
  const match = scoreChunk(chunk, analysis);

  return {
    id: chunk.id,
    kind: chunk.kind,
    title: chunk.title,
    breadcrumb: chunk.breadcrumb,
    score: match.score,
    sourcePath: chunk.sourcePath,
    lineStart: null,
    lineEnd: null,
    summary: chunk.summary,
    content: chunk.content,
    contentPreview: preview(chunk.content, 320),
    matches: match.matches,
    path: [chunk.id],
    reason: match.matches.length > 0 ? `Chunk matches: ${match.matches.join(", ")}` : "Chunk selected by flat scoring."
  };
}

function buildFlatNodeResult(node, analysis) {
  const match = scoreNodeAgainstAnalysis(node, analysis);

  return {
    id: node.id,
    kind: node.kind,
    title: node.title,
    breadcrumb: node.breadcrumb,
    score: match.score,
    sourcePath: node.sourcePath,
    lineStart: node.lineStart,
    lineEnd: node.lineEnd,
    summary: node.summary,
    content: node.content,
    contentPreview: preview(node.content || node.summary, 320),
    matches: match.matches,
    path: [node.id],
    reason: describeNodeMatch(match) || "Node selected by flat lexical scoring."
  };
}

function collectEvidence(results, analysis) {
  const evidence = [];

  for (const result of results) {
    const sentences = splitIntoSentences(result.content || result.summary || result.contentPreview || "");
    const units = (sentences.length > 0 ? sentences : [result.content || result.summary || ""]).slice(0, 6);

    for (const sentence of units) {
      const text = normalizeWhitespace(sentence);
      if (!text) {
        continue;
      }

      const match = scoreTextAgainstQuery(text, analysis);
      const score = Math.min(1, match.score * 0.72 + result.score * 0.28);

      if (score < 0.08) {
        continue;
      }

      evidence.push({
        resultId: result.id,
        title: result.title,
        breadcrumb: result.breadcrumb,
        sourcePath: result.sourcePath,
        text,
        score,
        answerSignal: match.answerSignal
      });
    }
  }

  return evidence.sort((left, right) => {
    if (right.answerSignal !== left.answerSignal) {
      return right.answerSignal - left.answerSignal;
    }

    return right.score - left.score;
  });
}

function chooseEvidence(evidence, answerType) {
  if (answerType === "time" || answerType === "limit") {
    return evidence.slice(0, 1);
  }

  if (answerType === "requirement" || answerType === "procedure") {
    return evidence.slice(0, 3);
  }

  return evidence.slice(0, 2);
}

export async function retrieveBaseline(index, query, options = {}) {
  const analysis = analyzeQuery(query);
  const chunks = buildChunks(index, options);
  const topK = Number(options.topK ?? 5);
  const ranked = chunks
    .map((chunk) => buildChunkResult(chunk, analysis))
    .filter((result) => result.score > 0.02)
    .sort((left, right) => right.score - left.score)
    .slice(0, topK);

  return {
    query,
    strategy: "baseline-flat-chunk",
    analysis: {
      terms: analysis.terms,
      phrases: analysis.phrases,
      intents: analysis.intents,
      answerType: analysis.answerType
    },
    stats: {
      chunkCount: chunks.length,
      returnedNodes: ranked.length
    },
    results: ranked
  };
}

export async function retrieveFlatNodeBaseline(index, query, options = {}) {
  const analysis = analyzeQuery(query);
  const nodes = buildFlatNodes(index, options);
  const topK = Number(options.topK ?? 5);
  const ranked = nodes
    .map((node) => buildFlatNodeResult(node, analysis))
    .filter((result) => result.score > 0.02)
    .sort((left, right) => right.score - left.score)
    .slice(0, topK);

  return {
    query,
    strategy: "baseline-flat-node",
    analysis: {
      terms: analysis.terms,
      phrases: analysis.phrases,
      intents: analysis.intents,
      answerType: analysis.answerType
    },
    stats: {
      nodeCount: nodes.length,
      returnedNodes: ranked.length
    },
    results: ranked
  };
}

export async function answerBaseline(index, query, options = {}) {
  const retrieval = await retrieveBaseline(index, query, options);
  const analysis = analyzeQuery(query);
  const evidence = chooseEvidence(collectEvidence(retrieval.results, analysis), analysis.answerType);
  const citationOrder = new Map();
  const citations = [];

  for (const item of evidence) {
    if (!citationOrder.has(item.resultId)) {
      const number = citationOrder.size + 1;
      citationOrder.set(item.resultId, number);
      citations.push({
        number,
        title: item.title,
        sourcePath: item.sourcePath,
        breadcrumb: item.breadcrumb,
        lines: "n/a",
        snippet: preview(item.text, 220)
      });
    }
  }

  const answer =
    evidence.length === 0
      ? "No sufficiently relevant evidence was found in the flat chunk baseline."
      : evidence.map((item) => `${item.text} [${citationOrder.get(item.resultId)}]`).join(" ");
  const confidence = evidence.length === 0 ? 0 : evidence.reduce((sum, item) => sum + item.score, 0) / evidence.length;

  return {
    query,
    answer,
    confidence: Number(confidence.toFixed(3)),
    analysis: retrieval.analysis,
    citations,
    evidence: evidence.map((item) => ({
      text: item.text,
      citation: citationOrder.get(item.resultId),
      score: Number(item.score.toFixed(3)),
      title: item.title,
      sourcePath: item.sourcePath,
      breadcrumb: item.breadcrumb,
      lines: "n/a"
    })),
    retrieval
  };
}

export async function answerFlatNodeBaseline(index, query, options = {}) {
  const retrieval = await retrieveFlatNodeBaseline(index, query, options);
  const analysis = analyzeQuery(query);
  const evidence = chooseEvidence(collectEvidence(retrieval.results, analysis), analysis.answerType);
  const citationOrder = new Map();
  const citations = [];

  for (const item of evidence) {
    if (!citationOrder.has(item.resultId)) {
      const number = citationOrder.size + 1;
      citationOrder.set(item.resultId, number);
      citations.push({
        number,
        title: item.title,
        sourcePath: item.sourcePath,
        breadcrumb: item.breadcrumb,
        lines: "n/a",
        snippet: preview(item.text, 220)
      });
    }
  }

  const answer =
    evidence.length === 0
      ? "No sufficiently relevant evidence was found in the flat node baseline."
      : evidence.map((item) => `${item.text} [${citationOrder.get(item.resultId)}]`).join(" ");
  const confidence = evidence.length === 0 ? 0 : evidence.reduce((sum, item) => sum + item.score, 0) / evidence.length;

  return {
    query,
    answer,
    confidence: Number(confidence.toFixed(3)),
    analysis: retrieval.analysis,
    citations,
    evidence: evidence.map((item) => ({
      text: item.text,
      citation: citationOrder.get(item.resultId),
      score: Number(item.score.toFixed(3)),
      title: item.title,
      sourcePath: item.sourcePath,
      breadcrumb: item.breadcrumb,
      lines: item.breadcrumb?.length ? `${item.breadcrumb.join(" > ")}` : "n/a"
    })),
    retrieval
  };
}

export function inspectTree(index) {
  function visit(node) {
    return {
      id: node.id,
      title: node.title,
      kind: node.kind,
      level: node.level,
      childCount: node.children?.length ?? 0,
      children: (node.children ?? []).map((child) => visit(child))
    };
  }

  return {
    documents: (index.documents ?? []).map((document) => visit(document))
  };
}
