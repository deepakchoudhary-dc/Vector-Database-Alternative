import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { answerQuery, coerceModelConfidence } from "../src/lib/answerer.js";
import { inspectTree } from "../src/lib/baseline.js";
import { clearStoredDocuments, writeUploadedDocuments } from "../src/lib/corpus-store.js";
import { parseJsonContent } from "../src/lib/document-parsers.js";
import { compareStrategies, evaluateIndex } from "../src/lib/evaluator.js";
import { collectDocuments, collectDocumentsWithDiagnostics, writeJson } from "../src/lib/fs-documents.js";
import { buildIndex } from "../src/lib/indexer.js";
import { resolveLlmRuntimeConfig } from "../src/lib/llm-reasoner.js";
import { FixedWindowRateLimiter, normalizeAnswerRequest, normalizeBenchmarkRequest, normalizeRetrieveRequest, validateLlmBaseUrl } from "../src/lib/request-controls.js";
import { retrieve } from "../src/lib/retriever.js";

async function run() {
  {
    const documents = await collectDocuments("./examples");
    const paths = documents.map((document) => document.path);

    assert.ok(paths.every((filePath) => !/^[A-Za-z]:[\\/]/.test(filePath)));
    assert.ok(paths.some((filePath) => filePath.endsWith(".html")));
    assert.ok(paths.some((filePath) => filePath.endsWith(".rtf")));
    assert.ok(paths.some((filePath) => filePath.endsWith(".docx")));
    assert.ok(paths.some((filePath) => filePath.endsWith(".pdf")));
    assert.ok(documents.some((document) => document.text.includes("Vendor Risk Standard")));
    assert.ok(documents.some((document) => document.text.includes("Dormant Accounts")));
    assert.ok(documents.some((document) => document.text.includes("Incident Response Handbook")));
    assert.ok(documents.length >= 12);
  }

  {
    const index = buildIndex([
      {
        path: "/tmp/msa.md",
        text: `# Master Services Agreement

## Customer Data

Customer Data remains owned by the customer.

### Security Obligations

The provider must encrypt data at rest. The provider must maintain audit logs.`
      }
    ]);

    assert.equal(index.stats.documentCount, 1);
    assert.ok(index.stats.nodeCount >= 4);

    const root = index.documents[0];
    assert.equal(root.title, "Master Services Agreement");
    assert.equal(root.children[0].title, "Customer Data");
    assert.equal(root.children[0].children[0].kind, "paragraph");
    assert.equal(root.children[0].children[1].title, "Security Obligations");
  }

  {
    const index = buildIndex([
      {
        path: "/tmp/msa.md",
        text: `# Master Services Agreement

## Termination

The agreement may be terminated for material breach with thirty days notice.

## Survival

Confidentiality, limitation of liability, and payment obligations accrued before termination survive termination for three years.`
      }
    ]);

    const payload = await retrieve(index, "Which obligations survive termination?", {
      topK: 2,
      branchWidth: 2,
      maxVisits: 8,
      reasoner: "heuristic"
    });

    assert.ok(payload.results.length > 0);
    assert.equal(payload.results[0].breadcrumb.includes("Survival"), true);
    assert.ok(payload.results[0].matches.includes("survive") || payload.results[0].matches.includes("termination"));
  }

  {
    const index = buildIndex([
      {
        path: "/tmp/security.md",
        text: `# Production Security Policy

## Access Control

Production access is restricted to authorized personnel with a documented business need.

### Authentication

Personnel with production access must use phishing-resistant multi-factor authentication.

### Logging

All privileged commands and authentication events must be logged and reviewed each business day.`
      }
    ]);

    const payload = await retrieve(index, "What security controls are required for production access?", {
      topK: 3,
      branchWidth: 2,
      maxVisits: 8,
      reasoner: "heuristic"
    });

    assert.ok(payload.analysis.intents.includes("security"));
    assert.equal(payload.results[0].breadcrumb.includes("Access Control"), true);
  }

  {
    const index = buildIndex([
      {
        path: "/tmp/msa.md",
        text: `# Master Services Agreement

## Survival

Confidentiality, limitation of liability, and payment obligations accrued before termination survive termination for three years.

## Liability

Aggregate liability will not exceed fees paid in the preceding twelve months.`
      }
    ]);

    const payload = await answerQuery(index, "Which obligations survive termination and how long do they last?", {
      topK: 3,
      branchWidth: 2,
      maxVisits: 8,
      reasoner: "heuristic"
    });

    assert.ok(payload.answer.includes("three years"));
    assert.ok(payload.answer.includes("[1]"));
    assert.ok(payload.citations.length >= 1);
    assert.ok(!payload.answer.includes("fifteen days"));
    assert.ok(!payload.answer.includes("thirty days unless retention is required by law"));
  }

  {
    const index = buildIndex([
      {
        path: "/tmp/continuity.md",
        text: `# Business Continuity Plan

## Critical Recovery Objectives

The customer dashboard service has a recovery time objective of four hours.
The billing platform has a recovery time objective of twelve hours.
The core transaction database has a recovery point objective of fifteen minutes.
The analytics warehouse has a recovery point objective of twenty-four hours.`
      }
    ]);

    const payload = await answerQuery(index, "What is the recovery point objective for the core transaction database?", {
      topK: 3,
      branchWidth: 2,
      maxVisits: 8,
      reasoner: "heuristic"
    });

    assert.ok(payload.answer.includes("fifteen minutes"));
    assert.ok(!payload.answer.includes("twenty-four hours"));
    assert.ok(!payload.answer.includes("four hours"));
  }

  {
    const index = buildIndex([
      {
        path: "/tmp/msa.md",
        text: `# Master Services Agreement

## Liability

Aggregate liability will not exceed fees paid in the preceding twelve months.

## Survival

Payment obligations accrued before termination survive termination for three years.`
      },
      {
        path: "/tmp/security.md",
        text: `# Production Security Policy

## Access Control

Production access is restricted to authorized personnel with a documented business need.

### Authentication

Personnel with production access must use phishing-resistant multi-factor authentication.`
      }
    ]);

    const benchmark = {
      name: "test-benchmark",
      defaults: {
        topK: 3,
        branchWidth: 2,
        maxVisits: 8,
        reasoner: "heuristic"
      },
      cases: [
        {
          id: "liability-cap",
          query: "What caps liability under this agreement?",
          expectations: {
            expectedTitleIncludes: ["Liability"],
            expectedAnswerIncludes: ["not exceed", "twelve months"],
            minCitations: 1
          }
        },
        {
          id: "production-access",
          query: "What security controls are required for production access?",
          expectations: {
            expectedBreadcrumbIncludes: ["Access Control"],
            expectedAnswerIncludes: ["business need", "multi-factor authentication"],
            minCitations: 1
          }
        }
      ]
    };

    const payload = await evaluateIndex(index, benchmark, {});
    assert.equal(payload.stats.caseCount, 2);
    assert.equal(payload.stats.retrievalPassRate, 1);
    assert.equal(payload.stats.answerPassRate, 1);
  }

  {
    const index = buildIndex([
      {
        path: "/tmp/msa.md",
        text: `# Master Services Agreement

## Survival

Payment obligations accrued before termination survive termination for three years.`
      }
    ]);

    const benchmark = {
      name: "compare-benchmark",
      defaults: {
        topK: 3,
        branchWidth: 2,
        maxVisits: 8,
        reasoner: "heuristic"
      },
      cases: [
        {
          id: "survival",
          query: "Which obligations survive termination and how long do they last?",
          expectations: {
            expectedBreadcrumbIncludes: ["Survival"],
            expectedAnswerIncludes: ["three years"],
            minCitations: 1
          }
        }
      ]
    };

    const comparison = await compareStrategies(index, benchmark, {});
    assert.equal(comparison.cases.length, 1);
    assert.equal(comparison.winner.retrieval, "mythos");
    assert.ok(comparison.strategies["baseline-flat-node"]);

    const tree = inspectTree(index);
    assert.equal(tree.documents[0].title, "Master Services Agreement");
    assert.equal(tree.documents[0].children[0].title, "Survival");
  }

  {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mythos-upload-sanitize-"));
    try {
      const payload = Buffer.from("hello world", "utf8").toString("base64");
      const written = await writeUploadedDocuments(tempRoot, [
        {
          name: "safe.txt",
          relativePath: "../safe.txt",
          dataBase64: payload
        }
      ]);

      assert.equal(written.length, 1);
      assert.equal(written[0].relativePath, "safe.txt");
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }

  {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mythos-upload-invalid-base64-"));
    try {
      await assert.rejects(
        writeUploadedDocuments(tempRoot, [
          {
            name: "bad.txt",
            relativePath: "bad.txt",
            dataBase64: "not@@base64"
          }
        ]),
        /valid base64/i
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }

  {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mythos-upload-diagnostics-"));
    try {
      await writeUploadedDocuments(tempRoot, [
        {
          name: "valid.txt",
          relativePath: "valid.txt",
          dataBase64: Buffer.from("policy text", "utf8").toString("base64")
        },
        {
          name: "broken.docx",
          relativePath: "broken.docx",
          dataBase64: Buffer.from("not-a-zip", "utf8").toString("base64")
        }
      ]);

      const { documents, failures } = await collectDocumentsWithDiagnostics(tempRoot);
      assert.ok(documents.some((document) => document.path === "valid.txt"));
      assert.equal(failures.length, 1);
      assert.equal(failures[0].path, "broken.docx");
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }

  {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mythos-upload-file-size-"));
    try {
      const overLimitRawSize = 10 * 1024 * 1024 + 1;
      const overLimitBase64Size = Math.ceil(overLimitRawSize / 3) * 4;
      const oversizedPayload = "A".repeat(overLimitBase64Size);

      await assert.rejects(
        writeUploadedDocuments(tempRoot, [
          {
            name: "too-large.txt",
            relativePath: "too-large.txt",
            dataBase64: oversizedPayload
          }
        ]),
        /maximum file size/i
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }

  {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mythos-upload-file-count-"));
    try {
      const payload = Buffer.from("ok", "utf8").toString("base64");
      const files = Array.from({ length: 65 }, (_, index) => ({
        name: `file-${index}.txt`,
        relativePath: `batch/file-${index}.txt`,
        dataBase64: payload
      }));

      await assert.rejects(writeUploadedDocuments(tempRoot, files), /maximum 64 files/i);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }

  {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mythos-upload-clear-"));
    await fs.writeFile(path.join(tempRoot, "old.txt"), "old corpus", "utf8");
    await clearStoredDocuments(tempRoot);
    const entries = await fs.readdir(tempRoot);
    assert.deepEqual(entries, []);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }

  {
    const payload = normalizeRetrieveRequest({
      query: "What controls are required?",
      topK: 5,
      branchWidth: 3,
      maxVisits: 24,
      maxDepth: 7,
      reasoner: "heuristic"
    });
    assert.equal(payload.query, "What controls are required?");
    assert.equal(payload.topK, 5);
    assert.equal(payload.branchWidth, 3);
    assert.equal(payload.maxVisits, 24);
    assert.equal(payload.maxDepth, 7);
  }

  {
    await assert.rejects(
      Promise.resolve().then(() => normalizeRetrieveRequest({ query: " ", topK: 4, branchWidth: 3, maxVisits: 16, maxDepth: 5 })),
      /query is required/i
    );

    await assert.rejects(
      Promise.resolve().then(() => normalizeRetrieveRequest({ query: "ok", topK: 999, branchWidth: 3, maxVisits: 16, maxDepth: 5 })),
      /topK must be between/i
    );

    await assert.rejects(
      Promise.resolve().then(() => normalizeBenchmarkRequest({ reasoner: "smart" })),
      /reasoner must be/i
    );
  }

  {
    const answerPayload = normalizeAnswerRequest({
      query: "What are the obligations?",
      reasoner: "llm",
      evidenceLimit: 2
    });

    assert.equal(answerPayload.reasoner, "llm");
    assert.equal(answerPayload.evidenceLimit, 2);
    assert.equal(answerPayload.topK, 4);
  }

  {
    const limiter = new FixedWindowRateLimiter({ windowMs: 1000, maxRequests: 2 });
    limiter.consume("user-a", 0);
    limiter.consume("user-a", 100);

    await assert.rejects(
      Promise.resolve().then(() => limiter.consume("user-a", 200)),
      /too many requests/i
    );

    limiter.consume("user-a", 1200);
  }

  {
  {
    assert.equal(validateLlmBaseUrl("http://localhost:11434/v1"), "http://localhost:11434/v1");
    assert.equal(validateLlmBaseUrl("https://api.openai.com/v1"), "https://api.openai.com/v1");
    assert.equal(validateLlmBaseUrl("https://gateway.example.test/v1", new Set(["https://gateway.example.test"])), "https://gateway.example.test/v1");
    for (const unapprovedUrl of ["http://169.254.169.254/latest/meta-data", "http://127.0.0.1:3000", "https://attacker.example/v1", "file:///etc/passwd"]) {
      assert.throws(() => validateLlmBaseUrl(unapprovedUrl), /not an approved provider endpoint|HTTP\(S\)/i);
    }
  }

    const local = resolveLlmRuntimeConfig({
      baseUrl: "http://localhost:11434/v1",
      model: "qwen3:1.7b"
    });

    assert.equal(local.provider, "ollama");
    assert.equal(local.requiresApiKey, false);
    assert.equal(local.configured, true);
    assert.equal(local.model, "qwen3:1.7b");
  }

  {
    const remoteMock = resolveLlmRuntimeConfig({
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "ignored-key"
    });

    assert.equal(remoteMock.provider, "ollama");
    assert.equal(remoteMock.requiresApiKey, false);
    assert.equal(remoteMock.configured, true);
  }

  // Security: client-supplied LLM timeout is clamped, omission stays env-driven
  {
    const clamped = normalizeRetrieveRequest({ query: "ok", llm: { timeoutMs: 45000 } });
    assert.equal(clamped.llm.timeoutMs, 45000);

    const omitted = normalizeRetrieveRequest({ query: "ok", llm: {} });
    assert.equal(omitted.llm.timeoutMs, undefined);

    await assert.rejects(
      Promise.resolve().then(() => normalizeRetrieveRequest({ query: "ok", llm: { timeoutMs: 999999999 } })),
      /llm.timeoutMs must be between/i
    );

    await assert.rejects(
      Promise.resolve().then(() => normalizeRetrieveRequest({ query: "ok", llm: { timeoutMs: 5 } })),
      /llm.timeoutMs must be between/i
    );
  }

  // Security: non-numeric model confidence falls back instead of poisoning payloads with NaN
  {
    assert.equal(coerceModelConfidence(0.7, 0.42), 0.7);
    assert.equal(coerceModelConfidence(undefined, 0.42), 0.42);
    assert.equal(coerceModelConfidence("high", 0.42), 0.42);
    assert.equal(coerceModelConfidence(Number.NaN, 0.42), 0.42);
    assert.equal(coerceModelConfidence(5, 0.42), 1);
    assert.equal(coerceModelConfidence(-3, 0.42), 0);
  }

  // Integrity: node ids are unique across parents even for identical passages
  {
    const index = buildIndex([
      {
        path: "/tmp/duplicate-passages.md",
        text: `# Duplicate Passage Probe

## Alpha

See below.

Additional alpha context sentence follows the repeated opener here.

## Beta

See below.

Additional beta context sentence follows the repeated opener here.`
      }
    ]);

    const ids = [];
    const walk = (node) => {
      ids.push(node.id);
      node.children.forEach(walk);
    };
    index.documents.forEach(walk);

    assert.equal(new Set(ids).size, ids.length, "expected every node id to be unique");
    assert.ok(ids.every((id) => /^[0-9a-f]{16}$/.test(id)), "expected ids to be 64-bit hex digests");
  }

  // Integrity: documents whose text yields zero searchable tokens produce an explicit warning
  {
    const cjkSentence = "这是一段用于验证分词器行为的中文文本内容。";
    const index = buildIndex([
      {
        path: "/tmp/cjk.md",
        text: `# 中文文档

${cjkSentence.repeat(6)}`
      }
    ]);

    const warnings = index.documents[0].metadata.warnings;
    assert.ok(
      warnings.some((warning) => /no searchable terms/i.test(warning)),
      `expected a no-searchable-terms warning, got: ${JSON.stringify(warnings)}`
    );
  }

  // Security: deeply nested JSON fails with a bounded error instead of crashing the parser
  {
    const shallow = parseJsonContent(JSON.stringify({ alpha: { beta: [1, 2] } }));
    assert.ok(shallow.includes("alpha"));

    const deepInput = `${'{"nested":'.repeat(60)}null${"}".repeat(60)}`;
    assert.throws(() => parseJsonContent(deepInput), /maximum supported depth/i);
  }

  // Integrity: writeJson persists atomically and leaves no temp artifacts
  {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mythos-write-json-"));
    const target = path.join(tempRoot, "nested", "index.json");
    await writeJson(target, { ok: true, count: 2 });

    assert.deepEqual(JSON.parse(await fs.readFile(target, "utf8")), { ok: true, count: 2 });
    const siblings = await fs.readdir(path.dirname(target));
    assert.deepEqual(siblings, ["index.json"], "expected no leftover temp files");
    await fs.rm(tempRoot, { recursive: true, force: true });
  }


  // Edge case: empty document
  {
    const index = buildIndex([
      {
        path: "/tmp/empty.md",
        text: ""
      }
    ]);

    assert.equal(index.stats.documentCount, 1);
    assert.ok(index.stats.nodeCount >= 1);
  }

  // Edge case: single-paragraph document
  {
    const index = buildIndex([
      {
        path: "/tmp/single.md",
        text: "This is a single paragraph document without any headings or structure."
      }
    ]);

    assert.equal(index.stats.documentCount, 1);
    const payload = await retrieve(index, "What is this document about?", {
      topK: 3,
      branchWidth: 2,
      maxVisits: 8,
      reasoner: "heuristic"
    });
    assert.ok(payload.results.length >= 0);
    assert.ok(payload.stats.retrievalConfidence != null);
  }

  // Edge case: multi-document cross-doc retrieval
  {
    const index = buildIndex([
      {
        path: "/tmp/doc-a.md",
        text: `# Document A

## Topic Alpha

Alpha details about security requirements for cloud deployments.`
      },
      {
        path: "/tmp/doc-b.md",
        text: `# Document B

## Topic Beta

Beta details about compliance obligations and audit logging.`
      }
    ]);

    const payload = await retrieve(index, "What are the security and compliance requirements?", {
      topK: 4,
      branchWidth: 3,
      maxVisits: 16,
      reasoner: "heuristic"
    });

    assert.ok(payload.results.length > 0);
    const sources = new Set(payload.results.map((r) => r.sourcePath));
    assert.ok(sources.size >= 1);
  }

  // Metadata enrichment: wordCount, readingTime, childCount
  {
    const index = buildIndex([
      {
        path: "/tmp/enrichment.md",
        text: `# Enrichment Test

## Section One

This is the content of section one with several words for counting.

## Section Two

This is another section with more words for the word count test to validate.`
      }
    ]);

    const root = index.documents[0];
    assert.ok(root.wordCount > 0);
    assert.ok(root.readingTimeSeconds > 0);
    assert.ok(root.childCount >= 2);
    assert.equal(root.depth, 0);
    assert.ok(root.children[0].depth === 1);
  }

  // Retrieval confidence scoring
  {
    const index = buildIndex([
      {
        path: "/tmp/confidence.md",
        text: `# Confidence Policy

## Retention Period

All customer data must be retained for exactly seven years after contract termination.`
      }
    ]);

    const payload = await retrieve(index, "How long must customer data be retained?", {
      topK: 3,
      branchWidth: 2,
      maxVisits: 8,
      reasoner: "heuristic"
    });

    assert.ok(payload.stats.retrievalConfidence != null);
    assert.ok(payload.stats.retrievalConfidence >= 0);
    assert.ok(payload.stats.retrievalConfidence <= 1);
    assert.equal(payload.stats.iterativeDeepening, false);
  }

  // Answer with multi-document evidence
  {
    const index = buildIndex([
      {
        path: "/tmp/part-a.md",
        text: `# Part A

## Payment Terms

Payment is due within thirty days of invoice.`
      },
      {
        path: "/tmp/part-b.md",
        text: `# Part B

## Late Payment

A late payment penalty of two percent per month applies after the due date.`
      }
    ]);

    const payload = await answerQuery(index, "What are the payment terms and late penalties?", {
      topK: 4,
      branchWidth: 3,
      maxVisits: 12,
      reasoner: "heuristic"
    });

    assert.ok(payload.answer.includes("thirty days") || payload.answer.includes("two percent"));
    assert.ok(payload.citations.length >= 1);
  }

  // Adversarial: question with no answer in corpus
  {
    const index = buildIndex([
      {
        path: "/tmp/unrelated.md",
        text: `# Cooking Recipes

## Pasta Carbonara

Boil spaghetti in salted water. Combine eggs and pecorino.`
      }
    ]);

    const payload = await answerQuery(index, "What is the maximum liability cap?", {
      topK: 3,
      branchWidth: 2,
      maxVisits: 8,
      reasoner: "heuristic"
    });

    assert.ok(typeof payload.answer === "string");
    assert.ok(payload.confidence < 0.5);
  }

  console.log("All tests passed.");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
