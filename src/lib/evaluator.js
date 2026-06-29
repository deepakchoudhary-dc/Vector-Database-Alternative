import { readJson } from "./fs-documents.js";
import { answerQuery } from "./answerer.js";
import { answerBaseline, answerFlatNodeBaseline, retrieveBaseline, retrieveFlatNodeBaseline } from "./baseline.js";
import { retrieve } from "./retriever.js";

function normalize(value) {
  return (value ?? "").toLowerCase();
}

function includesInsensitive(target, expected) {
  return normalize(target).includes(normalize(expected));
}

function ratio(passed, total, digits = 3) {
  return total === 0 ? 0 : Number((passed / total).toFixed(digits));
}

function average(values, digits = 3) {
  if (values.length === 0) {
    return 0;
  }

  const total = values.reduce((sum, value) => sum + value, 0);
  return Number((total / values.length).toFixed(digits));
}

function summarizeCategories(perCase) {
  const grouped = new Map();

  for (const entry of perCase) {
    const category = entry.category ?? "general";
    if (!grouped.has(category)) {
      grouped.set(category, []);
    }
    grouped.get(category).push(entry);
  }

  return [...grouped.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([category, entries]) => ({
      category,
      caseCount: entries.length,
      retrievalPassRate: ratio(
        entries.filter((entry) => entry.retrieval.passed).length,
        entries.length
      ),
      answerPassRate: ratio(
        entries.filter((entry) => entry.answer.passed).length,
        entries.length
      ),
      averageConfidence: average(entries.map((entry) => Number(entry.answer.confidence ?? 0)), 3),
      averageVisitedNodes: average(
        entries
          .map((entry) => entry.retrieval.visitedNodes)
          .filter((value) => typeof value === "number"),
        2
      )
    }));
}

function buildStats(perCase) {
  return {
    caseCount: perCase.length,
    retrievalPassRate: ratio(
      perCase.filter((entry) => entry.retrieval.passed).length,
      perCase.length
    ),
    answerPassRate: ratio(
      perCase.filter((entry) => entry.answer.passed).length,
      perCase.length
    ),
    averageConfidence: average(perCase.map((entry) => Number(entry.answer.confidence ?? 0)), 3),
    averageVisitedNodes: average(
      perCase
        .map((entry) => entry.retrieval.visitedNodes)
        .filter((value) => typeof value === "number"),
      2
    )
  };
}

async function evaluateStrategy(index, benchmark, options = {}, strategyDefinition) {
  const cases = benchmark.cases ?? [];
  const topK = Number(options.topK ?? benchmark.defaults?.topK ?? 5);
  const branchWidth = Number(options.branchWidth ?? benchmark.defaults?.branchWidth ?? 3);
  const documentLimit = Number(options.documentLimit ?? benchmark.defaults?.documentLimit ?? 6);
  const maxVisits = Number(options.maxVisits ?? benchmark.defaults?.maxVisits ?? 18);
  const reasoner = options.reasoner ?? benchmark.defaults?.reasoner ?? "heuristic";
  const perCase = [];

  for (const benchmarkCase of cases) {
    const retrieval = await strategyDefinition.retrieve(index, benchmarkCase.query, {
      topK,
      branchWidth,
      documentLimit,
      maxVisits,
      reasoner,
      chunkSize: options.chunkSize,
      chunkOverlap: options.chunkOverlap
    });
    const answer = await strategyDefinition.answer(index, benchmarkCase.query, {
      topK,
      branchWidth,
      maxVisits,
      reasoner,
      chunkSize: options.chunkSize,
      chunkOverlap: options.chunkOverlap
    });
    const retrievalChecks = checkResultExpectations(retrieval.results, benchmarkCase.expectations);
    const answerChecks = checkAnswerExpectations(answer, benchmarkCase.expectations);

    perCase.push({
      id: benchmarkCase.id,
      query: benchmarkCase.query,
      category: benchmarkCase.category ?? "general",
      retrieval: {
        passed: retrievalChecks.passed,
        visitedNodes: retrieval.stats.visitedNodes ?? retrieval.stats.returnedNodes ?? null,
        topResultTitle: retrieval.results[0]?.title ?? null,
        checks: retrievalChecks
      },
      answer: {
        passed: answerChecks.passed,
        confidence: Number(answer.confidence ?? 0),
        answer: answer.answer,
        citationCount: answer.citations.length,
        checks: answerChecks
      }
    });
  }

  return {
    benchmark: benchmark.name ?? "unnamed-benchmark",
    strategy: strategyDefinition.name,
    generatedAt: new Date().toISOString(),
    stats: buildStats(perCase),
    categories: summarizeCategories(perCase),
    cases: perCase
  };
}

function categoryMap(evaluation) {
  return new Map((evaluation.categories ?? []).map((entry) => [entry.category, entry]));
}

function selectWinningStrategy(strategies, metricKey, preferred = "mythos") {
  return (
    [...strategies.entries()].sort((left, right) => {
      const delta = right[1][metricKey] - left[1][metricKey];
      if (delta !== 0) {
        return delta;
      }

      if (left[0] === preferred) {
        return -1;
      }

      if (right[0] === preferred) {
        return 1;
      }

      return left[0].localeCompare(right[0]);
    })[0]?.[0] ?? null
  );
}

function buildCategoryComparison(evaluations) {
  const categoryNames = new Set();

  for (const evaluation of evaluations.values()) {
    for (const category of evaluation.categories ?? []) {
      categoryNames.add(category.category);
    }
  }

  return [...categoryNames]
    .sort((left, right) => left.localeCompare(right))
    .map((category) => {
      const strategies = {};
      let caseCount = 0;

      for (const [name, evaluation] of evaluations.entries()) {
        const metrics = categoryMap(evaluation).get(category);
        if (metrics) {
          caseCount = Math.max(caseCount, metrics.caseCount);
          strategies[name] = {
            retrievalPassRate: metrics.retrievalPassRate,
            answerPassRate: metrics.answerPassRate,
            averageConfidence: metrics.averageConfidence,
            averageVisitedNodes: metrics.averageVisitedNodes
          };
        }
      }

      return {
        category,
        caseCount,
        strategies
      };
    });
}

export function checkResultExpectations(results, expectation = {}) {
  const topTitles = results.map((result) => result.title);
  const topBreadcrumbs = results.map((result) => result.breadcrumb.join(" > "));

  const titleHit =
    !expectation.expectedTitleIncludes || expectation.expectedTitleIncludes.some((needle) => topTitles.some((title) => includesInsensitive(title, needle)));
  const breadcrumbHit =
    !expectation.expectedBreadcrumbIncludes ||
    expectation.expectedBreadcrumbIncludes.some((needle) => topBreadcrumbs.some((breadcrumb) => includesInsensitive(breadcrumb, needle)));
  const matchHit =
    !expectation.expectedMatchIncludes ||
    expectation.expectedMatchIncludes.some((needle) =>
      results.some((result) => result.matches.some((match) => includesInsensitive(match, needle)))
    );

  return {
    titleHit,
    breadcrumbHit,
    matchHit,
    passed: titleHit && breadcrumbHit && matchHit
  };
}

export function checkAnswerExpectations(answerPayload, expectation = {}) {
  const answerHit =
    !expectation.expectedAnswerIncludes ||
    expectation.expectedAnswerIncludes.every((needle) => includesInsensitive(answerPayload.answer, needle));
  const forbiddenAnswerHit =
    !expectation.forbiddenAnswerIncludes ||
    expectation.forbiddenAnswerIncludes.every((needle) => !includesInsensitive(answerPayload.answer, needle));
  const citationHit =
    !expectation.minCitations || (answerPayload.citations?.length ?? 0) >= expectation.minCitations;
  const confidenceHit =
    !expectation.minConfidence || (answerPayload.confidence ?? 0) >= expectation.minConfidence;

  return {
    answerHit,
    forbiddenAnswerHit,
    citationHit,
    confidenceHit,
    passed: answerHit && forbiddenAnswerHit && citationHit && confidenceHit
  };
}

export async function evaluateIndex(index, benchmark, options = {}) {
  return evaluateStrategy(index, benchmark, options, {
    name: "mythos-tree-search",
    retrieve: (currentIndex, query, strategyOptions) =>
      retrieve(currentIndex, query, {
        topK: strategyOptions.topK,
        branchWidth: strategyOptions.branchWidth,
        documentLimit: strategyOptions.documentLimit,
        maxVisits: strategyOptions.maxVisits,
        reasoner: strategyOptions.reasoner
      }),
    answer: (currentIndex, query, strategyOptions) =>
      answerQuery(currentIndex, query, {
        topK: strategyOptions.topK,
        branchWidth: strategyOptions.branchWidth,
        documentLimit: strategyOptions.documentLimit,
        maxVisits: strategyOptions.maxVisits,
        reasoner: strategyOptions.reasoner
      })
  });
}

export async function evaluateFromPaths({ indexPath, benchmarkPath }, options = {}) {
  const [index, benchmark] = await Promise.all([readJson(indexPath), readJson(benchmarkPath)]);
  return evaluateIndex(index, benchmark, options);
}

export async function evaluateBaseline(index, benchmark, options = {}) {
  return evaluateStrategy(index, benchmark, options, {
    name: "baseline-flat-chunk",
    retrieve: (currentIndex, query, strategyOptions) =>
      retrieveBaseline(currentIndex, query, {
        topK: strategyOptions.topK,
        chunkSize: strategyOptions.chunkSize,
        chunkOverlap: strategyOptions.chunkOverlap
      }),
    answer: (currentIndex, query, strategyOptions) =>
      answerBaseline(currentIndex, query, {
        topK: strategyOptions.topK,
        chunkSize: strategyOptions.chunkSize,
        chunkOverlap: strategyOptions.chunkOverlap
      })
  });
}

export async function evaluateFlatNodeBaseline(index, benchmark, options = {}) {
  return evaluateStrategy(index, benchmark, options, {
    name: "baseline-flat-node",
    retrieve: (currentIndex, query, strategyOptions) =>
      retrieveFlatNodeBaseline(currentIndex, query, {
        topK: strategyOptions.topK
      }),
    answer: (currentIndex, query, strategyOptions) =>
      answerFlatNodeBaseline(currentIndex, query, {
        topK: strategyOptions.topK
      })
  });
}

export async function compareStrategies(index, benchmark, options = {}) {
  const [mythos, baselineChunk, baselineFlatNode] = await Promise.all([
    evaluateIndex(index, benchmark, options),
    evaluateBaseline(index, benchmark, options),
    evaluateFlatNodeBaseline(index, benchmark, options)
  ]);

  const evaluations = new Map([
    ["mythos", mythos],
    ["baseline-flat-chunk", baselineChunk],
    ["baseline-flat-node", baselineFlatNode]
  ]);
  const strategyStats = new Map(
    [...evaluations.entries()].map(([name, evaluation]) => [name, evaluation.stats])
  );
  const baselineStats = new Map(
    [...strategyStats.entries()].filter(([name]) => name !== "mythos")
  );

  return {
    benchmark: benchmark.name ?? "unnamed-benchmark",
    generatedAt: new Date().toISOString(),
    mythos: mythos.stats,
    baseline: baselineChunk.stats,
    baselines: {
      chunk: baselineChunk.stats,
      flatNode: baselineFlatNode.stats
    },
    strategies: Object.fromEntries(strategyStats.entries()),
    winner: {
      retrieval: selectWinningStrategy(strategyStats, "retrievalPassRate"),
      answer: selectWinningStrategy(strategyStats, "answerPassRate"),
      bestBaselineRetrieval: selectWinningStrategy(baselineStats, "retrievalPassRate"),
      bestBaselineAnswer: selectWinningStrategy(baselineStats, "answerPassRate")
    },
    categories: buildCategoryComparison(evaluations),
    cases: mythos.cases.map((entry, index) => ({
      id: entry.id,
      query: entry.query,
      category: entry.category,
      mythos: {
        retrievalPassed: entry.retrieval.passed,
        answerPassed: entry.answer.passed,
        topResultTitle: entry.retrieval.topResultTitle
      },
      baseline: {
        retrievalPassed: baselineChunk.cases[index]?.retrieval.passed ?? false,
        answerPassed: baselineChunk.cases[index]?.answer.passed ?? false,
        topResultTitle: baselineChunk.cases[index]?.retrieval.topResultTitle ?? null
      },
      competitors: {
        "baseline-flat-chunk": {
          retrievalPassed: baselineChunk.cases[index]?.retrieval.passed ?? false,
          answerPassed: baselineChunk.cases[index]?.answer.passed ?? false,
          topResultTitle: baselineChunk.cases[index]?.retrieval.topResultTitle ?? null
        },
        "baseline-flat-node": {
          retrievalPassed: baselineFlatNode.cases[index]?.retrieval.passed ?? false,
          answerPassed: baselineFlatNode.cases[index]?.answer.passed ?? false,
          topResultTitle: baselineFlatNode.cases[index]?.retrieval.topResultTitle ?? null
        }
      }
    }))
  };
}
