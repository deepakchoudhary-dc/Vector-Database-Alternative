import { promises as fs } from "node:fs";
import path from "node:path";
import { loadDocument, SUPPORTED_EXTENSIONS } from "./document-parsers.js";

function isWindowsDriveRoot(inputPath) {
  const resolvedPath = path.resolve(inputPath);
  const parsed = path.parse(resolvedPath);
  return process.platform === "win32" && resolvedPath.toLowerCase() === parsed.root.toLowerCase();
}

function virtualDirectoryStats() {
  return {
    isFile: () => false,
    isDirectory: () => true
  };
}

async function safeStat(inputPath) {
  try {
    return await fs.stat(inputPath);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "EPERM" && isWindowsDriveRoot(inputPath)) {
      return virtualDirectoryStats();
    }

    throw error;
  }
}

async function walk(inputPath, files) {
  const stats = await safeStat(inputPath);

  if (stats.isFile()) {
    files.push(inputPath);
    return;
  }

  let entries = [];
  try {
    entries = await fs.readdir(inputPath, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === "object" && error.code === "EPERM" && isWindowsDriveRoot(inputPath)) {
      throw new Error(`Cannot read ${inputPath}. Choose a project folder instead of the drive root, or grant read access to the drive root.`);
    }

    throw error;
  }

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

function toRelativePath(inputStats, corpusRoot, filePath) {
  const relativePath = inputStats.isDirectory() ? path.relative(corpusRoot, filePath) : path.basename(filePath);
  return relativePath.replace(/\\/g, "/");
}

async function collectDocumentsInternal(inputPath, { continueOnError }) {
  const resolvedInputPath = path.resolve(inputPath);
  const inputStats = await safeStat(resolvedInputPath);
  const corpusRoot = inputStats.isDirectory() ? resolvedInputPath : path.dirname(resolvedInputPath);
  const discoveredFiles = [];
  await walk(resolvedInputPath, discoveredFiles);

  const supportedFiles = discoveredFiles.filter((filePath) => SUPPORTED_EXTENSIONS.has(path.extname(filePath).toLowerCase()));
  const documents = [];
  const failures = [];

  for (const filePath of supportedFiles) {
    const normalizedPath = toRelativePath(inputStats, corpusRoot, filePath);

    try {
      const document = await loadDocument(filePath);
      if (document) {
        documents.push({
          ...document,
          path: normalizedPath
        });
      }
    } catch (error) {
      if (!continueOnError) {
        throw error;
      }

      failures.push({
        path: normalizedPath,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  documents.sort((left, right) => left.path.localeCompare(right.path));
  return { documents, failures };
}

export async function collectDocuments(inputPath) {
  const result = await collectDocumentsInternal(inputPath, { continueOnError: false });
  return result.documents;
}

export async function collectDocumentsWithDiagnostics(inputPath) {
  return collectDocumentsInternal(inputPath, { continueOnError: true });
}

export async function ensureParentDirectory(filePath) {
  const directory = path.dirname(path.resolve(filePath));
  await fs.mkdir(directory, { recursive: true });
}

export async function writeJson(filePath, data) {
  const resolvedPath = path.resolve(filePath);
  await ensureParentDirectory(resolvedPath);
  const tempPath = `${resolvedPath}.${process.pid}.${Date.now()}.tmp`;

  try {
    await fs.writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    await fs.rename(tempPath, resolvedPath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function readJson(filePath) {
  const raw = await fs.readFile(path.resolve(filePath), "utf8");
  return JSON.parse(raw);
}
