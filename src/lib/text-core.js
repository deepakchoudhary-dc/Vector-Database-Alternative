const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "has",
  "he",
  "in",
  "is",
  "it",
  "its",
  "of",
  "on",
  "or",
  "that",
  "the",
  "their",
  "there",
  "this",
  "to",
  "was",
  "were",
  "will",
  "with",
  "under",
  "into",
  "if",
  "than",
  "then",
  "them",
  "such",
  "shall",
  "may",
  "must",
  "can",
  "could",
  "would",
  "should",
  "any",
  "all",
  "each",
  "other",
  "more",
  "most",
  "no",
  "not",
  "do",
  "does",
  "did",
  "how",
  "what",
  "when",
  "where",
  "why",
  "who",
  "which",
  "your",
  "our",
  "you",
  "we",
  "they",
  "i"
]);

export function normalizeWhitespace(text) {
  return text.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function preview(text, maxLength = 260) {
  const normalized = normalizeWhitespace(text);
  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, maxLength - 3).trimEnd()}...`;
}

export function splitIntoParagraphs(text) {
  return normalizeWhitespace(text)
    .split(/\n\s*\n/g)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function splitIntoSentences(text) {
  return normalizeWhitespace(text)
    .split(/(?<=[.!?])\s+(?=[A-Z0-9])/g)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

export function tokenize(text) {
  return normalizeWhitespace(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token && !STOPWORDS.has(token) && (token.length > 1 || /^\d+$/.test(token)));
}

export function uniqueTokens(text) {
  return [...new Set(tokenize(text))];
}

export function topKeywords(text, limit = 8) {
  const counts = new Map();

  for (const token of tokenize(text)) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, limit)
    .map(([token]) => token);
}

export function overlapStats(query, target) {
  const queryTerms = uniqueTokens(query);
  const targetTerms = new Set(uniqueTokens(target));
  const matches = queryTerms.filter((term) => targetTerms.has(term));
  const coverage = queryTerms.length === 0 ? 0 : matches.length / queryTerms.length;

  return {
    matches,
    coverage
  };
}

export function extractiveSummary(text, maxSentences = 2) {
  const sentences = splitIntoSentences(text);

  if (sentences.length === 0) {
    return preview(text, 180);
  }

  return sentences.slice(0, maxSentences).join(" ");
}

export function stableHash(value) {
  let laneA = 2166136261;
  let laneB = 374761393;

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    laneA = Math.imul(laneA ^ code, 16777619);
    laneB = Math.imul(laneB ^ code, 668265263);
  }

  return `${(laneA >>> 0).toString(16).padStart(8, "0")}${(laneB >>> 0).toString(16).padStart(8, "0")}`;
}
