import { extractiveSummary, normalizeWhitespace, preview, splitIntoParagraphs, stableHash, topKeywords } from "./text-core.js";

function createNode({ kind, title, level, content = "", sourcePath, lineStart = null, lineEnd = null, parentId = null, ordinal = 0 }) {
  const base = `${sourcePath}:${kind}:${level}:${ordinal}:${title}`;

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
    parentId,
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
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const firstLine = lines[0];
  const heading = firstLine ? detectHeading(firstLine) : null;

  if (heading && heading.level === 1) {
    return heading.title;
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

  node.content = content;
  node.lineStart = node.lineStart ?? fallbackLineStart;
  node.lineEnd = fallbackLineEnd ?? node.lineEnd;
}

function materializeParagraphLeaves(node) {
  for (const child of node.children) {
    materializeParagraphLeaves(child);
  }

  if (!node.content) {
    return;
  }

  const paragraphs = splitIntoParagraphs(node.content);
  const shouldExplodeIntoParagraphs = node.children.length > 0 || paragraphs.length > 1 || node.content.length > 900;

  if (!shouldExplodeIntoParagraphs) {
    return;
  }

  const paragraphChildren = paragraphs.map((paragraph, index) =>
    createNode({
      kind: "paragraph",
      title: `${node.title} paragraph ${index + 1}`,
      level: node.level + 1,
      content: paragraph,
      sourcePath: node.sourcePath,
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
  const nextBreadcrumb = [...breadcrumb, node.title];

  for (const child of node.children) {
    hydrateMetadata(child, nextBreadcrumb);
  }

  const childTitles = node.children.map((child) => child.title).join(" ");
  const childSummaries = node.children.map((child) => child.summary).join(" ");
  const rawText = [node.title, node.content, childTitles, childSummaries].filter(Boolean).join(" ");

  node.breadcrumb = nextBreadcrumb;
  node.keywords = topKeywords(rawText, 10);
  node.summary = createSummary(node);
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
  const root = createNode({
    kind: "document",
    title,
    level: 0,
    content: "",
    sourcePath: document.path,
    ordinal: 0
  });

  const lines = text.split("\n");
  const stack = [root];
  let currentNode = root;
  let pendingBody = [];
  let sectionOrdinal = 0;
  let consumedTitleHeading = false;
  let headingLevelOffset = 0;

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
    const heading = detectHeading(line.trim());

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

      while (stack.length > normalizedLevel) {
        stack.pop();
      }

      const parent = stack[stack.length - 1] ?? root;
      const section = createNode({
        kind: "section",
        title: heading.title,
        level: normalizedLevel,
        sourcePath: document.path,
        lineStart: lineIndex + 1,
        parentId: parent.id,
        ordinal: ++sectionOrdinal
      });

      parent.children.push(section);
      currentNode = section;
      stack.splice(normalizedLevel);
      stack.push(section);
      return;
    }

    pendingBody.push({
      text: line,
      lineNumber: lineIndex + 1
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
    version: "0.1.0",
    generatedAt: new Date().toISOString(),
    stats: {
      documentCount: roots.length,
      nodeCount: nodes.length,
      maxDepth
    },
    documents: roots
  };
}
