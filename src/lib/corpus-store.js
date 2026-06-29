import { promises as fs } from "node:fs";
import path from "node:path";
import { SUPPORTED_EXTENSIONS } from "./document-parsers.js";
import { HttpError, assertPathWithin } from "./errors.js";

export const UPLOAD_LIMITS = {
  maxFiles: 64,
  maxFileSizeBytes: 10 * 1024 * 1024,
  maxTotalSizeBytes: 30 * 1024 * 1024,
  maxRelativePathLength: 240
};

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

function estimateDecodedBytes(base64Payload) {
  const normalized = base64Payload.replace(/\s+/g, "");
  const padding = normalized.endsWith("==") ? 2 : normalized.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((normalized.length * 3) / 4) - padding);
}

function decodeBase64Payload(dataBase64, fileName) {
  if (typeof dataBase64 !== "string" || dataBase64.trim().length === 0) {
    throw new HttpError(400, `Missing file payload for ${fileName}`);
  }

  const normalized = dataBase64.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(normalized) || normalized.length % 4 !== 0) {
    throw new HttpError(400, `File payload is not valid base64 for ${fileName}`);
  }

  return Buffer.from(normalized, "base64");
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

  if (!Array.isArray(files) || files.length === 0) {
    throw new HttpError(400, "No files were provided for upload.");
  }

  if (files.length > UPLOAD_LIMITS.maxFiles) {
    throw new HttpError(400, `Maximum ${UPLOAD_LIMITS.maxFiles} files are allowed per upload.`);
  }

  let estimatedTotalBytes = 0;

  for (const file of files) {
    const relativePath = sanitizeRelativePath(file.relativePath, file.name);
    const extension = path.extname(relativePath).toLowerCase();
    const fileLabel = file.name || relativePath;

    if (relativePath.length > UPLOAD_LIMITS.maxRelativePathLength) {
      throw new HttpError(400, `File path is too long for ${fileLabel}.`);
    }

    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      throw new HttpError(400, `Unsupported file type: ${fileLabel}`);
    }

    const normalizedBase64 = typeof file.dataBase64 === "string" ? file.dataBase64.replace(/\s+/g, "") : "";
    const estimatedDecodedBytes = estimateDecodedBytes(normalizedBase64);
    if (estimatedDecodedBytes > UPLOAD_LIMITS.maxFileSizeBytes) {
      throw new HttpError(413, `File ${fileLabel} exceeds the maximum file size of ${UPLOAD_LIMITS.maxFileSizeBytes} bytes.`);
    }

    estimatedTotalBytes += estimatedDecodedBytes;
    if (estimatedTotalBytes > UPLOAD_LIMITS.maxTotalSizeBytes) {
      throw new HttpError(413, `Upload batch exceeds the maximum total size of ${UPLOAD_LIMITS.maxTotalSizeBytes} bytes.`);
    }

    const payloadBuffer = decodeBase64Payload(file.dataBase64, fileLabel);

    const absolutePath = path.resolve(resolvedRoot, relativePath);
    assertPathWithin(resolvedRoot, absolutePath, "upload path");
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, payloadBuffer);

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
  const resolvedRoot = path.resolve(rootPath);

  try {
    await fs.rm(resolvedRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EPERM") {
      await fs.chmod(resolvedRoot, 0o700).catch(() => {});
      await fs.rm(resolvedRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } else {
      throw error;
    }
  }

  await fs.mkdir(resolvedRoot, { recursive: true });
}
