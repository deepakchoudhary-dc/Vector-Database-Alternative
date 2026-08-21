import { analyzeQuery, isLowSignalTerm, scoreTextAgainstQuery } from "./query-analysis.js";
import { OpenAICompatibleClient, resolveLlmRuntimeConfig, detectOllamaModel } from "./llm-reasoner.js";
import { retrieve } from "./retriever.js";
import { normalizeWhitespace, preview, splitIntoSentences } from "./text-core.js";

function lineLabel(result) {
  if (result.pageStart && result.pageEnd) {
    return result.pageStart === result.pageEnd ? `page ${result.pageStart}` : `pages ${result.pageStart}-${result.pageEnd}`;
  }

  if (result.lineStart && result.lineEnd) {
    return `lines ${result.lineStart}-${result.lineEnd}`;
  }

  return "n/a";
}

function buildEvidenceCandidates(results, analysis) {
  const candidates = [];
  const specificTerms = analysis.terms.filter((term) => !isLowSignalTerm(term));

  results.forEach((result, resultIndex) => {
    const sourceText = normalizeWhitespace(result.content || result.summary || result.contentPreview || "");
    const sentences = splitIntoSentences(sourceText);
    const units = (sentences.length > 0 ? sentences : [sourceText]).slice(0, 6);

    units.forEach((sentence) => {
      const text = normalizeWhitespace(sentence);
      if (!text) {
        return;
      }

      const match = scoreTextAgainstQuery(text, analysis);
      if (text.split(/\s+/).length < 4 && matchableTitle(result.title, text)) {
        return;
      }

      if (result.kind === "paragraph" && text.split(/\s+/).length < 5) {
        return;
      }

      if (text.split(/\s+/).length < 4 && match.score < 0.2) {
        return;
      }

      const rankBonus = Math.max(0, 0.08 - resultIndex * 0.02);
      const specificMatches = match.exactMatches.filter((term) => !isLowSignalTerm(term));
      const specificCoverage = specificTerms.length === 0 ? 0 : new Set(specificMatches).size / specificTerms.length;
      const phraseMatchesWithSignal = match.phraseMatches.filter((phrase) => phraseHasSignal(phrase));
      const entityMatchBonus = specificMatches.length >= 3 ? 0.05 : 0;
      const specificityBonus = Math.min(
        0.24,
        specificCoverage * 0.16 + phraseMatchesWithSignal.length * 0.035 + match.exactMatches.length * 0.008 + entityMatchBonus
      );
      const score = Math.min(1, match.score * 0.56 + result.score * 0.2 + rankBonus + specificityBonus);

      if (score < 0.08) {
        return;
      }

      candidates.push({
        resultId: result.id,
        resultIndex,
        title: result.title,
        breadcrumb: result.breadcrumb,
        sourcePath: result.sourcePath,
        lineStart: result.lineStart,
        lineEnd: result.lineEnd,
        pageStart: result.pageStart,
        pageEnd: result.pageEnd,
        text,
        score,
        answerSignal: match.answerSignal,
        coverage: [...new Set([...match.exactMatches, ...match.phraseMatches])]
      });
    });
  });

  return candidates.sort((left, right) => {
    if (right.answerSignal !== left.answerSignal) {
      return right.answerSignal - left.answerSignal;
    }

    return right.score - left.score;
  });
}

function matchableTitle(title, text) {
  return normalizeWhitespace(title).toLowerCase() === normalizeWhitespace(text).toLowerCase();
}

function selectEvidence(candidates, limit = 3) {
  const selected = [];
  const seenTexts = new Set();
  const perResult = new Map();

  for (const candidate of candidates) {
    if (selected.length >= limit) {
      break;
    }

    if (seenTexts.has(candidate.text)) {
      continue;
    }

    const currentCount = perResult.get(candidate.resultId) ?? 0;
    if (currentCount >= 2) {
      continue;
    }

    seenTexts.add(candidate.text);
    perResult.set(candidate.resultId, currentCount + 1);
    selected.push(candidate);
  }

  return selected;
}

function assignCitations(evidence) {
  const citationOrder = new Map();
  const citations = [];

  for (const item of evidence) {
    if (!citationOrder.has(item.resultId)) {
      const citationNumber = citationOrder.size + 1;
      citationOrder.set(item.resultId, citationNumber);
      citations.push({
        number: citationNumber,
        title: item.title,
        sourcePath: item.sourcePath,
        breadcrumb: item.breadcrumb,
        lines: lineLabel(item),
        snippet: preview(item.text, 220)
      });
    }
  }

  return {
    citationOrder,
    citations
  };
}

function isMultiPartQuestion(analysis) {
  const substantiveIntents = analysis.intents.filter((intent) => intent !== "definition");
  return /\band\b/i.test(analysis.raw) || substantiveIntents.length > 1;
}

function takeDistinctEvidence(pool, limit) {
  const selected = [];
  const seenTexts = new Set();

  for (const item of pool) {
    if (selected.length >= limit) {
      break;
    }

    if (seenTexts.has(item.text)) {
      continue;
    }

    seenTexts.add(item.text);
    selected.push(item);
  }

  return selected;
}

function breadcrumbScope(breadcrumb) {
  if (!Array.isArray(breadcrumb) || breadcrumb.length === 0) {
    return [];
  }

  return breadcrumb.slice(0, Math.min(2, breadcrumb.length));
}

function sharesScope(candidate, leadResult) {
  const scope = breadcrumbScope(leadResult?.breadcrumb);
  if (scope.length === 0) {
    return false;
  }

  return scope.every((part, index) => candidate.breadcrumb?.[index] === part);
}

function phraseHasSignal(phrase) {
  return phrase.split(/\s+/).some((part) => !isLowSignalTerm(part));
}

function addsDistinctCoverage(candidate, covered, analysis) {
  return (candidate.coverage ?? []).some((entry) => {
    if (covered.has(entry)) {
      return false;
    }

    if (analysis.terms.includes(entry) || analysis.phrases.includes(entry)) {
      return true;
    }

    return entry.includes(" ") ? phraseHasSignal(entry) : !isLowSignalTerm(entry);
  });
}

function chooseAnswerEvidence(evidence, analysis, retrievalResults) {
  if (evidence.length === 0) {
    return [];
  }

  const bestByResult = new Map();
  for (const item of evidence) {
    if (!bestByResult.has(item.resultId)) {
      bestByResult.set(item.resultId, item);
    }
  }

  const orderedByRetrieval = (retrievalResults ?? [])
    .map((result) => bestByResult.get(result.id))
    .filter(Boolean);
  const leadResult = retrievalResults?.[0] ?? null;
  const leadResultId = leadResult?.id ?? null;
  const leadResultEvidence = leadResultId ? evidence.filter((item) => item.resultId === leadResultId) : [];
  const contextualEvidence = leadResult ? evidence.filter((item) => sharesScope(item, leadResult)) : [];
  const fallbackPool = contextualEvidence.length > 0 ? contextualEvidence : evidence;
  const multiPart = isMultiPartQuestion(analysis);

  if (analysis.answerType === "time" || analysis.answerType === "limit") {
    if (leadResultEvidence.length > 0) {
      const selected = takeDistinctEvidence(leadResultEvidence, 1);
      if (!multiPart) {
        return selected;
      }

      const covered = new Set(selected.flatMap((item) => item.coverage ?? []));
      const supplements = [];

      for (const candidate of evidence) {
        if (candidate.resultId === selected[0]?.resultId && selected.some((item) => item.text === candidate.text)) {
          continue;
        }

        if (!sharesScope(candidate, leadResult) && !addsDistinctCoverage(candidate, covered, analysis)) {
          continue;
        }

        supplements.push(candidate);
        for (const entry of candidate.coverage ?? []) {
          covered.add(entry);
        }

        if (supplements.length >= 2) {
          break;
        }
      }

      return takeDistinctEvidence([...selected, ...supplements], 3);
    }

    return takeDistinctEvidence(fallbackPool, multiPart ? 2 : 1);
  }

  if (analysis.answerType === "requirement" || analysis.answerType === "procedure") {
    const selected = leadResultEvidence.length > 0 ? takeDistinctEvidence(leadResultEvidence, 3) : [];
    if (selected.length >= 3) {
      return selected;
    }

    return takeDistinctEvidence([...selected, ...fallbackPool], 3);
  }

  if (analysis.answerType === "list") {
    const selected = leadResultEvidence.length > 0 ? takeDistinctEvidence(leadResultEvidence, 4) : [];
    return takeDistinctEvidence([...selected, ...fallbackPool], 4);
  }

  if (analysis.answerType === "definition") {
    return takeDistinctEvidence(evidence, multiPart ? 3 : 2);
  }

  if (analysis.answerType === "explanation" || analysis.answerType === "comparison") {
    const selected = leadResultEvidence.length > 0 ? takeDistinctEvidence(leadResultEvidence, 2) : [];
    return takeDistinctEvidence([...selected, ...fallbackPool], multiPart ? 4 : 3);
  }

  if (leadResultEvidence.length > 0) {
    const selected = takeDistinctEvidence(leadResultEvidence, 2);
    if (selected.length >= 2 || !multiPart) {
      return selected;
    }

    return takeDistinctEvidence([...selected, ...fallbackPool], 3);
  }

  return orderedByRetrieval.slice(0, 2).length > 0 ? orderedByRetrieval.slice(0, 2) : fallbackPool.slice(0, 2);
}

function composeAnswer(evidence, citationOrder) {
  if (evidence.length === 0) {
    return "No sufficiently relevant evidence was found in the indexed corpus.";
  }

  return evidence.map((item) => `${item.text} [${citationOrder.get(item.resultId)}]`).join(" ");
}

function citedNumbers(answer) {
  return [...answer.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1]));
}

async function synthesizeGroundedAnswer({ query, analysis, evidence, citationOrder, options }) {
  try {
    await detectOllamaModel(options.llm?.baseUrl);
  } catch {
    // Ignore
  }
  const runtime = resolveLlmRuntimeConfig(options.llm);
  const reasonerMode = options.reasoner ?? "auto";
  const shouldUseLlm = reasonerMode === "llm" || (reasonerMode === "auto" && runtime.configured);
  const fallbackAnswer = composeAnswer(evidence, citationOrder);
  const fallbackConfidence =
    evidence.length === 0 ? 0 : evidence.reduce((sum, item) => sum + item.score, 0) / evidence.length;

  if (!shouldUseLlm || evidence.length === 0) {
    return {
      answer: fallbackAnswer,
      confidence: fallbackConfidence,
      mode: "extractive",
      warnings: []
    };
  }

  try {
    const client = new OpenAICompatibleClient(options.llm);
    const parsed = await client.json({
      system:
        "Answer only from the supplied evidence. Every factual sentence must include one or more citations in square brackets using the supplied citation numbers. If the evidence is insufficient, say so explicitly. Do not use outside knowledge. Return only valid JSON.",
      user: JSON.stringify(
        {
          query,
          answerType: analysis.answerType,
          evidence: evidence.map((item) => ({
            citation: citationOrder.get(item.resultId),
            source: item.sourcePath,
            section: item.breadcrumb.join(" > "),
            location: lineLabel(item),
            text: item.text
          })),
          responseShape: {
            answer: "direct, concise answer with inline citations such as [1]",
            confidence: 0.85,
            sufficientEvidence: true
          }
        },
        null,
        2
      ),
      maxTokens: 1200
    });
    const answer = typeof parsed.answer === "string" ? normalizeWhitespace(parsed.answer) : "";
    const validCitationNumbers = new Set([...citationOrder.values()]);
    const usedCitations = citedNumbers(answer);
    const citationsAreValid =
      usedCitations.length > 0 && usedCitations.every((number) => validCitationNumbers.has(number));

    if (!answer || !citationsAreValid) {
      throw new Error("The generated answer did not contain valid evidence citations.");
    }

    const modelConfidence = coerceModelConfidence(parsed.confidence, fallbackConfidence);
    return {
      answer,
      confidence: modelConfidence * 0.55 + fallbackConfidence * 0.45,
      mode: "llm-grounded",
      warnings: []
    };
  } catch (error) {
    return {
      answer: fallbackAnswer,
      confidence: fallbackConfidence,
      mode: "extractive-fallback",
      warnings: [error instanceof Error ? error.message : String(error)]
    };
  }
}

export function coerceModelConfidence(value, fallback) {
  const numeric = Number(value ?? fallback);
  return Math.max(0, Math.min(1, Number.isFinite(numeric) ? numeric : fallback));
}

export async function answerQuery(index, query, options = {}) {
  const retrieval = await retrieve(index, query, options);
  const analysis = analyzeQuery(query);
  const candidates = buildEvidenceCandidates(retrieval.results, analysis);
  const answerEvidence = chooseAnswerEvidence(candidates, analysis, retrieval.results).slice(0, Number(options.evidenceLimit ?? 4));
  const { citationOrder, citations } = assignCitations(answerEvidence);
  const retrievalConfidence = Number(retrieval.stats?.retrievalConfidence ?? 0);
  const bestEvidenceScore = Number(answerEvidence[0]?.score ?? 0);
  if (answerEvidence.length === 0 || (retrievalConfidence < 0.2 && bestEvidenceScore < 0.2)) {
    return {
      query,
      answer: "No sufficiently relevant evidence was found in the indexed corpus.",
      confidence: Number(Math.min(retrievalConfidence, bestEvidenceScore).toFixed(3)),
      generation: {
        mode: "abstained",
        warnings: ["The retrieved evidence did not meet the minimum confidence threshold."]
      },
      analysis: retrieval.analysis,
      citations: [],
      evidence: [],
      retrieval
    };
  }

  const synthesis = await synthesizeGroundedAnswer({
    query,
    analysis,
    evidence: answerEvidence,
    citationOrder,
    options
  });

  return {
    query,
    answer: synthesis.answer,
    confidence: Number(synthesis.confidence.toFixed(3)),
    generation: {
      mode: synthesis.mode,
      warnings: synthesis.warnings
    },
    analysis: retrieval.analysis,
    citations,
    evidence: answerEvidence.map((item) => ({
      text: item.text,
      citation: citationOrder.get(item.resultId),
      score: Number(item.score.toFixed(3)),
      title: item.title,
      sourcePath: item.sourcePath,
      breadcrumb: item.breadcrumb,
      lines: lineLabel(item)
    })),
    retrieval
  };
}
