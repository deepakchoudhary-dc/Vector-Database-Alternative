import { promises as fs } from "node:fs";
import path from "node:path";
import { loadDocument, SUPPORTED_EXTENSIONS } from "./document-parsers.js";

async function walk(inputPath, files) {
  const stats = await fs.stat(inputPath);

  if (stats.isFile()) {
    files.push(inputPath);
    return;
  }

  const entries = await fs.readdir(inputPath, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }

    const entryPath = path.join(inputPath, entry.name);

    if (entry.isDirectory()) {
      await walk(entryPath, files);
      continue;
    }

    files.push(entryPath);
  }
}

export async function collectDocuments(inputPath) {
  const resolvedInputPath = path.resolve(inputPath);
  const inputStats = await fs.stat(resolvedInputPath);
  const corpusRoot = inputStats.isDirectory() ? resolvedInputPath : path.dirname(resolvedInputPath);
  const discoveredFiles = [];
  await walk(resolvedInputPath, discoveredFiles);

  const supportedFiles = discoveredFiles.filter((filePath) => SUPPORTED_EXTENSIONS.has(path.extname(filePath).toLowerCase()));
  const documents = [];

  for (const filePath of supportedFiles) {
    const document = await loadDocument(filePath);
    if (document) {
      const relativePath = inputStats.isDirectory() ? path.relative(corpusRoot, filePath) : path.basename(filePath);
      documents.push({
        ...document,
        path: relativePath.replace(/\\/g, "/")
      });
    }
  }

  return documents.sort((left, right) => left.path.localeCompare(right.path));
}

export async function ensureParentDirectory(filePath) {
  const directory = path.dirname(path.resolve(filePath));
  await fs.mkdir(directory, { recursive: true });
}

export async function writeJson(filePath, data) {
  await ensureParentDirectory(filePath);
  await fs.writeFile(path.resolve(filePath), `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

export async function readJson(filePath) {
  const raw = await fs.readFile(path.resolve(filePath), "utf8");
  return JSON.parse(raw);
}
