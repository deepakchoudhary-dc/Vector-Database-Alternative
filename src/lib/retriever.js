import { OpenAICompatibleReasoner } from "./llm-reasoner.js";
import { analyzeQuery, describeNodeMatch, scoreNodeAgainstAnalysis } from "./query-analysis.js";
import { preview } from "./text-core.js";

function createLookup(index) {
  const entries = [];

  function walk(node) {
    entries.push([node.id, node]);
    for (const child of node.children ?? []) {
      walk(child);
    }
  }

  for (const document of index.documents ?? []) {
    walk(document);
  }

  return new Map(entries);
}

function scoreExpansionCandidate(node, analysis) {
  const match = scoreNodeAgainstAnalysis(node, analysis);
  const childPreview = (node.children ?? [])
    .map((child) => ({
      title: child.title,
      match: scoreNodeAgainstAnalysis(child, analysis)
    }))
    .sort((left, right) => right.match.score - left.match.score)[0];
  let score = match.score;
  let reason = describeNodeMatch(match) || "";
  let matches = match.matches;

  if (childPreview && childPreview.match.score > match.score + 0.08) {
    score = Math.min(1, match.score * 0.72 + childPreview.match.score * 0.28 + 0.04);
    reason = reason ? `${reason}; descendant lead: ${childPreview.title}` : `descendant lead: ${childPreview.title}`;
    matches = [...new Set([...matches, ...childPreview.match.matches])];
  }

  return {
    score,
    reason,
    matches,
    match
  };
}

class HeuristicReasoner {
  async rankChildren({ analysis, parent, candidates, limit }) {
    const ranked = candidates
      .map((candidate) => {
        const preview = scoreExpansionCandidate(candidate, analysis);
        const reason = preview.reason || `Fallback expansion under ${parent.title}.`;

        return {
          id: candidate.id,
          title: candidate.title,
          score: preview.score,
          reason,
          matches: preview.matches
        };
      })
      .sort((left, right) => right.score - left.score)
      .slice(0, limit);

    return {
      strategy: "heuristic",
      rationale: `Ranked ${candidates.length} child nodes using term overlap, concept expansion, phrase hits, answer-shape cues, and one-level descendant lookahead.`,
      selected: ranked
    };
  }
}

function createReasoner(mode, options = {}) {
  if (mode === "llm") {
    return new OpenAICompatibleReasoner(options.llm);
  }

  return new HeuristicReasoner();
}

function combineScores(parentScore, childScore) {
  return Math.min(1, parentScore * 0.35 + childScore * 0.65);
}

function buildResult(node, state, analysis) {
  const relevance = scoreNodeAgainstAnalysis(node, analysis);

  return {
    id: node.id,
    kind: node.kind,
    title: node.title,
    breadcrumb: node.breadcrumb,
    score: Math.max(state.score, relevance.score),
    sourcePath: node.sourcePath,
    lineStart: node.lineStart,
    lineEnd: node.lineEnd,
    summary: node.summary,
    content: node.content,
    contentPreview: preview(node.content || node.summary, 320),
    matches: relevance.matches,
    path: state.path,
    reason: describeNodeMatch(relevance)
  };
}

export async function retrieve(index, query, options = {}) {
  const analysis = analyzeQuery(query);
  const lookup = createLookup(index);
  const reasoner = createReasoner(options.reasoner ?? "heuristic", options);
  const branchWidth = Number(options.branchWidth ?? 3);
  const maxVisits = Number(options.maxVisits ?? 18);
  const maxDepth = Number(options.maxDepth ?? 8);
  const topK = Number(options.topK ?? 5);
  const minExpandScore = Number(options.minExpandScore ?? 0.08);
  const trace = [];
  const visited = new Set();
  const results = [];

  let frontier = (index.documents ?? [])
    .map((document) => ({
      id: document.id,
      depth: 0,
      path: [document.id],
      score: scoreExpansionCandidate(document, analysis).score
    }))
    .sort((left, right) => right.score - left.score);

  while (frontier.length > 0 && visited.size < maxVisits) {
    frontier.sort((left, right) => right.score - left.score);
    const state = frontier.shift();

    if (!state || visited.has(state.id)) {
      continue;
    }

    visited.add(state.id);
    const node = lookup.get(state.id);

    if (!node) {
      continue;
    }

    const nodeScore = scoreNodeAgainstAnalysis(node, analysis);
    const shouldCapture =
      node.kind === "paragraph" ||
      node.children.length === 0 ||
      (node.content && nodeScore.score >= 0.1) ||
      state.depth >= maxDepth;

    if (shouldCapture) {
      results.push(buildResult(node, state, analysis));
    }

    if (node.children.length === 0 || state.depth >= maxDepth) {
      continue;
    }

    const decision = await reasoner.rankChildren({
      query,
      analysis,
      parent: node,
      candidates: node.children,
      limit: branchWidth
    });

    const expansions = decision.selected.filter((candidate) => candidate.score >= minExpandScore);
    trace.push({
      step: trace.length + 1,
      strategy: decision.strategy,
      parentId: node.id,
      parentTitle: node.title,
      parentBreadcrumb: node.breadcrumb,
      rationale: decision.rationale,
      selected: expansions
    });

    for (const candidate of expansions) {
      frontier.push({
        id: candidate.id,
        depth: state.depth + 1,
        score: combineScores(state.score, candidate.score),
        path: [...state.path, candidate.id],
        why: candidate.reason
      });
    }
  }

  const deduped = [];
  const seen = new Set();

  for (const result of results.sort((left, right) => right.score - left.score)) {
    const key = `${result.sourcePath}:${result.title}:${result.lineStart ?? "?"}`;
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    deduped.push(result);
  }

  return {
    query,
    analysis: {
      terms: analysis.terms,
      phrases: analysis.phrases,
      intents: analysis.intents,
      answerType: analysis.answerType
    },
    stats: {
      visitedNodes: visited.size,
      returnedNodes: Math.min(topK, deduped.length)
    },
    results: deduped.slice(0, topK),
    trace
  };
}
