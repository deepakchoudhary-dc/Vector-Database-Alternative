#!/usr/bin/env node

import { promises as fs } from "node:fs";
import path from "node:path";
import { collectDocuments, readJson, writeJson } from "./lib/fs-documents.js";
import { answerQuery } from "./lib/answerer.js";
import { compareStrategies, evaluateFromPaths } from "./lib/evaluator.js";
import { buildReasoningIndex } from "./lib/index-enricher.js";
import { renderComparisonMarkdown, renderEvaluationMarkdown } from "./lib/reporting.js";
import { retrieve } from "./lib/retriever.js";

function parseArgs(argv) {
  const args = { _: [] };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (!token.startsWith("--")) {
      args._.push(token);
      continue;
    }

    const key = token.slice(2);
    const next = argv[index + 1];

    if (!next || next.startsWith("--")) {
      args[key] = true;
      continue;
    }

    args[key] = next;
    index += 1;
  }

  return args;
}

function printUsage() {
  console.log(`Mythos Tree RAG

Usage:
  node src/cli.js build-index --input <dir-or-file> --output <index.json>
  node src/cli.js retrieve --index <index.json> --query "<question>" [--top-k 5] [--reasoner heuristic|llm]
  node src/cli.js answer --index <index.json> --query "<question>" [--top-k 5]
  node src/cli.js evaluate --index <index.json> --benchmark <benchmark.json> [--output report.json] [--markdown-output report.md]
  node src/cli.js compare --index <index.json> --benchmark <benchmark.json> [--output report.json] [--markdown-output report.md]
  node src/cli.js proof [--input ./examples] [--benchmark ./benchmarks/public-proof-benchmark.json] [--report-dir ./reports]
  node src/cli.js demo [--query "<question>"]
`);
}

async function writeTextFile(filePath, content) {
  const resolved = path.resolve(filePath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, content, "utf8");
}

function printResults(payload) {
  console.log(`Query: ${payload.query}`);
  console.log(`Visited nodes: ${payload.stats.visitedNodes}`);
  console.log("");

  if (payload.results.length === 0) {
    console.log("No results found.");
    return;
  }

  payload.results.forEach((result, index) => {
    console.log(`${index + 1}. ${result.title} [${result.kind}]`);
    console.log(`   Score: ${result.score.toFixed(3)}`);
    console.log(`   Source: ${result.sourcePath}`);
    console.log(`   Breadcrumb: ${result.breadcrumb.join(" > ")}`);
    if (result.lineStart || result.lineEnd) {
      console.log(`   Lines: ${result.lineStart ?? "?"} - ${result.lineEnd ?? "?"}`);
    }
    console.log(`   Matches: ${result.matches.join(", ") || "none"}`);
    console.log(`   Preview: ${result.contentPreview}`);
    console.log("");
  });

  console.log("Reasoning trace:");
  for (const step of payload.trace) {
    console.log(`- Step ${step.step}: ${step.parentTitle}`);
    console.log(`  Strategy: ${step.strategy}`);
    console.log(`  Why: ${step.rationale}`);
    console.log(
      `  Expanded: ${step.selected.map((entry) => `${entry.id}:${entry.score.toFixed(2)}`).join(", ") || "none"}`
    );
  }
}

function printAnswer(payload) {
  console.log(`Query: ${payload.query}`);
  console.log(`Confidence: ${payload.confidence.toFixed(3)}`);
  console.log(`Answer: ${payload.answer}`);
  console.log("");

  if (payload.citations.length > 0) {
    console.log("Citations:");
    payload.citations.forEach((citation) => {
      console.log(`- [${citation.number}] ${citation.title}`);
      console.log(`  Source: ${citation.sourcePath}`);
      console.log(`  Breadcrumb: ${citation.breadcrumb.join(" > ")}`);
      console.log(`  Lines: ${citation.lines}`);
      console.log(`  Snippet: ${citation.snippet}`);
    });
    console.log("");
  }

  if (payload.evidence.length > 0) {
    console.log("Evidence:");
    payload.evidence.forEach((item) => {
      console.log(`- [${item.citation}] ${item.text}`);
    });
    console.log("");
  }

  console.log(`Query intents: ${payload.analysis.intents.join(", ") || "none detected"}`);
  console.log(`Answer type: ${payload.analysis.answerType}`);
}

function printEvaluation(payload) {
  console.log(`Benchmark: ${payload.benchmark}`);
  console.log(`Cases: ${payload.stats.caseCount}`);
  console.log(`Retrieval pass rate: ${payload.stats.retrievalPassRate}`);
  console.log(`Answer pass rate: ${payload.stats.answerPassRate}`);
  console.log(`Average confidence: ${payload.stats.averageConfidence}`);
  console.log(`Average visited nodes: ${payload.stats.averageVisitedNodes}`);
  console.log("");

  payload.cases.forEach((entry) => {
    console.log(`- ${entry.id}: retrieval=${entry.retrieval.passed ? "pass" : "fail"}, answer=${entry.answer.passed ? "pass" : "fail"}`);
    console.log(`  Query: ${entry.query}`);
    console.log(`  Top result: ${entry.retrieval.topResultTitle ?? "none"}`);
    console.log(`  Confidence: ${entry.answer.confidence}`);
  });
}

function printComparison(payload) {
  console.log(`Benchmark: ${payload.benchmark}`);
  console.log(`Mythos retrieval pass rate: ${payload.mythos.retrievalPassRate}`);
  console.log(`Flat chunk retrieval pass rate: ${payload.baseline.retrievalPassRate}`);
  console.log(`Flat node retrieval pass rate: ${payload.baselines.flatNode.retrievalPassRate}`);
  console.log(`Mythos answer pass rate: ${payload.mythos.answerPassRate}`);
  console.log(`Flat chunk answer pass rate: ${payload.baseline.answerPassRate}`);
  console.log(`Flat node answer pass rate: ${payload.baselines.flatNode.answerPassRate}`);
  console.log(`Retrieval winner: ${payload.winner.retrieval}`);
  console.log(`Answer winner: ${payload.winner.answer}`);
  console.log(`Best retrieval baseline: ${payload.winner.bestBaselineRetrieval}`);
  console.log(`Best answer baseline: ${payload.winner.bestBaselineAnswer}`);
  console.log("");

  payload.cases.forEach((entry) => {
    console.log(`- ${entry.id}`);
    console.log(`  Mythos: retrieval=${entry.mythos.retrievalPassed}, answer=${entry.mythos.answerPassed}, top=${entry.mythos.topResultTitle}`);
    console.log(`  Flat chunk: retrieval=${entry.competitors["baseline-flat-chunk"].retrievalPassed}, answer=${entry.competitors["baseline-flat-chunk"].answerPassed}, top=${entry.competitors["baseline-flat-chunk"].topResultTitle}`);
    console.log(`  Flat node: retrieval=${entry.competitors["baseline-flat-node"].retrievalPassed}, answer=${entry.competitors["baseline-flat-node"].answerPassed}, top=${entry.competitors["baseline-flat-node"].topResultTitle}`);
  });
}

async function runBuildIndex(args) {
  if (!args.input || !args.output) {
    throw new Error("build-index requires --input and --output.");
  }

  const documents = await collectDocuments(args.input);

  if (documents.length === 0) {
    throw new Error("No supported documents found. See README.md for the supported document formats.");
  }

  const index = await buildReasoningIndex(documents, {
    mode: args["index-mode"] ?? args.indexMode ?? "auto"
  });
  await writeJson(args.output, index);

  console.log(`Indexed ${index.stats.documentCount} document(s) into ${args.output}`);
  console.log(`Nodes: ${index.stats.nodeCount}`);
  console.log(`Max depth: ${index.stats.maxDepth}`);
}

async function runRetrieve(args) {
  if (!args.index || !args.query) {
    throw new Error("retrieve requires --index and --query.");
  }

  const index = await readJson(args.index);
  const payload = await retrieve(index, args.query, {
    topK: args["top-k"] ?? args.topK,
    branchWidth: args["branch-width"] ?? args.branchWidth,
    documentLimit: args["document-limit"] ?? args.documentLimit,
    maxVisits: args["max-visits"] ?? args.maxVisits,
    maxDepth: args["max-depth"] ?? args.maxDepth,
    reasoner: args.reasoner ?? "auto"
  });

  if (args.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  printResults(payload);
}

async function runAnswer(args) {
  if (!args.index || !args.query) {
    throw new Error("answer requires --index and --query.");
  }

  const index = await readJson(args.index);
  const payload = await answerQuery(index, args.query, {
    topK: args["top-k"] ?? args.topK,
    branchWidth: args["branch-width"] ?? args.branchWidth,
    documentLimit: args["document-limit"] ?? args.documentLimit,
    maxVisits: args["max-visits"] ?? args.maxVisits,
    maxDepth: args["max-depth"] ?? args.maxDepth,
    reasoner: args.reasoner ?? "auto",
    evidenceLimit: args["evidence-limit"] ?? args.evidenceLimit
  });

  if (args.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  printAnswer(payload);

  if (args["with-trace"]) {
    console.log("");
    printResults(payload.retrieval);
  }
}

async function runEvaluate(args) {
  if (!args.index || !args.benchmark) {
    throw new Error("evaluate requires --index and --benchmark.");
  }

  const payload = await evaluateFromPaths(
    {
      indexPath: args.index,
      benchmarkPath: args.benchmark
    },
    {
      topK: args["top-k"] ?? args.topK,
      branchWidth: args["branch-width"] ?? args.branchWidth,
      maxVisits: args["max-visits"] ?? args.maxVisits,
      reasoner: args.reasoner ?? "heuristic"
    }
  );

  if (args.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (args.output) {
    await writeJson(args.output, payload);
  }

  if (args["markdown-output"] || args.markdownOutput) {
    await writeTextFile(args["markdown-output"] ?? args.markdownOutput, renderEvaluationMarkdown(payload));
  }

  printEvaluation(payload);
}

async function runCompare(args) {
  if (!args.index || !args.benchmark) {
    throw new Error("compare requires --index and --benchmark.");
  }

  const [index, benchmark] = await Promise.all([readJson(args.index), readJson(args.benchmark)]);
  const payload = await compareStrategies(index, benchmark, {
    topK: args["top-k"] ?? args.topK,
    branchWidth: args["branch-width"] ?? args.branchWidth,
    maxVisits: args["max-visits"] ?? args.maxVisits,
    reasoner: args.reasoner ?? "heuristic"
  });

  if (args.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (args.output) {
    await writeJson(args.output, payload);
  }

  if (args["markdown-output"] || args.markdownOutput) {
    await writeTextFile(args["markdown-output"] ?? args.markdownOutput, renderComparisonMarkdown(payload));
  }

  printComparison(payload);
}

async function runProof(args) {
  const inputPath = args.input ?? "./examples";
  const benchmarkPath = args.benchmark ?? "./benchmarks/public-proof-benchmark.json";
  const indexPath = args.index ?? "./var/proof-index.json";
  const reportDir = args["report-dir"] ?? args.reportDir ?? "./reports";
  const documents = await collectDocuments(inputPath);
  const index = await buildReasoningIndex(documents, {
    mode: args["index-mode"] ?? args.indexMode ?? "extractive"
  });
  await writeJson(indexPath, index);

  const evaluation = await evaluateFromPaths(
    {
      indexPath,
      benchmarkPath
    },
    {
      topK: args["top-k"] ?? args.topK,
      branchWidth: args["branch-width"] ?? args.branchWidth,
      maxVisits: args["max-visits"] ?? args.maxVisits,
      reasoner: args.reasoner ?? "heuristic"
    }
  );
  const benchmark = await readJson(benchmarkPath);
  const comparison = await compareStrategies(index, benchmark, {
    topK: args["top-k"] ?? args.topK,
    branchWidth: args["branch-width"] ?? args.branchWidth,
    maxVisits: args["max-visits"] ?? args.maxVisits,
    reasoner: args.reasoner ?? "heuristic"
  });

  await writeJson(`${reportDir}/evaluation.json`, evaluation);
  await writeJson(`${reportDir}/comparison.json`, comparison);
  await writeTextFile(`${reportDir}/evaluation.md`, renderEvaluationMarkdown(evaluation));
  await writeTextFile(`${reportDir}/comparison.md`, renderComparisonMarkdown(comparison));

  console.log(`Built proof bundle in ${reportDir}`);
  console.log(`Indexed ${index.stats.documentCount} document(s) from ${inputPath}`);
  console.log(`Benchmark: ${benchmark.name}`);
  console.log(`Mythos retrieval pass rate: ${comparison.strategies.mythos.retrievalPassRate}`);
  console.log(`Best baseline retrieval pass rate: ${comparison.strategies[comparison.winner.bestBaselineRetrieval]?.retrievalPassRate ?? 0}`);
  console.log(`Mythos answer pass rate: ${comparison.strategies.mythos.answerPassRate}`);
  console.log(`Best baseline answer pass rate: ${comparison.strategies[comparison.winner.bestBaselineAnswer]?.answerPassRate ?? 0}`);
}

async function runDemo(args) {
  const documents = await collectDocuments("./examples");
  const index = await buildReasoningIndex(documents, {
    mode: args["index-mode"] ?? args.indexMode ?? "auto"
  });
  const query = args.query ?? "Which obligations survive termination and how long do they last?";
  if (args.answer) {
    const payload = await answerQuery(index, query, {
      topK: 4,
      branchWidth: 3,
      maxVisits: 16,
      reasoner: args.reasoner ?? "auto"
    });
    printAnswer(payload);
    return;
  }

  const payload = await retrieve(index, query, {
    topK: 3,
    branchWidth: 3,
    maxVisits: 16,
    reasoner: args.reasoner ?? "auto"
  });

  printResults(payload);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);

  if (!command || command === "help" || command === "--help") {
    printUsage();
    return;
  }

  if (command === "build-index") {
    await runBuildIndex(args);
    return;
  }

  if (command === "retrieve") {
    await runRetrieve(args);
    return;
  }

  if (command === "answer") {
    await runAnswer(args);
    return;
  }

  if (command === "evaluate") {
    await runEvaluate(args);
    return;
  }

  if (command === "compare") {
    await runCompare(args);
    return;
  }

  if (command === "proof") {
    await runProof(args);
    return;
  }

  if (command === "demo") {
    await runDemo(args);
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
