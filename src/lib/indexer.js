import { extractiveSummary, normalizeWhitespace, preview, splitIntoParagraphs, splitIntoSentences, stableHash, tokenize, topKeywords } from "./text-core.js";

const PAGE_MARKER = /^<!--\s*mythos-page:(\d+)\s*-->$/i;

function createNode({
  kind,
  title,
  level,
  content = "",
  sourcePath,
  lineStart = null,
  lineEnd = null,
  pageStart = null,
  pageEnd = null,
  parentId = null,
  ordinal = 0,
  metadata = null
}) {
  const base = `${sourcePath}:${kind}:${level}:${ordinal}:${parentId ?? "root"}:${title}`;

  return {
    id: stableHash(base),
    kind,
    title: title?.trim() || "Untitled",
    level,
    content: normalizeWhitespace(content),
    summary: "",
    keywords: [],
    breadcrumb: [],
    sourcePath,
    lineStart,
    lineEnd,
    pageStart,
    pageEnd,
    parentId,
    metadata,
    children: []
  };
}

function detectHeading(line) {
  const markdown = line.match(/^(#{1,6})\s+(.+?)\s*$/);
  if (markdown) {
    return {
      level: markdown[1].length,
      title: markdown[2].trim()
    };
  }

  const numbered = line.match(/^(\d+(?:\.\d+){0,5})[\])\.]?\s+(.+?)\s*$/);
  if (numbered) {
    const depth = numbered[1].split(".").length;
    return {
      level: Math.max(1, Math.min(depth, 6)),
      title: numbered[2].trim()
    };
  }

  const roman = line.match(/^([IVXLCDM]{1,8})[\])\.]?\s+(.+?)\s*$/);
  if (roman && line.length < 120) {
    return {
      level: 1,
      title: roman[2].trim()
    };
  }

  const uppercase = line.trim();
  const upperRatio = uppercase.length === 0 ? 0 : uppercase.replace(/[^A-Z]/g, "").length / uppercase.length;
  if (
    uppercase.length > 4 &&
    uppercase.length < 90 &&
    upperRatio > 0.65 &&
    !uppercase.endsWith(".") &&
    !uppercase.startsWith("-") &&
    !uppercase.startsWith("*")
  ) {
    return {
      level: 1,
      title: uppercase
    };
  }

  return null;
}

function chooseDocumentTitle(path, text) {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !PAGE_MARKER.test(line));
  const firstLine = lines[0];
  const heading = firstLine ? detectHeading(firstLine) : null;

  if (heading && heading.level === 1) {
    const titleParts = [];
    for (const line of lines.slice(0, 5)) {
      const candidate = detectHeading(line);
      if (!candidate || candidate.level !== 1) {
        break;
      }
      titleParts.push(candidate.title);
      if (titleParts.join(" ").length > 120) {
        break;
      }
    }
    if (titleParts.length === 1) {
      return heading.title;
    }

    const fileName = path.split(/[\\/]/).pop() ?? path;
    return fileName
      .replace(/\.[^.]+$/, "")
      .replace(/^[-_.\s]+/, "")
      .replace(/[-_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  if (firstLine && firstLine.length < 100) {
    return firstLine;
  }

  const fileName = path.split(/[\\/]/).pop() ?? path;
  return fileName.replace(/\.[^.]+$/, "");
}

function attachSectionContent(node, rawLines, fallbackLineStart = null, fallbackLineEnd = null) {
  const content = normalizeWhitespace(rawLines.map((entry) => entry.text).join("\n"));

  if (!content) {
    return;
  }

  node.content = normalizeWhitespace([node.content, content].filter(Boolean).join("\n\n"));
  node.lineStart = node.lineStart ?? fallbackLineStart;
  node.lineEnd = fallbackLineEnd ?? node.lineEnd;
  node.pageStart = node.pageStart ?? rawLines.find((entry) => entry.pageNumber)?.pageNumber ?? null;
  node.pageEnd = [...rawLines].reverse().find((entry) => entry.pageNumber)?.pageNumber ?? node.pageEnd;
}

function passageTitle(parentTitle, paragraph, index) {
  const sentence = splitIntoSentences(paragraph)[0] ?? paragraph;
  const normalized = preview(sentence.replace(/^[-*\u2022]\s*/, ""), 86);
  if (normalized && normalized.toLowerCase() !== parentTitle.toLowerCase()) {
    return normalized;
  }

  return `${parentTitle} - passage ${index + 1}`;
}

function splitLongParagraph(paragraph, targetLength = 1400) {
  if (paragraph.length <= targetLength) {
    return [paragraph];
  }

  const sentences = splitIntoSentences(paragraph);
  if (sentences.length <= 1) {
    const parts = [];
    for (let offset = 0; offset < paragraph.length; offset += targetLength) {
      parts.push(paragraph.slice(offset, offset + targetLength).trim());
    }
    return parts.filter(Boolean);
  }

  const passages = [];
  let current = [];
  let currentLength = 0;

  for (const sentence of sentences) {
    if (current.length > 0 && currentLength + sentence.length > targetLength) {
      passages.push(current.join(" "));
      current = [];
      currentLength = 0;
    }
    current.push(sentence);
    currentLength += sentence.length + 1;
  }

  if (current.length > 0) {
    passages.push(current.join(" "));
  }

  return passages;
}

function materializeParagraphLeaves(node) {
  for (const child of node.children) {
    materializeParagraphLeaves(child);
  }

  if (!node.content) {
    return;
  }

  const paragraphs = splitIntoParagraphs(node.content).flatMap((paragraph) => splitLongParagraph(paragraph));
  const shouldExplodeIntoParagraphs = node.children.length > 0 || paragraphs.length > 1 || node.content.length > 900;

  if (!shouldExplodeIntoParagraphs) {
    return;
  }

  const paragraphChildren = paragraphs.map((paragraph, index) =>
    createNode({
      kind: "paragraph",
      title: passageTitle(node.title, paragraph, index),
      level: node.level + 1,
      content: paragraph,
      sourcePath: node.sourcePath,
      pageStart: node.pageStart,
      pageEnd: node.pageEnd,
      parentId: node.id,
      ordinal: index + 1
    })
  );

  node.children = [...paragraphChildren, ...node.children];
  node.content = "";
}

function createSummary(node) {
  if (node.kind === "paragraph") {
    return preview(extractiveSummary(node.content, 2), 220);
  }

  const lead = node.content ? preview(extractiveSummary(node.content, 2), 180) : "";
  const childTopics = node.children.slice(0, 5).map((child) => child.title).join("; ");
  const keywords = node.keywords.slice(0, 6).join(", ");
  const parts = [lead, childTopics ? `Topics: ${childTopics}.` : "", keywords ? `Keywords: ${keywords}.` : ""].filter(Boolean);

  return preview(parts.join(" "), 260);
}

function hydrateMetadata(node, breadcrumb = []) {
const MAX_CHILD_METADATA_CONTEXT = 12;

function childMetadataContext(children) {
  const sampled = children.slice(0, MAX_CHILD_METADATA_CONTEXT);
  const titles = sampled.map((child) => child.title).join(" ");
  const summaries = sampled.map((child) => child.summary).join(" ");
  const omitted = children.length - sampled.length;
  const coverageNote = omitted > 0 ? `${omitted} additional child sections are indexed separately.` : "";

  return [titles, summaries, coverageNote].filter(Boolean).join(" ");
}

  const nextBreadcrumb = [...breadcrumb, node.title];

  for (const child of node.children) {
    hydrateMetadata(child, nextBreadcrumb);
  }

  const rawText = [node.title, node.content, childMetadataContext(node.children)].filter(Boolean).join(" ");

  node.breadcrumb = nextBreadcrumb;
  node.keywords = topKeywords(rawText, 10);
  node.summary = createSummary(node);

  const ownWords = (node.content ?? "").split(/\s+/).filter(Boolean).length;
  const childWords = node.children.reduce((sum, child) => sum + (child.wordCount ?? 0), 0);
  node.wordCount = ownWords + childWords;
  node.readingTimeSeconds = Math.ceil(node.wordCount / 3.5);
  node.childCount = node.children.length;
  node.depth = nextBreadcrumb.length - 1;
}

function assessTextQuality(text, metadata = {}) {
  const normalized = normalizeWhitespace(text);
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const suspiciousSingleLetters = tokens.filter((token) => /^[A-Z0-9]$/.test(token)).length;
  const replacementCharacters = (normalized.match(/\uFFFD/g) ?? []).length;
  const warnings = [...(metadata.warnings ?? [])];

  if (normalized.length < 80) {
    warnings.push("Very little extractable text was found. The file may be scanned, image-only, or empty.");
  }

  if (tokens.length >= 40 && suspiciousSingleLetters / tokens.length > 0.18) {
    warnings.push("Extracted text contains many isolated glyphs and may require OCR or a different source file.");
  }

  if (replacementCharacters > 3) {
    warnings.push("Extracted text contains invalid replacement characters.");
  }

  if (normalized.length >= 80 && tokenize(normalized).length === 0) {
    warnings.push("No searchable terms were extracted. The text may use a script the tokenizer does not support, so the document will not match queries.");
  }

  return {
    characterCount: normalized.length,
    tokenCount: tokens.length,
    pageCount: metadata.pageCount ?? null,
    parser: metadata.parser ?? "unknown",
    warnings: [...new Set(warnings)]
  };
}

function flatten(node, output) {
  output.push(node);

  for (const child of node.children) {
    flatten(child, output);
  }
}

export function buildDocumentTree(document) {
  const text = normalizeWhitespace(document.text);
  const title = chooseDocumentTitle(document.path, text);
  const diagnostics = assessTextQuality(text, document.metadata);
  const root = createNode({
    kind: "document",
    title,
    level: 0,
    content: "",
    sourcePath: document.path,
    ordinal: 0,
    metadata: diagnostics
  });

  const lines = text.split("\n");
  const stack = [root];
  let currentNode = root;
  let pendingBody = [];
  let sectionOrdinal = 0;
  let consumedTitleHeading = false;
  let headingLevelOffset = 0;
  let currentPage = null;

  function flushPendingBody() {
    if (pendingBody.length === 0) {
      return;
    }

    const lineStart = pendingBody[0].lineNumber;
    const lineEnd = pendingBody[pendingBody.length - 1].lineNumber;
    attachSectionContent(currentNode, pendingBody, lineStart, lineEnd);
    pendingBody = [];
  }

  lines.forEach((line, lineIndex) => {
    const trimmedLine = line.trim();
    const pageMarker = trimmedLine.match(PAGE_MARKER);
    if (pageMarker) {
      flushPendingBody();
      currentPage = Number(pageMarker[1]);
      root.pageStart = root.pageStart ?? currentPage;
      root.pageEnd = currentPage;
      return;
    }

    if (!trimmedLine && pendingBody.length === 0) {
      return;
    }

    const heading = detectHeading(trimmedLine);

    if (heading) {
      const firstHeadingIsTitle =
        !consumedTitleHeading &&
        lineIndex < 4 &&
        heading.level === 1 &&
        heading.title === title &&
        root.children.length === 0 &&
        pendingBody.length === 0;

      if (firstHeadingIsTitle) {
        consumedTitleHeading = true;
        headingLevelOffset = heading.level;
        return;
      }

      flushPendingBody();

      const normalizedLevel = Math.max(1, heading.level - headingLevelOffset);

      while (stack.length > 1 && stack[stack.length - 1].level >= normalizedLevel) {
        stack.pop();
      }

      const parent = stack[stack.length - 1] ?? root;
      const section = createNode({
        kind: "section",
        title: heading.title,
        level: normalizedLevel,
        sourcePath: document.path,
        lineStart: lineIndex + 1,
        pageStart: currentPage,
        pageEnd: currentPage,
        parentId: parent.id,
        ordinal: ++sectionOrdinal
      });

      parent.children.push(section);
      currentNode = section;
      stack.push(section);
      return;
    }

    pendingBody.push({
      text: line,
      lineNumber: lineIndex + 1,
      pageNumber: currentPage
    });
  });

  flushPendingBody();

  if (root.children.length === 0 && !root.content) {
    root.content = text;
    root.lineStart = 1;
    root.lineEnd = lines.length;
  }

  materializeParagraphLeaves(root);
  hydrateMetadata(root, []);

  return root;
}

export function buildIndex(documents) {
  const roots = documents.map((document) => buildDocumentTree(document));
  const nodes = [];

  for (const root of roots) {
    flatten(root, nodes);
  }

  const maxDepth = nodes.reduce((value, node) => Math.max(value, node.level), 0);

  return {
    version: "1.0.0",
    strategy: "vectorless-reasoning-tree",
    generatedAt: new Date().toISOString(),
    stats: {
      documentCount: roots.length,
      nodeCount: nodes.length,
      maxDepth,
      pageCount: roots.reduce((sum, root) => sum + Number(root.metadata?.pageCount ?? 0), 0),
      warningCount: roots.reduce((sum, root) => sum + (root.metadata?.warnings?.length ?? 0), 0)
    },
    documents: roots
  };
}
