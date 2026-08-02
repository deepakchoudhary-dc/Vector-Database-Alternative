import { OpenAICompatibleReasoner, resolveLlmRuntimeConfig, detectOllamaModel } from "./llm-reasoner.js";
import { analyzeQuery, describeNodeMatch, scoreNodeAgainstAnalysis as baseScoreNodeAgainstAnalysis } from "./query-analysis.js";
import { preview } from "./text-core.js";

// Defensive cyber-retrieval profiles. These improve evidence ranking only; they do
// not generate remediation commands, execute actions, or change source material.
const CYBER_CAPABILITIES = Object.freeze({
  "identity-and-access": ["identity", "iam", "mfa", "authentication", "authorization", "privileged", "access", "least privilege", "role-based"],
  "incident-response": ["incident", "breach", "containment", "eradication", "forensics", "notification", "recovery"],
  "detection-and-monitoring": ["detection", "monitoring", "logging", "siem", "alert", "telemetry", "indicator", "ioc", "threat hunting"],
  "vulnerability-management": ["vulnerability", "cve", "patch", "remediation", "scan", "exposure", "hardening"],
  "data-protection": ["encryption", "key management", "backup", "data loss", "retention", "classification", "secrets"],
  "governance-and-assurance": ["security", "cyber", "risk", "compliance", "control", "controls", "audit", "nist", "iso 27001"]
});

function deriveCyberContext(query) {
  const normalizedQuery = String(query ?? "").toLowerCase();
  const profiles = Object.entries(CYBER_CAPABILITIES)
    .map(([name, terms]) => ({ name, terms: terms.filter((term) => normalizedQuery.includes(term)) }))
    .filter((profile) => profile.terms.length > 0);

  return { active: profiles.length > 0, profiles };
}

function scoreNodeWithCyber(node, analysis) {
  const match = baseScoreNodeAgainstAnalysis(node, analysis);
  const cyber = analysis.cyber;
  if (!cyber?.active) {
    return match;
  }

  const nodeText = [node.title, node.summary, node.content, ...(node.keywords ?? []), ...(node.breadcrumb ?? [])]
    .filter((value) => typeof value === "string")
    .join(" ")
    .toLowerCase();
  const alignedProfiles = cyber.profiles
    .map((profile) => ({ name: profile.name, matches: profile.terms.filter((term) => nodeText.includes(term)) }))
    .filter((profile) => profile.matches.length > 0);
  const cyberMatches = [...new Set(alignedProfiles.flatMap((profile) => profile.matches))];
  const coverage = alignedProfiles.length / cyber.profiles.length;
  const boost = Math.min(0.14, coverage * 0.09 + Math.min(cyberMatches.length, 3) * 0.015);

  return {
    ...match,
    score: Math.min(1, match.score + boost),
    matches: [...new Set([...match.matches, ...cyberMatches])],
    cyber: { profiles: alignedProfiles.map((profile) => profile.name), matches: cyberMatches, boost }
  };
}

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
  const match = scoreNodeWithCyber(node, analysis);
  const childPreview = (node.children ?? [])
    .map((child) => ({
      title: child.title,
      match: scoreNodeWithCyber(child, analysis)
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

class ResilientReasoner {
  constructor(mode, options = {}) {
    this.heuristic = new HeuristicReasoner();
    this.requestedMode = mode;
    this.stats = {
      llmCalls: 0,
      llmFallbacks: 0,
      warnings: []
    };

    const runtime = resolveLlmRuntimeConfig(options.llm);
    const shouldUseLlm = mode === "llm" || (mode === "auto" && runtime.configured);
    if (shouldUseLlm) {
      try {
        this.llm = new OpenAICompatibleReasoner(options.llm);
        this.mode = "llm";
      } catch (err) {
        this.llm = null;
        this.mode = "heuristic";
        this.stats.llmFallbacks += 1;
        this.stats.warnings.push(err instanceof Error ? err.message : String(err));
      }
    } else {
      this.llm = null;
      this.mode = "heuristic";
    }
  }

  async rankChildren(context) {
    const heuristicDecision = await this.heuristic.rankChildren(context);
    if (!this.llm) {
      return heuristicDecision;
    }

    const parentDepth = context.parent.id === "corpus" ? -1 : (context.parent.depth ?? 0);
    const maxLlmDepth = Number(process.env.MYTHOS_MAX_LLM_DEPTH ?? 0);
    
    if (parentDepth > maxLlmDepth) {
      return heuristicDecision;
    }

    this.stats.llmCalls += 1;
    try {
      const llmDecision = await this.llm.rankChildren(context);
      const candidateMap = new Map(context.candidates.map((candidate) => [candidate.id, candidate]));
      const heuristicMap = new Map(heuristicDecision.selected.map((entry) => [entry.id, entry]));
      const selected = llmDecision.selected
        .map((entry) => {
          const candidate = candidateMap.get(entry.id);
          if (!candidate) {
            return null;
          }

          const heuristic = heuristicMap.get(entry.id);
          return {
            id: entry.id,
            title: candidate.title,
            score: Math.min(1, entry.score * 0.78 + (heuristic?.score ?? 0) * 0.22),
            reason: entry.reason,
            matches: heuristic?.matches ?? []
          };
        })
        .filter(Boolean);

      if (selected.length === 0) {
        throw new Error("The LLM did not select any valid candidate ids.");
      }

      return {
        ...llmDecision,
        selected
      };
    } catch (error) {
      this.stats.llmFallbacks += 1;
      this.stats.warnings.push(error instanceof Error ? error.message : String(error));
      return {
        ...heuristicDecision,
        strategy: "heuristic-fallback",
        rationale: `LLM reasoning was unavailable, so deterministic tree scoring was used. ${heuristicDecision.rationale}`
      };
    }
  }
}

function combineScores(parentScore, childScore) {
  return Math.min(1, parentScore * 0.35 + childScore * 0.65);
}

function overlapsExisting(candidate, existing) {
  if (candidate.sourcePath !== existing.sourcePath) {
    return false;
  }
  if (candidate.lineStart != null && existing.lineStart != null && candidate.lineEnd != null && existing.lineEnd != null) {
    return candidate.lineStart <= existing.lineEnd && candidate.lineEnd >= existing.lineStart;
  }
  return candidate.title === existing.title && candidate.id !== existing.id;
}

function buildResult(node, state, analysis) {
  const relevance = scoreNodeWithCyber(node, analysis);
  const cyberReason = relevance.cyber?.profiles?.length
    ? "cyber capability: " + relevance.cyber.profiles.join(", ")
    : "";
  const reason = [describeNodeMatch(relevance), cyberReason].filter(Boolean).join("; ");

  return {
    id: node.id,
    kind: node.kind,
    title: node.title,
    breadcrumb: node.breadcrumb,
    score: Math.max(state.score, relevance.score),
    sourcePath: node.sourcePath,
    lineStart: node.lineStart,
    lineEnd: node.lineEnd,
    pageStart: node.pageStart,
    pageEnd: node.pageEnd,
    summary: node.summary,
    content: node.content,
    contentPreview: preview(node.content || node.summary, 320),
    matches: relevance.matches,
    path: state.path,
    reason
  };
}

export async function retrieve(index, query, options = {}) {
  try {
    await detectOllamaModel(options.llm?.baseUrl);
  } catch {
    // Ignore
  }
  const analysis = analyzeQuery(query);
  analysis.cyber = deriveCyberContext(query);
  const lookup = createLookup(index);
  const reasoner = new ResilientReasoner(options.reasoner ?? "auto", options);
  const branchWidth = Number(options.branchWidth ?? 3);
  const maxVisits = Number(options.maxVisits ?? 18);
  const maxDepth = Number(options.maxDepth ?? 8);
  const topK = Number(options.topK ?? 5);
  const documentLimit = Math.max(1, Number(options.documentLimit ?? Math.max(topK, branchWidth * 2)));
  const minExpandScore = Number(options.minExpandScore ?? 0.08);
  const trace = [];
  const visited = new Set();
  const results = [];

  const documents = index.documents ?? [];
  const corpusRoot = {
    id: "corpus",
    title: "Indexed corpus",
    summary: `${documents.length} document(s) available for vectorless tree search.`,
    breadcrumb: ["Indexed corpus"]
  };
  const documentDecision = await reasoner.rankChildren({
    query,
    analysis,
    parent: corpusRoot,
    candidates: documents,
    limit: Math.min(documentLimit, documents.length)
  });
  trace.push({
    step: 1,
    type: "document-selection",
    strategy: documentDecision.strategy,
    parentId: corpusRoot.id,
    parentTitle: corpusRoot.title,
    parentBreadcrumb: corpusRoot.breadcrumb,
    rationale: documentDecision.rationale,
    selected: documentDecision.selected
  });

  let frontier = documentDecision.selected.map((document) => ({
    id: document.id,
    depth: 0,
    path: [document.id],
    score: document.score
  }));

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

    const nodeScore = scoreNodeWithCyber(node, analysis);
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

    let expansions = decision.selected.filter((candidate) => candidate.score >= minExpandScore);
    if (expansions.length === 0 && decision.selected.length > 0) {
      // Fallback: take the top candidate for low-signal or generic queries
      expansions = [decision.selected[0]];
    }

    trace.push({
      step: trace.length + 1,
      type: "branch-expansion",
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

    const overlapping = deduped.find((existing) => overlapsExisting(result, existing));
    if (overlapping) {
      if (result.score > overlapping.score) {
        overlapping.matches = [...new Set([...overlapping.matches, ...result.matches])];
      }
      continue;
    }

    seen.add(key);
    deduped.push(result);
  }

  let topResults = deduped.slice(0, topK);
  if (topResults.length === 0 && documents.length > 0) {
    for (const doc of documents.slice(0, topK)) {
      topResults.push(buildResult(doc, { score: 0.05, path: [doc.id] }, analysis));
    }
  }

  const averageScore = topResults.length > 0
    ? topResults.reduce((sum, r) => sum + r.score, 0) / topResults.length
    : 0;
  const retrievalConfidence = Math.min(1, averageScore * 0.7 + Math.min(topResults.length / topK, 1) * 0.3);

  if (topResults.length > 0 && averageScore < 0.15 && visited.size < Math.min(maxVisits * 1.5, lookup.size * 0.5)) {
    const widenedBranchWidth = Math.min(branchWidth + 2, 6);
    const additionalBudget = Math.min(maxVisits - visited.size + 6, 12);
    let widenFrontier = [];

    for (const document of documents) {
      if (visited.has(document.id)) {
        continue;
      }
      const docScore = scoreNodeWithCyber(document, analysis);
      if (docScore.score >= 0.05) {
        widenFrontier.push({ id: document.id, depth: 0, score: docScore.score, path: [document.id] });
      }
    }

    let widenVisits = 0;
    widenFrontier.sort((a, b) => b.score - a.score);
    while (widenFrontier.length > 0 && widenVisits < additionalBudget) {
      widenFrontier.sort((a, b) => b.score - a.score);
      const state = widenFrontier.shift();
      if (!state || visited.has(state.id)) continue;
      visited.add(state.id);
      widenVisits += 1;
      const node = lookup.get(state.id);
      if (!node) continue;
      const nodeScore = scoreNodeWithCyber(node, analysis);
      if (node.kind === "paragraph" || node.children.length === 0 || nodeScore.score >= 0.1) {
        results.push(buildResult(node, state, analysis));
      }
      if (node.children.length > 0 && state.depth < maxDepth) {
        const decision = await reasoner.rankChildren({ query, analysis, parent: node, candidates: node.children, limit: widenedBranchWidth });
        for (const candidate of decision.selected.filter((c) => c.score >= 0.05)) {
          widenFrontier.push({ id: candidate.id, depth: state.depth + 1, score: combineScores(state.score, candidate.score), path: [...state.path, candidate.id] });
        }
      }
    }

    results.sort((a, b) => b.score - a.score);
    const rededuced = [];
    const reseen = new Set();
    for (const result of results) {
      const key = `${result.sourcePath}:${result.title}:${result.lineStart ?? "?"}`;
      if (reseen.has(key)) continue;
      const overlapping = rededuced.find((existing) => overlapsExisting(result, existing));
      if (overlapping) continue;
      reseen.add(key);
      rededuced.push(result);
    }

    trace.push({
      step: trace.length + 1,
      type: "iterative-deepening",
      strategy: "auto-widen",
      parentId: "corpus",
      parentTitle: "Iterative deepening pass",
      parentBreadcrumb: [],
      rationale: `Initial results averaged ${averageScore.toFixed(3)} confidence; widened search by ${widenVisits} additional visits.`,
      selected: []
    });

    return {
      query,
      analysis: { terms: analysis.terms, phrases: analysis.phrases, intents: analysis.intents, answerType: analysis.answerType, cyberCapabilities: analysis.cyber.profiles.map((profile) => profile.name) },
      stats: {
        totalNodes: lookup.size,
        visitedNodes: visited.size,
        returnedNodes: Math.min(topK, rededuced.length),
        prunedNodes: Math.max(0, lookup.size - visited.size),
        traversalRatio: lookup.size === 0 ? 0 : Number((visited.size / lookup.size).toFixed(4)),
        reasonerMode: reasoner.mode,
        llmCalls: reasoner.stats.llmCalls,
        llmFallbacks: reasoner.stats.llmFallbacks,
        retrievalConfidence: Number(retrievalConfidence.toFixed(3)),
        iterativeDeepening: true,
        warnings: [...new Set(reasoner.stats.warnings)]
      },
      results: rededuced.slice(0, topK),
      trace
    };
  }

  return {
    query,
    analysis: {
      terms: analysis.terms,
      phrases: analysis.phrases,
      intents: analysis.intents,
      answerType: analysis.answerType,
      cyberCapabilities: analysis.cyber.profiles.map((profile) => profile.name)
    },
    stats: {
      totalNodes: lookup.size,
      visitedNodes: visited.size,
      returnedNodes: Math.min(topK, topResults.length),
      prunedNodes: Math.max(0, lookup.size - visited.size),
      traversalRatio: lookup.size === 0 ? 0 : Number((visited.size / lookup.size).toFixed(4)),
      reasonerMode: reasoner.mode,
      llmCalls: reasoner.stats.llmCalls,
      llmFallbacks: reasoner.stats.llmFallbacks,
      retrievalConfidence: Number(retrievalConfidence.toFixed(3)),
      iterativeDeepening: false,
      warnings: [...new Set(reasoner.stats.warnings)]
    },
    results: topResults,
    trace
  };
}
