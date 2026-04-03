import { promises as fs } from "node:fs";
import path from "node:path";
import { SUPPORTED_EXTENSIONS } from "./document-parsers.js";

function sanitizeSegment(segment) {
  return segment
    .replace(/[^a-zA-Z0-9._ -]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/\.+$/, "");
}

function sanitizeRelativePath(relativePath, fallbackName) {
  const raw = relativePath || fallbackName;
  const parts = raw
    .split(/[\\/]+/)
    .map((part) => sanitizeSegment(part))
    .filter((part) => part && part !== "." && part !== "..");

  if (parts.length === 0) {
    parts.push(sanitizeSegment(fallbackName) || `upload-${Date.now()}.txt`);
  }

  return path.join(...parts);
}

async function walkFiles(rootPath, results) {
  let entries = [];

  try {
    entries = await fs.readdir(rootPath, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return;
    }

    throw error;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }

    const fullPath = path.join(rootPath, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(fullPath, results);
      continue;
    }

    const extension = path.extname(entry.name).toLowerCase();
    const stats = await fs.stat(fullPath);
    results.push({
      name: entry.name,
      relativePath: path.relative(rootPath, fullPath),
      fullPath,
      extension,
      size: stats.size,
      supported: SUPPORTED_EXTENSIONS.has(extension)
    });
  }
}

export async function listStoredFiles(rootPath) {
  const results = [];
  await walkFiles(path.resolve(rootPath), results);
  return results.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

export async function writeUploadedDocuments(rootPath, files) {
  const resolvedRoot = path.resolve(rootPath);
  await fs.mkdir(resolvedRoot, { recursive: true });
  const written = [];

  for (const file of files ?? []) {
    const relativePath = sanitizeRelativePath(file.relativePath, file.name);
    const extension = path.extname(relativePath).toLowerCase();

    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      throw new Error(`Unsupported file type: ${file.name}`);
    }

    if (!file.dataBase64) {
      throw new Error(`Missing file payload for ${file.name}`);
    }

    const absolutePath = path.join(resolvedRoot, relativePath);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, Buffer.from(file.dataBase64, "base64"));

    const stats = await fs.stat(absolutePath);
    written.push({
      name: path.basename(absolutePath),
      relativePath,
      fullPath: absolutePath,
      extension,
      size: stats.size
    });
  }

  return written;
}

export async function clearStoredDocuments(rootPath) {
  await fs.rm(path.resolve(rootPath), { recursive: true, force: true });
}
