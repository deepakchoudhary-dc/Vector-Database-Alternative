# Mythos Tree RAG

Mythos Tree RAG is a vectorless retrieval system for long professional documents. Instead of flattening documents into arbitrary chunks and ranking them by embedding similarity, it builds a document table-of-contents tree and performs guided tree search over that structure.

The design goal is simple:

- No vector database
- No blind chunk similarity
- Retrieval decisions that can be traced and inspected
- A search process that behaves more like an expert navigating a complex document

## What It Does

1. Builds a hierarchical index from long-form documents.
2. Creates node-level summaries and keywords for every section.
3. Analyzes each query for intent, answer type, and domain cues.
4. Performs reasoning-based retrieval by traversing the tree top-down.
5. Produces a decision trace showing why branches were expanded or ignored.
6. Synthesizes evidence-backed answers with citations.

## Why This Exists

Traditional vector retrieval is often good at semantic resemblance and bad at actual relevance. That gap gets worse for contracts, policies, technical specifications, compliance documents, enterprise runbooks, and research-heavy professional writing.

These domains demand structure-aware navigation and multi-step reasoning. This project makes the document outline itself the index, then searches through that outline.

## Architecture

### 1. Structural Indexing

The indexer:

- detects headings in Markdown and common numbered professional document formats
- preserves section hierarchy
- converts section bodies into natural paragraph leaves when useful
- computes summaries, keywords, breadcrumbs, and trace metadata

This is not fixed-window chunking. Leaf nodes are discourse units derived from document structure.

### 2. Reasoned Tree Search

The retriever:

- starts at the document root
- analyzes the query for intent, concepts, and answer shape
- ranks child nodes for relevance to the query
- expands only the most promising branches
- keeps a trace of every expansion decision
- returns the most relevant leaf or section nodes

Two reasoning modes are included:

- `heuristic`: deterministic lexical-structural scoring with explanations
- `llm`: OpenAI-compatible branch ranking through `fetch`

If no LLM credentials are configured, the system still works in heuristic mode.

### 3. Answer Synthesis

The answerer:

- takes the highest-confidence retrieved nodes
- extracts the most relevant evidence sentences
- prefers answer-shaped evidence such as durations, obligations, exceptions, and limits
- returns a cited answer with supporting snippets and section breadcrumbs

This keeps retrieval and answer generation auditable instead of opaque.

## Supported Inputs

Current zero-dependency ingestion supports:

- `.md`
- `.txt`
- `.text`
- `.html`
- `.htm`
- `.rtf`
- `.docx`
- `.pdf`

DOCX and PDF ingestion are implemented with zero external runtime dependencies. PDF support is intentionally focused on text-based professional PDFs and layout-light exports rather than scanned images.

## Quick Start

### Build an index

```bash
npm run build-index -- --input ./examples --output ./var/index.json
```

### Query the index

```bash
npm run retrieve -- --index ./var/index.json --query "Which obligations survive termination?" --top-k 3
```

### Generate a cited answer

```bash
npm run answer -- --index ./var/index.json --query "Which obligations survive termination and how long do they last?"
```

### Run the benchmark suite

```bash
npm run evaluate -- --index ./var/index.json --benchmark ./benchmarks/public-proof-benchmark.json
```

### Compare Mythos against flat chunk and flat node baselines

```bash
npm run compare -- --index ./var/index.json --benchmark ./benchmarks/public-proof-benchmark.json
```

### Generate a proof bundle

```bash
npm run proof
```

### Run the demo

```bash
npm run demo -- --query "What security controls are required for production access?"
```

### Launch the local control room

```bash
npm run serve
```

Then open `http://localhost:3030`.

## LLM Mode

Set these environment variables to let an LLM reason over branch choices:

```bash
set LLM_API_KEY=your_key
set LLM_BASE_URL=https://api.openai.com/v1
set LLM_MODEL=gpt-4.1-mini
```

Then run retrieval with:

```bash
npm run retrieve -- --index ./var/index.json --query "What caps liability?" --reasoner llm
```

The client is OpenAI-compatible by design, so it also works with compatible providers and gateways.

## Output Shape

Retrieval returns:

- ranked result nodes
- section breadcrumbs
- previews of supporting text
- a full reasoning trace of branch decisions

This makes the system explainable by construction.

Answer generation returns:

- the final answer
- confidence score
- inline citation ids
- cited snippets
- the underlying retrieval payload

Evaluation returns:

- per-query retrieval pass/fail
- per-query answer pass/fail
- average confidence
- average visited nodes
- a simple benchmark scoreboard for regression tracking

Comparison returns:

- Mythos benchmark metrics
- flat chunk baseline metrics
- flat node baseline metrics
- winner summaries for retrieval and answer quality
- category-by-category scoreboards
- per-case side-by-side results

## Benchmarking

The repository includes a starter benchmark at `benchmarks/showcase-benchmark.json`.
The fuller evaluation suite lives at `benchmarks/full-corpus-benchmark.json`.
The public proof suite lives at `benchmarks/public-proof-benchmark.json`.

Each case can assert:

- expected result titles
- expected breadcrumb fragments
- expected match terms
- expected answer substrings
- forbidden answer substrings
- minimum citation count
- minimum confidence

This gives the project a simple but useful regression harness for retrieval quality.

The expanded local corpus currently includes fourteen professional documents across:

- contracts and data processing
- security and identity
- vendor risk and procurement
- continuity and disaster recovery
- privacy retention
- support operations
- acceptable use
- incident response
- records disposition

The public proof benchmark currently covers forty-four queries over that corpus.

## Corpus Regeneration

Two example DOCX files are generated from source markdown in `docx-src/`.
Two example PDF files are generated from source markdown in `pdf-src/`.

To regenerate them:

```bash
npm run seed-docx
npm run seed-pdf
```

To generate a full report bundle:

```bash
npm run proof
```

This writes a fresh proof index to `./var/` and fresh evaluation and comparison reports to `./reports/` in both JSON and Markdown.

## Local Server

The local web app is a zero-dependency Node server. It exposes:

- `POST /api/build-index`
- `POST /api/upload-documents`
- `POST /api/load-demo`
- `POST /api/clear-corpus`
- `POST /api/retrieve`
- `POST /api/answer`
- `POST /api/evaluate`
- `POST /api/compare`
- `POST /api/tree`
- `GET /api/status`

The UI is designed as a single control room for:

- building indexes
- running retrieval
- generating cited answers
- running benchmark evaluations
- comparing Mythos to flat chunk and flat node baselines
- inspecting the document tree directly
