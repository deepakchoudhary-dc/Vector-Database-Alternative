import test from "node:test";
import assert from "node:assert/strict";
import { buildIndex } from "../src/lib/indexer.js";

test("buildIndex creates document, section, and paragraph hierarchy", () => {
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
});
