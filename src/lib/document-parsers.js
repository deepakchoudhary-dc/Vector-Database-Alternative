import { promises as fs } from "node:fs";
import path from "node:path";
import { inflateRawSync, inflateSync } from "node:zlib";
import { normalizeWhitespace } from "./text-core.js";

export const SUPPORTED_EXTENSIONS = new Set([".md", ".txt", ".text", ".html", ".htm", ".rtf", ".docx", ".pdf"]);

function decodeXmlEntities(text) {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, value) => String.fromCharCode(Number(value)));
}

function stripTags(text) {
  return decodeXmlEntities(text.replace(/<[^>]+>/g, " "));
}

export function parseHtmlContent(html) {
  let text = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, content) => `\n\n${"#".repeat(Number(level))} ${stripTags(content)}\n\n`)
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|header|footer|main|aside|table|tr|blockquote|ul|ol)>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ");

  text = decodeXmlEntities(text).replace(/[ \t]+\n/g, "\n");
  return normalizeWhitespace(text);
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
    const numeric = Number(token.value);
    items.push(Number.isFinite(numeric) ? numeric : token.value);
    index = token.next;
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
    }
    index = token.next;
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

export function parsePdfContent(buffer) {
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
    }

    const endStreamIndex = buffer.indexOf("endstream", dataStart, "latin1");
    if (endStreamIndex === -1) {
      break;
    }

    const headerSlice = buffer.slice(Math.max(0, streamIndex - 512), streamIndex).toString("latin1");
    const rawStream = buffer.slice(dataStart, endStreamIndex);
    let decodedStream = rawStream;

    if (/\/FlateDecode\b/.test(headerSlice)) {
      try {
        decodedStream = inflateSync(rawStream);
      } catch {
        try {
          decodedStream = inflateRawSync(rawStream);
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

async function extractDocxXml(filePath) {
  const buffer = await fs.readFile(filePath);
  return extractZipEntry(buffer, "word/document.xml");
}

export async function loadDocument(filePath) {
  const extension = path.extname(filePath).toLowerCase();

  if (!SUPPORTED_EXTENSIONS.has(extension)) {
    return null;
  }

  if (extension === ".md" || extension === ".txt" || extension === ".text") {
    const text = await fs.readFile(filePath, "utf8");
    return {
      path: filePath,
      text
    };
  }

  if (extension === ".html" || extension === ".htm") {
    const html = await fs.readFile(filePath, "utf8");
    return {
      path: filePath,
      text: parseHtmlContent(html)
    };
  }

  if (extension === ".rtf") {
    const rtf = await fs.readFile(filePath, "utf8");
    return {
      path: filePath,
      text: parseRtfContent(rtf)
    };
  }

  if (extension === ".docx") {
    const xml = await extractDocxXml(filePath);
    return {
      path: filePath,
      text: parseDocxXml(xml)
    };
  }

  if (extension === ".pdf") {
    const buffer = await fs.readFile(filePath);
    return {
      path: filePath,
      text: parsePdfContent(buffer)
    };
  }

  return null;
}
