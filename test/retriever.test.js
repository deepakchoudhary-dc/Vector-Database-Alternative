import test from "node:test";
import assert from "node:assert/strict";
import { buildIndex } from "../src/lib/indexer.js";
import { retrieve } from "../src/lib/retriever.js";

test("retrieve finds the survival section for a termination query", async () => {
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
});
