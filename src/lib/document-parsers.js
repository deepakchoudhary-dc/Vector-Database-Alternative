import { promises as fs } from "node:fs";
import path from "node:path";
import { inflateRawSync, inflateSync } from "node:zlib";
import { normalizeWhitespace } from "./text-core.js";

export const SUPPORTED_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".text",
  ".log",
  ".csv",
  ".json",
  ".yaml",
  ".yml",
  ".xml",
  ".html",
  ".htm",
  ".rtf",
  ".docx",
  ".pptx",
  ".xlsx",
  ".pdf"
]);
const HTML_BLOCK_TAGS = new Set([
  "p",
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "aside",
  "table",
  "tr",
  "td",
  "th",
  "pre",
  "blockquote",
  "ul",
  "ol"
]);
const MAX_PDF_STREAM_OUTPUT_BYTES = 16 * 1024 * 1024;
const PAGE_MARKER_PREFIX = "<!-- mythos-page:";

function decodeXmlEntities(text) {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, value) => String.fromCharCode(Number(value)));
}

function tagNameFromRaw(rawTag) {
  const normalized = rawTag.trim().replace(/^\/+/, "");
  const match = normalized.match(/^([a-zA-Z0-9]+)/);
  return match ? match[1].toLowerCase() : "";
}

export function parseHtmlContent(html) {
  const parts = [];
  let index = 0;
  let skipTag = null;

  while (index < html.length) {
    const tagStart = html.indexOf("<", index);
    if (tagStart === -1) {
      if (!skipTag) {
        parts.push(html.slice(index));
      }
      break;
    }

    if (!skipTag && tagStart > index) {
      parts.push(html.slice(index, tagStart));
    }

    const rawTail = html.slice(tagStart + 1);
    if (rawTail.startsWith("!--")) {
      const commentEnd = html.indexOf("-->", tagStart + 4);
      index = commentEnd === -1 ? html.length : commentEnd + 3;
      continue;
    }

    const tagEnd = html.indexOf(">", tagStart + 1);
    if (tagEnd === -1) {
      break;
    }

    const rawTag = html.slice(tagStart + 1, tagEnd).trim();
    const isClosing = rawTag.startsWith("/");
    const tagName = tagNameFromRaw(rawTag);

    if (!tagName) {
      index = tagEnd + 1;
      continue;
    }

    if (skipTag) {
      if (isClosing && tagName === skipTag) {
        skipTag = null;
      }
      index = tagEnd + 1;
      continue;
    }

    if (!isClosing && (tagName === "script" || tagName === "style")) {
      skipTag = tagName;
      index = tagEnd + 1;
      continue;
    }

    if (!isClosing && /^h[1-6]$/.test(tagName)) {
      parts.push(`\n\n${"#".repeat(Number(tagName[1]))} `);
    } else if (isClosing && /^h[1-6]$/.test(tagName)) {
      parts.push("\n\n");
    } else if (!isClosing && tagName === "tr") {
      parts.push("\n");
    } else if (isClosing && tagName === "tr") {
      parts.push("\n");
    } else if (!isClosing && (tagName === "td" || tagName === "th")) {
      parts.push(" | ");
    } else if (!isClosing && tagName === "pre") {
      parts.push("\n\n");
    } else if (isClosing && tagName === "pre") {
      parts.push("\n\n");
    } else if (!isClosing && tagName === "li") {
      parts.push("\n- ");
    } else if (isClosing && tagName === "li") {
      parts.push("\n");
    } else if (tagName === "br") {
      parts.push("\n");
    } else if (isClosing && HTML_BLOCK_TAGS.has(tagName)) {
      parts.push("\n\n");
    }

    index = tagEnd + 1;
  }

  return normalizeWhitespace(decodeXmlEntities(parts.join("")).replace(/[ \t]+\n/g, "\n"));
}

export function parseRtfContent(rtf) {
  let headingIndex = 0;
  const normalizedHeadings = rtf.replace(/\{\\b\s+([^{}]+)\}\\par/gi, (_, content) => {
    headingIndex += 1;
    const prefix = headingIndex === 1 ? "# " : "## ";
    return `\n\n${prefix}${content.trim()}\n\n`;
  });

  const decodedHex = normalizedHeadings.replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const text = decodedHex
    .replace(/\\par[d]?/g, "\n")
    .replace(/\\tab/g, "\t")
    .replace(/\\[a-z]+-?\d* ?/gi, "")
    .replace(/[{}]/g, " ");

  return normalizeWhitespace(text);
}

export function parseDocxXml(xml) {
  const paragraphs = xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
  const lines = [];

  for (const paragraph of paragraphs) {
    const styleMatch = paragraph.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/i);
    const style = styleMatch?.[1] ?? "";
    const textRuns = paragraph.match(/<w:t\b[^>]*>[\s\S]*?<\/w:t>/g) ?? [];
    const text = decodeXmlEntities(
      textRuns
        .map((run) => run.replace(/<\/?w:t[^>]*>/g, ""))
        .join("")
        .replace(/\s+/g, " ")
        .trim()
    );

    if (!text) {
      continue;
    }

    if (/^Heading([1-6])$/i.test(style)) {
      const level = Number(style.match(/^Heading([1-6])$/i)?.[1] ?? 1);
      lines.push(`${"#".repeat(level)} ${text}`);
      continue;
    }

    if (/^Title$/i.test(style)) {
      lines.push(`# ${text}`);
      continue;
    }

    lines.push(text);
  }

  return normalizeWhitespace(lines.join("\n\n"));
}

export function parseJsonContent(raw) {
  const value = JSON.parse(raw);
  const lines = [];
  const MAX_JSON_DEPTH = 48;

  function visit(entry, key, depth) {
    if (depth > MAX_JSON_DEPTH) {
      throw new Error(`JSON nesting exceeds the maximum supported depth of ${MAX_JSON_DEPTH}.`);
    }

    const heading = "#".repeat(Math.max(1, Math.min(depth, 6)));

    if (Array.isArray(entry)) {
      if (key) {
        lines.push(`${heading} ${key}`);
      }
      entry.forEach((item, index) => visit(item, `Item ${index + 1}`, depth + 1));
      return;
    }

    if (entry && typeof entry === "object") {
      if (key) {
        lines.push(`${heading} ${key}`);
      }
      for (const [childKey, childValue] of Object.entries(entry)) {
        visit(childValue, childKey, depth + (key ? 1 : 0));
      }
      return;
    }

    lines.push(`${key ? `${key}: ` : ""}${entry === null ? "null" : String(entry)}`);
  }

  visit(value, "", 1);
  return normalizeWhitespace(lines.join("\n\n"));
}

function parseDelimitedRow(line, delimiter) {
  const values = [];
  let value = "";
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }

    if (character === delimiter && !quoted) {
      values.push(value.trim());
      value = "";
      continue;
    }

    value += character;
  }

  values.push(value.trim());
  return values;
}

export function parseCsvContent(raw) {
  const rows = raw
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => parseDelimitedRow(line, ","));

  if (rows.length === 0) {
    return "";
  }

  const headers = rows[0];
  const blocks = rows.slice(1).map((row, index) => {
    const fields = headers.map((header, column) => `${header || `Column ${column + 1}`}: ${row[column] ?? ""}`);
    return `## Row ${index + 1}\n\n${fields.join("\n")}`;
  });

  return normalizeWhitespace([`# Tabular data`, ...blocks].join("\n\n"));
}

export function parseXmlContent(xml) {
  return parseHtmlContent(
    xml
      .replace(/<\?xml[\s\S]*?\?>/gi, "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/<([a-zA-Z0-9_.:-]+)(?:\s[^>]*)?>/g, "\n\n## $1\n\n")
  );
}

function decodePdfHexString(hex) {
  const cleaned = hex.replace(/\s+/g, "");
  const normalizedHex = cleaned.length % 2 === 0 ? cleaned : `${cleaned}0`;
  const buffer = Buffer.from(normalizedHex, "hex");

  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    let value = "";
    for (let index = 2; index < buffer.length; index += 2) {
      value += String.fromCharCode(buffer.readUInt16BE(index));
    }
    return value;
  }

  return buffer.toString("latin1");
}

function decodePdfLiteralString(raw) {
  let decoded = "";

  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index];

    if (character !== "\\") {
      decoded += character;
      continue;
    }

    const next = raw[index + 1];
    if (!next) {
      break;
    }

    if (/[0-7]/.test(next)) {
      let octal = next;
      let offset = 1;

      while (offset < 3 && /[0-7]/.test(raw[index + 1 + offset] ?? "")) {
        octal += raw[index + 1 + offset];
        offset += 1;
      }

      decoded += String.fromCharCode(parseInt(octal, 8));
      index += octal.length;
      continue;
    }

    if (next === "\r" || next === "\n") {
      if (next === "\r" && raw[index + 2] === "\n") {
        index += 2;
      } else {
        index += 1;
      }
      continue;
    }

    const replacements = {
      n: "\n",
      r: "\r",
      t: "\t",
      b: "\b",
      f: "\f",
      "(": "(",
      ")": ")",
      "\\": "\\"
    };

    decoded += replacements[next] ?? next;
    index += 1;
  }

  return decoded;
}

function isPdfWhitespace(character) {
  return /\s/.test(character);
}

function isPdfDelimiter(character) {
  return character ? /[\s()[\]<>/%{}]/.test(character) : true;
}

function skipPdfWhitespace(content, start) {
  let index = start;

  while (index < content.length) {
    if (content[index] === "%") {
      while (index < content.length && content[index] !== "\n" && content[index] !== "\r") {
        index += 1;
      }
      continue;
    }

    if (!isPdfWhitespace(content[index])) {
      break;
    }

    index += 1;
  }

  return index;
}

function readPdfLiteralString(content, start) {
  let depth = 1;
  let index = start + 1;
  let raw = "";

  while (index < content.length) {
    const character = content[index];

    if (character === "\\") {
      raw += character;
      if (index + 1 < content.length) {
        raw += content[index + 1];
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }

    if (character === "(") {
      depth += 1;
      raw += character;
      index += 1;
      continue;
    }

    if (character === ")") {
      depth -= 1;
      if (depth === 0) {
        return {
          value: decodePdfLiteralString(raw),
          next: index + 1
        };
      }

      raw += character;
      index += 1;
      continue;
    }

    raw += character;
    index += 1;
  }

  return {
    value: decodePdfLiteralString(raw),
    next: index
  };
}

function readPdfHexString(content, start) {
  let index = start + 1;
  let raw = "";

  while (index < content.length && content[index] !== ">") {
    raw += content[index];
    index += 1;
  }

  return {
    value: decodePdfHexString(raw),
    next: Math.min(content.length, index + 1)
  };
}

function readPdfBareToken(content, start) {
  let index = start;
  while (index < content.length && !isPdfDelimiter(content[index])) {
    index += 1;
  }

  return {
    value: content.slice(start, index),
    next: index
  };
}

function readPdfNameToken(content, start) {
  let index = start + 1;
  while (index < content.length && !isPdfDelimiter(content[index])) {
    index += 1;
  }

  return {
    value: `/${content.slice(start + 1, index)}`,
    next: index
  };
}

function readPdfArray(content, start) {
  const items = [];
  let index = start + 1;

  while (index < content.length) {
    index = skipPdfWhitespace(content, index);
    const character = content[index];

    if (!character) {
      break;
    }

    if (character === "]") {
      return {
        value: items,
        next: index + 1
      };
    }

    if (character === "(") {
      const literal = readPdfLiteralString(content, index);
      items.push(literal.value);
      index = literal.next;
      continue;
    }

    if (character === "/") {
      const name = readPdfNameToken(content, index);
      items.push(name.value);
      index = name.next;
      continue;
    }

    if (character === "<" && content[index + 1] !== "<") {
      const hex = readPdfHexString(content, index);
      items.push(hex.value);
      index = hex.next;
      continue;
    }

    const token = readPdfBareToken(content, index);
    if (!token.value) {
      items.push(character);
      index += 1;
    } else {
      const numeric = Number(token.value);
      items.push(Number.isFinite(numeric) ? numeric : token.value);
      index = token.next;
    }
  }

  return {
    value: items,
    next: index
  };
}

function tokenizePdfContent(content) {
  const tokens = [];
  let index = 0;

  while (index < content.length) {
    index = skipPdfWhitespace(content, index);
    const character = content[index];

    if (!character) {
      break;
    }

    if (character === "(") {
      const literal = readPdfLiteralString(content, index);
      tokens.push({
        type: "string",
        value: literal.value
      });
      index = literal.next;
      continue;
    }

    if (character === "<" && content[index + 1] !== "<") {
      const hex = readPdfHexString(content, index);
      tokens.push({
        type: "string",
        value: hex.value
      });
      index = hex.next;
      continue;
    }

    if (character === "[") {
      const array = readPdfArray(content, index);
      tokens.push({
        type: "array",
        value: array.value
      });
      index = array.next;
      continue;
    }

    if (character === "/") {
      const token = readPdfNameToken(content, index);
      tokens.push({
        type: "word",
        value: token.value
      });
      index = token.next;
      continue;
    }

    if (character === "<" || character === ">" || character === "]") {
      tokens.push({
        type: "word",
        value: character
      });
      index += 1;
      continue;
    }

    const token = readPdfBareToken(content, index);
    if (token.value) {
      tokens.push({
        type: "word",
        value: token.value
      });
      index = token.next;
    } else {
      tokens.push({
        type: "word",
        value: character
      });
      index += 1;
    }
  }

  return tokens;
}

function isPdfNumberToken(value) {
  return /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(value);
}

function normalizePdfText(text) {
  return normalizeWhitespace(
    text
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ")
      .replace(/\s+/g, " ")
  );
}

function appendPdfText(currentLine, text) {
  const normalized = normalizePdfText(text);
  if (!normalized) {
    return currentLine;
  }

  if (!currentLine) {
    return normalized;
  }

  const needsJoiner =
    /[A-Za-z0-9]$/.test(currentLine) &&
    /^[A-Za-z0-9]/.test(normalized) &&
    !currentLine.endsWith("-") &&
    !normalized.startsWith("-");

  return `${currentLine}${needsJoiner ? " " : ""}${normalized}`;
}

function flushPdfLine(lines, currentLine, currentFontSize) {
  const normalized = normalizePdfText(currentLine);
  if (!normalized) {
    return "";
  }

  lines.push({
    text: normalized,
    fontSize: currentFontSize
  });

  return "";
}

function extractLinesFromPdfStream(content) {
  const tokens = tokenizePdfContent(content);
  const lines = [];
  let args = [];
  let inText = false;
  let currentLine = "";
  let currentFontSize = 0;
  let activeFontSize = 0;

  for (const token of tokens) {
    if (token.type !== "word") {
      args.push(token.value);
      continue;
    }

    const operator = token.value;
    if (operator.startsWith("/") || operator === "<<" || operator === ">>" || isPdfNumberToken(operator)) {
      args.push(operator);
      continue;
    }

    if (operator === "BT") {
      inText = true;
      args = [];
      continue;
    }

    if (operator === "ET") {
      currentLine = flushPdfLine(lines, currentLine, currentFontSize || activeFontSize);
      inText = false;
      args = [];
      continue;
    }

    if (!inText) {
      args = [];
      continue;
    }

    if (operator === "Tf") {
      const numericArgs = args.filter((value) => typeof value === "string" && /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(value));
      activeFontSize = Number(numericArgs[numericArgs.length - 1] ?? activeFontSize ?? 0);
      currentFontSize = Math.max(currentFontSize, activeFontSize);
      args = [];
      continue;
    }

    if (operator === "Td" || operator === "TD" || operator === "T*" || operator === "Tm") {
      currentLine = flushPdfLine(lines, currentLine, currentFontSize || activeFontSize);
      currentFontSize = activeFontSize;
      args = [];
      continue;
    }

    if (operator === "Tj") {
      const value = args[args.length - 1];
      if (typeof value === "string") {
        currentFontSize = Math.max(currentFontSize, activeFontSize);
        currentLine = appendPdfText(currentLine, value);
      }
      args = [];
      continue;
    }

    if (operator === "TJ") {
      const value = args[args.length - 1];
      if (Array.isArray(value)) {
        const text = value.filter((entry) => typeof entry === "string").join("");
        currentFontSize = Math.max(currentFontSize, activeFontSize);
        currentLine = appendPdfText(currentLine, text);
      }
      args = [];
      continue;
    }

    if (operator === "'" || operator === '"') {
      currentLine = flushPdfLine(lines, currentLine, currentFontSize || activeFontSize);
      const value = args[args.length - 1];
      if (typeof value === "string") {
        currentFontSize = activeFontSize;
        currentLine = appendPdfText(currentLine, value);
      }
      args = [];
      continue;
    }

    if (inText) {
      args = [];
    }
  }

  flushPdfLine(lines, currentLine, currentFontSize || activeFontSize);
  return lines;
}

function findPdfBodyFontSize(lines) {
  const counts = new Map();

  for (const line of lines) {
    const rounded = Number((line.fontSize || 0).toFixed(1));
    if (rounded <= 0) {
      continue;
    }

    counts.set(rounded, (counts.get(rounded) ?? 0) + 1);
  }

  const ranked = [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0] - right[0]);
  return ranked[0]?.[0] ?? 0;
}

function headingLevelForPdfLine(line, index, bodyFontSize, sizeLevels) {
  const rounded = Number((line.fontSize || 0).toFixed(1));
  if (sizeLevels.has(rounded) && line.text.length < 140) {
    if (index === 0) {
      return 1;
    }

    return sizeLevels.get(rounded);
  }

  return null;
}

function parsePdfContentLegacy(buffer) {
  const extractedLines = [];
  let offset = 0;

  while (offset < buffer.length) {
    const streamIndex = buffer.indexOf("stream", offset, "latin1");
    if (streamIndex === -1) {
      break;
    }

    let dataStart = streamIndex + 6;
    if (buffer[dataStart] === 0x0d && buffer[dataStart + 1] === 0x0a) {
      dataStart += 2;
    } else if (buffer[dataStart] === 0x0d || buffer[dataStart] === 0x0a) {
      dataStart += 1;
    } else {
      offset = streamIndex + 6;
      continue;
    }

    const endStreamIndex = buffer.indexOf("endstream", dataStart, "latin1");
    if (endStreamIndex === -1) {
      offset = dataStart;
      continue;
    }

    const headerSlice = buffer.slice(Math.max(0, streamIndex - 512), streamIndex).toString("latin1");
    const rawStream = buffer.slice(dataStart, endStreamIndex);
    let decodedStream = rawStream;

    if (/\/FlateDecode\b/.test(headerSlice)) {
      try {
        decodedStream = inflateSync(rawStream, { maxOutputLength: MAX_PDF_STREAM_OUTPUT_BYTES });
      } catch {
        try {
          decodedStream = inflateRawSync(rawStream, { maxOutputLength: MAX_PDF_STREAM_OUTPUT_BYTES });
        } catch {
          decodedStream = rawStream;
        }
      }
    }

    const content = decodedStream.toString("latin1");
    extractedLines.push(...extractLinesFromPdfStream(content));
    offset = endStreamIndex + 9;
  }

  if (extractedLines.length === 0) {
    return "";
  }

  const bodyFontSize = findPdfBodyFontSize(extractedLines);
  const headingSizes = [...new Set(extractedLines.map((line) => Number((line.fontSize || 0).toFixed(1))).filter((size) => size > bodyFontSize + 1.2))]
    .sort((left, right) => right - left);
  const sizeLevels = new Map();

  headingSizes.forEach((size, index) => {
    sizeLevels.set(size, Math.min(index + 1, 6));
  });

  const blocks = [];
  let paragraph = [];

  function flushParagraph() {
    if (paragraph.length === 0) {
      return;
    }

    blocks.push(paragraph.join(" ").replace(/\s+/g, " ").trim());
    paragraph = [];
  }

  extractedLines.forEach((line, index) => {
    const text = normalizePdfText(line.text);
    if (!text) {
      flushParagraph();
      return;
    }

    const headingLevel = headingLevelForPdfLine(line, index, bodyFontSize, sizeLevels);
    if (headingLevel) {
      flushParagraph();
      blocks.push(`${"#".repeat(headingLevel)} ${text}`);
      return;
    }

    if (/^[-*]\s+/.test(text) || /^\d+[\.\)]\s+/.test(text)) {
      flushParagraph();
      blocks.push(text);
      return;
    }

    paragraph.push(text);
  });

  flushParagraph();
  return normalizeWhitespace(blocks.join("\n\n"));
}

function groupPdfItemsIntoLines(items) {
  const positioned = items
    .filter((item) => typeof item.str === "string" && item.str.trim())
    .map((item) => ({
      text: item.str.trim(),
      x: Number(item.transform?.[4] ?? 0),
      y: Number(item.transform?.[5] ?? 0),
      fontSize: Math.max(Number(item.height ?? 0), Math.abs(Number(item.transform?.[3] ?? 0)))
    }))
    .sort((left, right) => {
      const yDelta = right.y - left.y;
      return Math.abs(yDelta) > 2.5 ? yDelta : left.x - right.x;
    });
  const lines = [];

  for (const item of positioned) {
    const current = lines[lines.length - 1];
    if (!current || Math.abs(current.y - item.y) > 2.5) {
      lines.push({
        y: item.y,
        fontSize: item.fontSize,
        parts: [item]
      });
      continue;
    }

    current.parts.push(item);
    current.fontSize = Math.max(current.fontSize, item.fontSize);
  }

  return lines.map((line) => {
    line.parts.sort((left, right) => left.x - right.x);
    let text = "";
    let previous = null;

    for (const part of line.parts) {
      const shouldSpace =
        previous &&
        text &&
        !/[-/\u2013\u2014]$/.test(text) &&
        !/^[,.;:!?%)]/.test(part.text) &&
        part.x - (previous.x + Math.max(0, Number(previous.width ?? 0))) > 1;
      text += `${shouldSpace ? " " : ""}${part.text}`;
      previous = part;
    }

    return {
      text: text.replace(/\s+/g, " ").trim(),
      fontSize: line.fontSize,
      y: line.y
    };
  });
}

function findPdfBodySize(pages) {
  const weights = new Map();

  for (const page of pages) {
    for (const line of page.lines) {
      const size = Number((line.fontSize || 0).toFixed(1));
      if (size <= 0) {
        continue;
      }
      weights.set(size, (weights.get(size) ?? 0) + Math.max(1, line.text.length));
    }
  }

  return [...weights.entries()].sort((left, right) => right[1] - left[1] || left[0] - right[0])[0]?.[0] ?? 0;
}

function pdfHeadingLevel(line, pageIndex, lineIndex, bodySize) {
  const size = Number((line.fontSize || 0).toFixed(1));
  const compact = line.text.length <= 160 && !/[.!?]$/.test(line.text);
  if (!compact) {
    return null;
  }

  if (pageIndex === 0 && lineIndex < 8 && size >= bodySize * 1.7) {
    return 1;
  }

  if (size >= bodySize * 1.75) {
    return 2;
  }

  if (size >= bodySize * 1.4) {
    return 3;
  }

  return null;
}

export async function parsePdfContent(buffer) {
  try {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loadingTask = getDocument({
      data: new Uint8Array(buffer),
      disableFontFace: true,
      useSystemFonts: true,
      verbosity: 0
    });
    const pdf = await loadingTask.promise;
    const pages = [];

    try {
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const textContent = await page.getTextContent();
        pages.push({
          pageNumber,
          lines: groupPdfItemsIntoLines(textContent.items)
        });
        page.cleanup();
      }
    } finally {
      await pdf.destroy();
    }

    const bodySize = findPdfBodySize(pages);
    const blocks = [];

    pages.forEach((page, pageIndex) => {
      blocks.push(`${PAGE_MARKER_PREFIX}${page.pageNumber} -->`);
      let paragraph = [];
      let pendingHeading = null;

      function flushParagraph() {
        if (paragraph.length === 0) {
          return;
        }
        blocks.push(paragraph.join(" ").replace(/\s+/g, " ").trim());
        paragraph = [];
      }

      function flushHeading() {
        if (!pendingHeading) {
          return;
        }
        blocks.push(`${"#".repeat(pendingHeading.level)} ${pendingHeading.text}`);
        pendingHeading = null;
      }

      page.lines.forEach((line, lineIndex) => {
        const text = normalizePdfText(line.text);
        if (!text || /^\d{1,3}$/.test(text)) {
          flushParagraph();
          flushHeading();
          return;
        }

        const headingLevel = pdfHeadingLevel(line, pageIndex, lineIndex, bodySize);
        if (headingLevel) {
          flushParagraph();
          const canJoin =
            pendingHeading &&
            pendingHeading.level === headingLevel &&
            pendingHeading.fontSize === Number((line.fontSize || 0).toFixed(1)) &&
            pendingHeading.y - line.y <= Math.max(18, line.fontSize * 1.5);

          if (canJoin) {
            pendingHeading.text = `${pendingHeading.text} ${text}`;
            pendingHeading.y = line.y;
          } else {
            flushHeading();
            pendingHeading = {
              level: headingLevel,
              text,
              fontSize: Number((line.fontSize || 0).toFixed(1)),
              y: line.y
            };
          }
          return;
        }

        flushHeading();
        if (/^[-*\u2022]\s+/.test(text) || /^\d+[\.\)]\s+/.test(text)) {
          flushParagraph();
          blocks.push(text);
          return;
        }

        paragraph.push(text);
      });

      flushParagraph();
      flushHeading();
    });

    return {
      text: normalizeWhitespace(blocks.join("\n\n")),
      pageCount: pages.length,
      parser: "pdfjs"
    };
  } catch (error) {
    const text = parsePdfContentLegacy(buffer);
    return {
      text,
      pageCount: null,
      parser: "legacy-pdf",
      warning: `PDF.js extraction failed; legacy extraction was used: ${error instanceof Error ? error.message : String(error)}`
    };
  }
}

function findEndOfCentralDirectory(buffer) {
  const signature = 0x06054b50;
  const minimumOffset = Math.max(0, buffer.length - 65557);

  for (let offset = buffer.length - 22; offset >= minimumOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === signature) {
      return offset;
    }
  }

  throw new Error("ZIP end of central directory not found.");
}

function extractZipEntry(buffer, targetName) {
const ZIP_ENTRY_LIMIT = 10_000;
const ZIP_ENTRY_EXPANDED_LIMIT = 40 * 1024 * 1024;
const ZIP_TOTAL_EXPANDED_LIMIT = 100 * 1024 * 1024;

function validateZipArchive(buffer) {
  const eocdOffset = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  if (entryCount > ZIP_ENTRY_LIMIT) throw new Error(`ZIP archive contains too many entries (maximum ${ZIP_ENTRY_LIMIT}).`);

  let offset = buffer.readUInt32LE(eocdOffset + 16);
  let totalExpanded = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Invalid ZIP central directory header.");
    const expandedSize = buffer.readUInt32LE(offset + 24);
    const fileNameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const nextOffset = offset + 46 + fileNameLength + extraLength + commentLength;
    if (nextOffset > buffer.length) throw new Error("Invalid ZIP central directory entry length.");
    if (expandedSize > ZIP_ENTRY_EXPANDED_LIMIT) throw new Error(`ZIP entry exceeds the maximum expanded size of ${ZIP_ENTRY_EXPANDED_LIMIT} bytes.`);
    totalExpanded += expandedSize;
    if (totalExpanded > ZIP_TOTAL_EXPANDED_LIMIT) throw new Error(`ZIP archive exceeds the maximum total expanded size of ${ZIP_TOTAL_EXPANDED_LIMIT} bytes.`);
    offset = nextOffset;
  }
}

const MAX_ZIP_ENTRY_COUNT = 10_000;
const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 40 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;

function assertSafeZipArchive(buffer) {
  const eocdOffset = findEndOfCentralDirectory(buffer);
  const centralDirectoryOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);

  if (entryCount > MAX_ZIP_ENTRY_COUNT) {
    throw new Error(`ZIP archive contains too many entries (maximum ${MAX_ZIP_ENTRY_COUNT}).`);
  }

  let offset = centralDirectoryOffset;
  let totalUncompressedBytes = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("Invalid ZIP central directory header.");
    }

    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const fileNameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const entryEnd = offset + 46 + fileNameLength + extraLength + commentLength;

    if (entryEnd > buffer.length) {
      throw new Error("Invalid ZIP central directory entry length.");
    }
    if (uncompressedSize > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES) {
      throw new Error(`ZIP entry exceeds the maximum expanded size of ${MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES} bytes.`);
    }

    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error(`ZIP archive exceeds the maximum total expanded size of ${MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES} bytes.`);
    }
    offset = entryEnd;
  }
}

  const normalizedTargetName = targetName.replace(/\\/g, "/");
  const eocdOffset = findEndOfCentralDirectory(buffer);
  const centralDirectoryOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  let offset = centralDirectoryOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("Invalid ZIP central directory header.");
    }

    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const fileNameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const fileName = buffer.slice(offset + 46, offset + 46 + fileNameLength).toString("utf8").replace(/\\/g, "/");

    if (fileName === normalizedTargetName) {
      if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
        throw new Error("Invalid ZIP local header.");
      }

      const localNameLength = buffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
      const compressed = buffer.slice(dataStart, dataStart + compressedSize);

      if (compressionMethod === 0) {
        return compressed.toString("utf8");
      }

      if (compressionMethod === 8) {
        return inflateRawSync(compressed, { maxOutputLength: 50 * 1024 * 1024 }).toString("utf8");
      }

      throw new Error(`Unsupported ZIP compression method: ${compressionMethod}`);
    }

    offset += 46 + fileNameLength + extraLength + commentLength;
  }

  throw new Error(`${targetName} not found in archive.`);
}

function listZipEntries(buffer) {
  const eocdOffset = findEndOfCentralDirectory(buffer);
  const centralDirectoryOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const entries = [];
  let offset = centralDirectoryOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("Invalid ZIP central directory header.");
    }

    const fileNameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    entries.push(buffer.slice(offset + 46, offset + 46 + fileNameLength).toString("utf8").replace(/\\/g, "/"));
    offset += 46 + fileNameLength + extraLength + commentLength;
  }

  return entries;
}

function textRunsFromXml(fragment) {
  return (fragment.match(/<a:t\b[^>]*>[\s\S]*?<\/a:t>/g) ?? [])
    .map((entry) => decodeXmlEntities(entry.replace(/<\/?a:t[^>]*>/g, "")).trim())
    .filter(Boolean);
}

function paragraphsFromDrawingXml(fragment) {
  const paragraphs = fragment.match(/<a:p\b[\s\S]*?<\/a:p>/g) ?? [];
  const lines = paragraphs
    .map((paragraph) => textRunsFromXml(paragraph).join(" ").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  return lines.length > 0 ? lines : textRunsFromXml(fragment);
}

function parsePresentationXml(xml, slideNumber) {
  const shapes = xml.match(/<p:sp\b[\s\S]*?<\/p:sp>/g) ?? [];
  const shapeBlocks = shapes
    .map((shape) => {
      const placeholder = shape.match(/<p:ph\b[^>]*type="([^"]+)"/i)?.[1] ?? "";
      const paragraphs = paragraphsFromDrawingXml(shape);
      return {
        placeholder: placeholder.toLowerCase(),
        paragraphs
      };
    })
    .filter((shape) => shape.paragraphs.length > 0);
  const titleShape =
    shapeBlocks.find((shape) => shape.placeholder === "title" || shape.placeholder === "ctrtitle") ??
    shapeBlocks.find((shape) => shape.placeholder === "subtitle") ??
    shapeBlocks[0];
  const title = titleShape?.paragraphs[0] ?? `Slide ${slideNumber}`;
  const body = shapeBlocks
    .flatMap((shape) => (shape === titleShape ? shape.paragraphs.slice(1) : shape.paragraphs))
    .filter((paragraph) => normalizeWhitespace(paragraph).toLowerCase() !== normalizeWhitespace(title).toLowerCase());

  if (shapeBlocks.length === 0) {
    const values = textRunsFromXml(xml);
    if (values.length === 0) {
      return "";
    }

    const [fallbackTitle, ...fallbackBody] = values;
    return `${PAGE_MARKER_PREFIX}${slideNumber} -->\n\n## ${fallbackTitle}\n\n${fallbackBody.join("\n\n")}`;
  }

  return `${PAGE_MARKER_PREFIX}${slideNumber} -->\n\n## ${title}\n\n${body.join("\n\n")}`;
}

function parsePptxBuffer(buffer) {
  validateZipArchive(buffer);
  const slideEntries = listZipEntries(buffer)
    .filter((entry) => /^ppt\/slides\/slide\d+\.xml$/i.test(entry))
    .sort((left, right) => {
      const leftNumber = Number(left.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
      const rightNumber = Number(right.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
      return leftNumber - rightNumber;
    });

  return normalizeWhitespace(
    slideEntries
      .map((entry, index) => parsePresentationXml(extractZipEntry(buffer, entry), index + 1))
      .filter(Boolean)
      .join("\n\n")
  );
}

function parseSharedStrings(xml) {
  return (xml.match(/<si\b[\s\S]*?<\/si>/g) ?? []).map((entry) =>
    decodeXmlEntities(
      (entry.match(/<t\b[^>]*>[\s\S]*?<\/t>/g) ?? [])
        .map((text) => text.replace(/<\/?t[^>]*>/g, ""))
        .join("")
    )
  );
}

function parseWorksheetXml(xml, sharedStrings, sheetNumber) {
  const rows = xml.match(/<row\b[\s\S]*?<\/row>/g) ?? [];
  const output = [`## Sheet ${sheetNumber}`];

  rows.forEach((row, rowIndex) => {
    const values = (row.match(/<c\b[\s\S]*?<\/c>/g) ?? []).map((cell) => {
      const type = cell.match(/<c\b[^>]*\bt="([^"]+)"/i)?.[1] ?? "";
      const rawValue = cell.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i)?.[1] ?? "";
      if (type === "s") {
        return sharedStrings[Number(rawValue)] ?? "";
      }
      if (type === "inlineStr") {
        return decodeXmlEntities(cell.match(/<t\b[^>]*>([\s\S]*?)<\/t>/i)?.[1] ?? "");
      }
      return decodeXmlEntities(rawValue);
    });

    if (values.some(Boolean)) {
      output.push(`Row ${rowIndex + 1}: ${values.join(" | ")}`);
    }
  });

  return output.join("\n\n");
}

function parseXlsxBuffer(buffer) {
  validateZipArchive(buffer);
  const entries = listZipEntries(buffer);
  let sharedStrings = [];

  validateZipArchive(buffer);
  if (entries.includes("xl/sharedStrings.xml")) {
    sharedStrings = parseSharedStrings(extractZipEntry(buffer, "xl/sharedStrings.xml"));
  }

  const sheetEntries = entries
    .filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(entry))
    .sort((left, right) => {
      const leftNumber = Number(left.match(/sheet(\d+)\.xml/i)?.[1] ?? 0);
      const rightNumber = Number(right.match(/sheet(\d+)\.xml/i)?.[1] ?? 0);
      return leftNumber - rightNumber;
    });

  return normalizeWhitespace(
    sheetEntries
      .map((entry, index) => parseWorksheetXml(extractZipEntry(buffer, entry), sharedStrings, index + 1))
      .join("\n\n")
  );
}

async function extractDocxXml(filePath) {
  const buffer = await fs.readFile(filePath);
  return extractZipEntry(buffer, "word/document.xml");
}

async function withParserDiagnostics(filePath, parserName, parse) {
  const startedAt = Date.now();
  const stats = await fs.stat(filePath);

  try {
    const parsed = await parse();
    const metadata = {
      ...(parsed.metadata ?? {}),
      parser: parsed.metadata?.parser ?? parserName,
      sourceSizeBytes: stats.size,
      parseDurationMs: Date.now() - startedAt
    };

    return {
      path: filePath,
      text: parsed.text ?? "",
      metadata
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse ${path.basename(filePath)} with ${parserName}: ${detail}`);
  }
}

export async function loadDocument(filePath) {
  const extension = path.extname(filePath).toLowerCase();

  if (!SUPPORTED_EXTENSIONS.has(extension)) {
    return null;
  }

  if (extension === ".md" || extension === ".txt" || extension === ".text" || extension === ".log" || extension === ".yaml" || extension === ".yml") {
    return withParserDiagnostics(filePath, "plain-text", async () => ({
      text: await fs.readFile(filePath, "utf8")
    }));
  }

  if (extension === ".csv") {
    return withParserDiagnostics(filePath, "csv", async () => ({
      text: parseCsvContent(await fs.readFile(filePath, "utf8"))
    }));
  }

  if (extension === ".json") {
    return withParserDiagnostics(filePath, "json", async () => ({
      text: parseJsonContent(await fs.readFile(filePath, "utf8"))
    }));
  }

  if (extension === ".xml") {
    return withParserDiagnostics(filePath, "xml", async () => ({
      text: parseXmlContent(await fs.readFile(filePath, "utf8"))
    }));
  }

  if (extension === ".html" || extension === ".htm") {
    return withParserDiagnostics(filePath, "html", async () => ({
      text: parseHtmlContent(await fs.readFile(filePath, "utf8"))
    }));
  }

  if (extension === ".rtf") {
    return withParserDiagnostics(filePath, "rtf", async () => ({
      text: parseRtfContent(await fs.readFile(filePath, "utf8"))
    }));
  }

  if (extension === ".docx") {
    return withParserDiagnostics(filePath, "docx", async () => ({
      text: parseDocxXml(await extractDocxXml(filePath))
    }));
  }

  if (extension === ".pptx") {
    return withParserDiagnostics(filePath, "pptx", async () => ({
      text: parsePptxBuffer(await fs.readFile(filePath))
    }));
  }

  if (extension === ".xlsx") {
    return withParserDiagnostics(filePath, "xlsx", async () => ({
      text: parseXlsxBuffer(await fs.readFile(filePath))
    }));
  }

  if (extension === ".pdf") {
    return withParserDiagnostics(filePath, "pdf", async () => {
      const parsed = await parsePdfContent(await fs.readFile(filePath));
      return {
        text: parsed.text,
        metadata: {
        parser: parsed.parser,
        pageCount: parsed.pageCount,
        warnings: parsed.warning ? [parsed.warning] : []
        }
      }
    });
  }

  return null;
}
