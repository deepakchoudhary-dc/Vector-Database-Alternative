function formatNumber(value) {
  return typeof value === "number" ? String(value) : "n/a";
}

function strategyLabel(strategy) {
  if (strategy === "mythos") {
    return "Mythos";
  }

  if (strategy === "baseline-flat-chunk") {
    return "Flat chunk baseline";
  }

  if (strategy === "baseline-flat-node") {
    return "Flat node baseline";
  }

  return strategy;
}

export function renderEvaluationMarkdown(payload) {
  const lines = [
    `# Mythos Evaluation Report`,
    ``,
    `- Benchmark: ${payload.benchmark}`,
    `- Strategy: ${payload.strategy}`,
    `- Generated at: ${payload.generatedAt}`,
    `- Cases: ${payload.stats.caseCount}`,
    `- Retrieval pass rate: ${payload.stats.retrievalPassRate}`,
    `- Answer pass rate: ${payload.stats.answerPassRate}`,
    `- Average confidence: ${payload.stats.averageConfidence}`,
    `- Average visited nodes: ${payload.stats.averageVisitedNodes}`,
    ``
  ];

  if ((payload.categories ?? []).length > 0) {
    lines.push(`## Category Breakdown`);
    lines.push(``);
    lines.push(`| Category | Cases | Retrieval | Answer | Avg confidence | Avg visited |`);
    lines.push(`| --- | ---: | ---: | ---: | ---: | ---: |`);

    for (const category of payload.categories) {
      lines.push(
        `| ${category.category} | ${category.caseCount} | ${formatNumber(category.retrievalPassRate)} | ${formatNumber(category.answerPassRate)} | ${formatNumber(category.averageConfidence)} | ${formatNumber(category.averageVisitedNodes)} |`
      );
    }

    lines.push(``);
  }

  lines.push(`## Cases`);
  lines.push(``);
  for (const entry of payload.cases) {
    lines.push(`### ${entry.id}`);
    lines.push(`- Category: ${entry.category}`);
    lines.push(`- Query: ${entry.query}`);
    lines.push(`- Retrieval: ${entry.retrieval.passed ? "pass" : "fail"} (${entry.retrieval.topResultTitle ?? "none"})`);
    lines.push(`- Answer: ${entry.answer.passed ? "pass" : "fail"} (confidence ${formatNumber(entry.answer.confidence)})`);
    lines.push(``);
  }

  return `${lines.join("\n").trim()}\n`;
}

export function renderComparisonMarkdown(payload) {
  const lines = [
    `# Mythos Comparison Report`,
    ``,
    `- Benchmark: ${payload.benchmark}`,
    `- Generated at: ${payload.generatedAt}`,
    `- Retrieval winner: ${strategyLabel(payload.winner.retrieval)}`,
    `- Answer winner: ${strategyLabel(payload.winner.answer)}`,
    `- Best retrieval baseline: ${strategyLabel(payload.winner.bestBaselineRetrieval)}`,
    `- Best answer baseline: ${strategyLabel(payload.winner.bestBaselineAnswer)}`,
    ``
  ];

  lines.push(`## Strategy Scoreboard`);
  lines.push(``);
  lines.push(`| Strategy | Retrieval pass rate | Answer pass rate | Avg confidence | Avg visited |`);
  lines.push(`| --- | ---: | ---: | ---: | ---: |`);

  for (const [strategy, stats] of Object.entries(payload.strategies ?? {})) {
    lines.push(
      `| ${strategyLabel(strategy)} | ${formatNumber(stats.retrievalPassRate)} | ${formatNumber(stats.answerPassRate)} | ${formatNumber(stats.averageConfidence)} | ${formatNumber(stats.averageVisitedNodes)} |`
    );
  }

  lines.push(``);

  if ((payload.categories ?? []).length > 0) {
    lines.push(`## Category Breakdown`);
    lines.push(``);
    for (const category of payload.categories) {
      lines.push(`### ${category.category}`);
      lines.push(`- Cases: ${category.caseCount}`);
      for (const [strategy, stats] of Object.entries(category.strategies ?? {})) {
        lines.push(
          `- ${strategyLabel(strategy)}: retrieval ${formatNumber(stats.retrievalPassRate)}, answer ${formatNumber(stats.answerPassRate)}, confidence ${formatNumber(stats.averageConfidence)}, visited ${formatNumber(stats.averageVisitedNodes)}`
        );
      }
      lines.push(``);
    }
  }

  lines.push(`## Cases`);
  lines.push(``);
  for (const entry of payload.cases) {
    lines.push(`### ${entry.id}`);
    lines.push(`- Category: ${entry.category}`);
    lines.push(`- Query: ${entry.query}`);
    lines.push(
      `- Mythos: retrieval ${entry.mythos.retrievalPassed ? "pass" : "fail"}, answer ${entry.mythos.answerPassed ? "pass" : "fail"}, top ${entry.mythos.topResultTitle ?? "none"}`
    );
    for (const [strategy, result] of Object.entries(entry.competitors ?? {})) {
      lines.push(
        `- ${strategyLabel(strategy)}: retrieval ${result.retrievalPassed ? "pass" : "fail"}, answer ${result.answerPassed ? "pass" : "fail"}, top ${result.topResultTitle ?? "none"}`
      );
    }
    lines.push(``);
  }

  return `${lines.join("\n").trim()}\n`;
}
