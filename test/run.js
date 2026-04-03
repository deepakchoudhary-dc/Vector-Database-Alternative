import assert from "node:assert/strict";
import { answerQuery } from "../src/lib/answerer.js";
import { inspectTree } from "../src/lib/baseline.js";
import { compareStrategies, evaluateIndex } from "../src/lib/evaluator.js";
import { collectDocuments } from "../src/lib/fs-documents.js";
import { buildIndex } from "../src/lib/indexer.js";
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

  console.log("All tests passed.");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
