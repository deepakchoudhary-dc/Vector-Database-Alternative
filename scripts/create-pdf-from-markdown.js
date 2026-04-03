#!/usr/bin/env node

import { promises as fs } from "node:fs";
import path from "node:path";

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN_LEFT = 72;
const MARGIN_TOP = 72;
const MARGIN_BOTTOM = 72;

const FONT_MAP = {
  body: "F1",
  heading: "F2"
};

const FONT_SIZES = {
  h1: 22,
  h2: 16,
  h3: 13,
  body: 11,
  bullet: 11
};

function normalizeWhitespace(text) {
  return text.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function escapePdfString(text) {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")
    .replace(/\r/g, "")
    .replace(/\n/g, " ");
}

function parseMarkdownBlocks(markdown) {
  const blocks = [];
  const sourceBlocks = normalizeWhitespace(markdown).split(/\n\s*\n/g).map((block) => block.trim()).filter(Boolean);

  for (const block of sourceBlocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) {
      continue;
    }

    const heading = lines[0].match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length,
        text: heading[2].trim()
      });
      continue;
    }

    if (lines.every((line) => /^[-*]\s+/.test(line))) {
      for (const line of lines) {
        blocks.push({
          type: "bullet",
          text: line.replace(/^[-*]\s+/, "").trim()
        });
      }
      continue;
    }

    blocks.push({
      type: "paragraph",
      text: lines.join(" ")
    });
  }

  return blocks;
}

function estimateCharactersPerLine(fontSize, indent = 0) {
  const usableWidth = PAGE_WIDTH - MARGIN_LEFT * 2 - indent;
  return Math.max(24, Math.floor(usableWidth / (fontSize * 0.52)));
}

function wrapText(text, fontSize, indent = 0) {
  const maxChars = estimateCharactersPerLine(fontSize, indent);
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
      continue;
    }

    if (current) {
      lines.push(current);
    }
    current = word;
  }

  if (current) {
    lines.push(current);
  }

  return lines;
}

function lineHeight(fontSize, extra = 0) {
  return Math.round(fontSize * 1.45 + extra);
}

function expandBlocksToLines(blocks) {
  const lines = [];

  for (const block of blocks) {
    if (block.type === "heading") {
      const fontSize = block.level === 1 ? FONT_SIZES.h1 : block.level === 2 ? FONT_SIZES.h2 : FONT_SIZES.h3;
      const wrapped = wrapText(block.text, fontSize);

      lines.push({
        text: "",
        fontSize: FONT_SIZES.body,
        fontKey: FONT_MAP.body,
        spacing: Math.max(10, Math.round(fontSize * 0.3))
      });

      for (const line of wrapped) {
        lines.push({
          text: line,
          fontSize,
          fontKey: FONT_MAP.heading,
          spacing: lineHeight(fontSize, block.level === 1 ? 8 : 4)
        });
      }

      lines.push({
        text: "",
        fontSize: FONT_SIZES.body,
        fontKey: FONT_MAP.body,
        spacing: 6
      });
      continue;
    }

    if (block.type === "bullet") {
      const bulletPrefix = "- ";
      const indent = 14;
      const wrapped = wrapText(block.text, FONT_SIZES.bullet, indent);

      wrapped.forEach((line, index) => {
        lines.push({
          text: `${index === 0 ? bulletPrefix : "  "}${line}`,
          fontSize: FONT_SIZES.bullet,
          fontKey: FONT_MAP.body,
          spacing: lineHeight(FONT_SIZES.bullet, 1)
        });
      });

      lines.push({
        text: "",
        fontSize: FONT_SIZES.body,
        fontKey: FONT_MAP.body,
        spacing: 4
      });
      continue;
    }

    const wrapped = wrapText(block.text, FONT_SIZES.body);
    for (const line of wrapped) {
      lines.push({
        text: line,
        fontSize: FONT_SIZES.body,
        fontKey: FONT_MAP.body,
        spacing: lineHeight(FONT_SIZES.body, 1)
      });
    }

    lines.push({
      text: "",
      fontSize: FONT_SIZES.body,
      fontKey: FONT_MAP.body,
      spacing: 5
    });
  }

  return lines;
}

function paginateLines(lines) {
  const pages = [];
  let currentPage = [];
  let y = PAGE_HEIGHT - MARGIN_TOP;

  for (const line of lines) {
    const spacing = line.spacing ?? lineHeight(line.fontSize);

    if (line.text) {
      const projectedBottom = y - spacing;
      if (projectedBottom < MARGIN_BOTTOM) {
        pages.push(currentPage);
        currentPage = [];
        y = PAGE_HEIGHT - MARGIN_TOP;
      }

      currentPage.push({
        x: MARGIN_LEFT,
        y,
        fontKey: line.fontKey,
        fontSize: line.fontSize,
        text: line.text
      });
    }

    y -= spacing;

    if (y < MARGIN_BOTTOM) {
      pages.push(currentPage);
      currentPage = [];
      y = PAGE_HEIGHT - MARGIN_TOP;
    }
  }

  if (currentPage.length > 0) {
    pages.push(currentPage);
  }

  return pages;
}

function buildPdf(pages) {
  const objects = [];

  function addObject(body) {
    objects.push(body);
    return objects.length;
  }

  const catalogId = addObject("");
  const pagesId = addObject("");
  const fontBodyId = addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const fontHeadingId = addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");

  const pageRefs = [];

  for (const page of pages) {
    const contentStream = page
      .map(
        (line) =>
          `BT\n/${line.fontKey} ${line.fontSize} Tf\n1 0 0 1 ${line.x} ${line.y} Tm\n(${escapePdfString(line.text)}) Tj\nET`
      )
      .join("\n");
    const contentId = addObject(`<< /Length ${Buffer.byteLength(contentStream, "latin1")} >>\nstream\n${contentStream}\nendstream`);
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 ${fontBodyId} 0 R /F2 ${fontHeadingId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageRefs.push(`${pageId} 0 R`);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Count ${pageRefs.length} /Kids [${pageRefs.join(" ")}] >>`;

  let pdf = "%PDF-1.4\n";
  const offsets = [0];

  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefStart = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";

  for (let index = 1; index < offsets.length; index += 1) {
    pdf += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }

  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

async function main() {
  const [inputPath, outputPath] = process.argv.slice(2);
  if (!inputPath || !outputPath) {
    throw new Error("Usage: node scripts/create-pdf-from-markdown.js <input.md> <output.pdf>");
  }

  const markdown = await fs.readFile(path.resolve(inputPath), "utf8");
  const blocks = parseMarkdownBlocks(markdown);
  const lines = expandBlocksToLines(blocks);
  const pages = paginateLines(lines);
  const pdfBuffer = buildPdf(pages);

  await fs.mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
  await fs.writeFile(path.resolve(outputPath), pdfBuffer);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
