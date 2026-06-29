import { normalizeWhitespace, uniqueTokens } from "./text-core.js";

const INTENT_DEFINITIONS = [
  {
    name: "comparison",
    answerType: "comparison",
    patterns: [/\bcompare\b/i, /\bdifference between\b/i, /\bversus\b/i, /\bvs\.?\b/i],
    cueTerms: ["difference", "compared", "versus", "whereas", "unlike"]
  },
  {
    name: "temporal",
    answerType: "time",
    patterns: [
      /how long/i,
      /how often/i,
      /\bwhen\b/i,
      /\bwithin\b/i,
      /\bduration\b/i,
      /\bdeadline\b/i,
      /\bretained\b/i,
      /\bexpires?\b/i,
      /\brecovery (?:time|point) objective\b/i,
      /\b(?:response|restoration) target\b/i
    ],
    cueTerms: [
      "minute",
      "minutes",
      "hour",
      "hours",
      "day",
      "days",
      "week",
      "weeks",
      "month",
      "months",
      "year",
      "years",
      "within",
      "before",
      "after",
      "term",
      "period",
      "duration"
    ]
  },
  {
    name: "definition",
    answerType: "definition",
    patterns: [/^\s*what (?:is|are)\b/i, /\bdefine\b/i, /\bmeaning of\b/i, /\bwhat does .+ mean\b/i],
    cueTerms: ["means", "refers to", "defined as", "is all about", "describes"]
  },
  {
    name: "explanation",
    answerType: "explanation",
    patterns: [/\bwhy\b/i, /\bexplain\b/i, /\bhow does\b/i],
    cueTerms: ["because", "therefore", "helps", "allows", "results", "leads", "reason"]
  },
  {
    name: "quantity",
    answerType: "quantity",
    patterns: [/\bhow many\b/i, /\bhow much\b/i, /\bnumber of\b/i],
    cueTerms: ["number", "total", "amount", "percent", "percentage"]
  },
  {
    name: "obligation",
    answerType: "requirement",
    patterns: [/\brequired\b/i, /\bmust\b/i, /\bshall\b/i, /\bobligation/i, /\bwhat .*required\b/i, /\bwhat .*controls?\b/i],
    cueTerms: ["must", "shall", "required", "obligation", "obligations", "responsible", "responsibility"]
  },
  {
    name: "exception",
    answerType: "exception",
    patterns: [/\bexcept\b/i, /\bunless\b/i, /\bexcluded\b/i, /\bdoes not apply\b/i],
    cueTerms: ["except", "unless", "excluded", "does not apply", "not apply"]
  },
  {
    name: "survival",
    answerType: "condition",
    patterns: [/\bsurvive\b/i, /\bsurvival\b/i, /\bafter termination\b/i, /\bpost[- ]termination\b/i],
    cueTerms: ["survive", "survival", "termination", "terminate", "post-termination", "after termination"]
  },
  {
    name: "liability",
    answerType: "limit",
    patterns: [/\bliability\b/i, /\bcap\b/i, /\blimit\b/i, /\bmaximum\b/i, /\bnot exceed\b/i],
    cueTerms: ["liability", "cap", "limit", "maximum", "aggregate", "not exceed", "damages"]
  },
  {
    name: "security",
    answerType: "requirement",
    patterns: [/\bsecurity\b/i, /\baccess\b/i, /\bauthentication\b/i, /\bencryption\b/i, /\baudit\b/i],
    cueTerms: ["security", "access control", "authentication", "authorization", "logging", "monitoring", "encryption", "audit", "privileged"]
  },
  {
    name: "approval",
    answerType: "procedure",
    patterns: [/\bapprovals?\b/i, /\bapprove(?:d|s)?\b/i, /\bworkflow\b/i, /\bprocess\b/i, /\brecorded\b/i, /\bwho approves\b/i],
    cueTerms: ["approval", "approvals", "approve", "approved", "workflow", "process", "review", "recorded", "ticket", "credentials", "activated"]
  },
  {
    name: "procurement",
    answerType: "procedure",
    patterns: [/\bprocurement\b/i, /\bpurchase\b/i, /\bcontract\b/i, /\bvendor\b/i],
    cueTerms: ["procurement", "purchase", "purchases", "contract", "contracts", "finance", "legal", "security", "vendor"]
  },
  {
    name: "records-retention",
    answerType: "time",
    patterns: [/\bretained\b/i, /\bretention (?:period|schedule|policy)\b/i, /\bexpires?\b/i],
    cueTerms: ["retain", "retention", "expire", "years", "days", "months", "backup", "logs", "records"]
  },
  {
    name: "list",
    answerType: "list",
    patterns: [/\bwhich\b/i, /\blist\b/i, /\bwhat (?:controls|requirements|steps|activities|items|factors)\b/i],
    cueTerms: ["include", "includes", "such as", "following", "required"]
  }
];

const LOW_SIGNAL_TERMS = new Set([
  "must",
  "shall",
  "required",
  "before",
  "after",
  "within",
  "review",
  "days",
  "day",
  "minutes",
  "minute",
  "hours",
  "hour",
  "weeks",
  "week",
  "months",
  "month",
  "years",
  "year",
  "teams",
  "team",
  "need",
  "needed"
]);

export function isLowSignalTerm(term) {
  return LOW_SIGNAL_TERMS.has(stemToken(term));
}

const CONCEPT_EXPANSIONS = {
  obligation: ["obligation", "obligations", "must", "shall", "required", "responsible", "responsibility"],
  survive: ["survive", "survival", "after termination", "termination", "post-termination"],
  survival: ["survive", "survival", "after termination", "termination", "post-termination"],
  termination: ["termination", "terminate", "terminated", "survive", "survival"],
  security: ["security", "control", "controls", "authentication", "authorization", "logging", "monitoring", "encryption", "audit"],
  controls: ["control", "controls", "required", "must", "policy", "enforce"],
  control: ["control", "controls", "required", "must", "policy", "enforce"],
  access: ["access", "privileged", "authorization", "role-based", "credentials", "approval", "authentication"],
  liability: ["liability", "cap", "limit", "maximum", "aggregate", "not exceed"],
  cap: ["cap", "limit", "maximum", "not exceed", "aggregate liability"],
  payment: ["payment", "fees", "invoice", "payable", "accrued"],
  confidentiality: ["confidentiality", "confidential", "trade secret", "disclosure"],
  approval: ["approval", "approve", "workflow", "review", "manager", "security"],
  approvals: ["approval", "approvals", "approve", "approved", "workflow", "manager", "security", "recorded"],
  production: ["production", "privileged", "live", "runtime", "operational"],
  credentials: ["credentials", "access", "activated", "approval", "approve", "authentication"],
  activated: ["activated", "credentials", "approval", "recorded", "access management"],
  subprocessor: ["subprocessor", "subprocessors", "processor", "notice", "advance notice"],
  notice: ["notice", "advance notice", "notify", "notification"],
  breach: ["breach", "incident", "security incident", "notify", "notification"],
  purchase: ["purchase", "purchases", "procurement", "approval", "finance", "vice president"],
  purchases: ["purchase", "purchases", "procurement", "approval", "finance", "vice president"],
  procurement: ["procurement", "purchase", "purchases", "contract", "security", "legal", "review"],
  contract: ["contract", "contracts", "signature", "review", "legal", "security"],
  contracts: ["contract", "contracts", "signature", "review", "legal", "security"],
  ai: ["ai", "artificial intelligence", "processing", "security", "legal"],
  review: ["review", "security", "legal", "finance", "approval", "approve"],
  failover: ["failover", "regional failover", "outage", "region", "disaster", "recovery"],
  disaster: ["disaster", "failover", "recovery", "outage", "region"],
  prohibited: ["prohibited", "may not", "suspend", "credentials", "malware", "reverse engineer"],
  activities: ["activities", "credentials", "malware", "scrape", "reverse engineer"],
  retained: ["retained", "retention", "expire", "years", "days"],
  retention: ["retention", "retain", "customer retention", "repeat customer", "churn", "loyalty"],
  backup: ["backup", "backups", "expire", "days"],
  response: ["response", "respond", "update", "status updates", "severity"],
  severity: ["severity", "response", "restoration", "minutes", "hours"]
};

function stemToken(token) {
  let stem = token.toLowerCase();

  if (stem.length > 5 && stem.endsWith("ies")) {
    return `${stem.slice(0, -3)}y`;
  }

  if (stem.length > 4 && stem.endsWith("ing")) {
    stem = stem.slice(0, -3);
  } else if (stem.length > 4 && stem.endsWith("ed")) {
    stem = stem.slice(0, -2);
  } else if (stem.length > 4 && stem.endsWith("es")) {
    stem = stem.slice(0, -2);
  } else if (stem.length > 3 && stem.endsWith("s")) {
    stem = stem.slice(0, -1);
  }

  return stem;
}

function uniqueStems(text) {
  return [...new Set(uniqueTokens(text).map((token) => stemToken(token)).filter(Boolean))];
}

function containsPhrase(text, phrase) {
  if (phrase.includes(" ")) {
    return text.includes(phrase);
  }

  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(text);
}

function buildPhrases(terms) {
  const phrases = [];

  for (let index = 0; index < terms.length - 1; index += 1) {
    phrases.push(`${terms[index]} ${terms[index + 1]}`);
  }

  for (let index = 0; index < terms.length - 2; index += 1) {
    phrases.push(`${terms[index]} ${terms[index + 1]} ${terms[index + 2]}`);
  }

  return [...new Set(phrases)].slice(0, 8);
}

function detectIntents(query) {
  return INTENT_DEFINITIONS.filter((definition) => definition.patterns.some((pattern) => pattern.test(query)));
}

function expandConceptTerms(terms, intents) {
  const expansions = new Set();

  for (const term of terms) {
    const stem = stemToken(term);

    for (const [concept, relatedTerms] of Object.entries(CONCEPT_EXPANSIONS)) {
      const conceptStem = stemToken(concept);

      if (stem === conceptStem) {
        relatedTerms.forEach((entry) => expansions.add(entry));
      }
    }
  }

  for (const intent of intents) {
    intent.cueTerms.forEach((term) => expansions.add(term));
  }

  return [...expansions];
}

function coverage(matched, total) {
  return total === 0 ? 0 : matched.length / total;
}

function weightedCoverage(matched, allTerms) {
  if (allTerms.length === 0) {
    return 0;
  }

  const matchedSet = new Set(matched);
  let numerator = 0;
  let denominator = 0;

  for (const term of allTerms) {
    const weight = LOW_SIGNAL_TERMS.has(stemToken(term)) ? 0.35 : 1;
    denominator += weight;
    if (matchedSet.has(term)) {
      numerator += weight;
    }
  }

  return denominator === 0 ? 0 : numerator / denominator;
}

function computeAnswerSignal(answerType, loweredText) {
  if (answerType === "time") {
    return /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|thirty|ninety)\b/i.test(loweredText) &&
      /\b(minute|minutes|hour|hours|day|days|week|weeks|month|months|year|years|business day|business days|quarter)\b/i.test(
        loweredText
      )
      ? 1
      : 0;
  }

  if (answerType === "requirement") {
    return /\b(must|shall|required|prohibited|restricted)\b/i.test(loweredText) ? 1 : 0;
  }

  if (answerType === "limit") {
    return /\b(limit|cap|maximum|not exceed|aggregate)\b/i.test(loweredText) ? 1 : 0;
  }

  if (answerType === "exception") {
    return /\b(except|unless|does not apply|excluded)\b/i.test(loweredText) ? 1 : 0;
  }

  if (answerType === "procedure") {
    return /\b(approve|review|record|ticket|workflow|process)\b/i.test(loweredText) ? 1 : 0;
  }

  if (answerType === "definition") {
    return /\b(means|refers to|defined as|is all about|describes)\b/i.test(loweredText) ? 1 : 0;
  }

  if (answerType === "explanation") {
    return /\b(because|therefore|helps|allows|results in|leads to|reason)\b/i.test(loweredText) ? 1 : 0;
  }

  if (answerType === "comparison") {
    return /\b(whereas|while|unlike|compared with|difference)\b/i.test(loweredText) ? 1 : 0;
  }

  if (answerType === "list") {
    return /(?:^|\n)\s*(?:[-*\u2022]|\d+[\.\)])\s+/m.test(normalizedTextForSignal(loweredText)) ||
      /\b(include|includes|following|such as)\b/i.test(loweredText)
      ? 1
      : 0;
  }

  return 0;
}

function normalizedTextForSignal(text) {
  return text.replace(/\r\n/g, "\n");
}

export function analyzeQuery(query) {
  const normalized = normalizeWhitespace(query);
  const lowered = normalized.toLowerCase();
  const terms = uniqueTokens(normalized);
  const stems = uniqueStems(normalized);
  const intents = detectIntents(lowered);
  const phrases = buildPhrases(terms);
  const cueTerms = [...new Set(intents.flatMap((intent) => intent.cueTerms))];
  const conceptTerms = expandConceptTerms(terms, intents);
  const answerType = intents[0]?.answerType ?? "fact";

  return {
    raw: query,
    normalized,
    lowered,
    terms,
    stems,
    phrases,
    intents: intents.map((intent) => intent.name),
    cueTerms,
    conceptTerms,
    answerType
  };
}

export function scoreTextAgainstQuery(text, analysis) {
  const normalized = normalizeWhitespace(text);
  const lowered = normalized.toLowerCase();
  const termSet = new Set(uniqueTokens(normalized));
  const stemSet = new Set(uniqueStems(normalized));
  const exactMatches = analysis.terms.filter((term) => termSet.has(term));
  const stemMatches = analysis.stems.filter((stem) => stemSet.has(stem));
  const phraseMatches = analysis.phrases.filter((phrase) => containsPhrase(lowered, phrase));
  const cueMatches = analysis.cueTerms.filter((term) => containsPhrase(lowered, term.toLowerCase()));
  const conceptMatches = analysis.conceptTerms.filter((term) => containsPhrase(lowered, term.toLowerCase()));
  const answerSignal = computeAnswerSignal(analysis.answerType, lowered);
  const score = Math.min(
    1,
    weightedCoverage(exactMatches, analysis.terms) * 0.34 +
      weightedCoverage(stemMatches, analysis.stems) * 0.14 +
      coverage(phraseMatches, analysis.phrases.length) * 0.2 +
      coverage(cueMatches, analysis.cueTerms.length) * 0.14 +
      coverage(conceptMatches, analysis.conceptTerms.length) * 0.12 +
      answerSignal * 0.06
  );

  return {
    score,
    exactMatches,
    stemMatches,
    phraseMatches,
    cueMatches,
    conceptMatches,
    answerSignal
  };
}

export function scoreNodeAgainstAnalysis(node, analysis) {
  const title = scoreTextAgainstQuery(node.title, analysis);
  const summary = scoreTextAgainstQuery(node.summary, analysis);
  const content = scoreTextAgainstQuery(node.content, analysis);
  const keywords = scoreTextAgainstQuery(node.keywords.join(" "), analysis);
  const breadcrumb = scoreTextAgainstQuery(node.breadcrumb.join(" "), analysis);
  let score = Math.min(
    1,
    title.score * 0.26 + summary.score * 0.2 + content.score * 0.32 + keywords.score * 0.12 + breadcrumb.score * 0.1
  );

  if (node.kind === "paragraph" && content.score > 0.18) {
    score = Math.min(1, score + 0.04);
  }

  if (node.kind === "section" && node.children.length > 0 && summary.score > 0.12) {
    score = Math.min(1, score + 0.02);
  }

  if (title.phraseMatches.length > 0) {
    score = Math.min(1, score + 0.03);
  }

  const titleSpecificMatches = [...title.exactMatches, ...title.stemMatches, ...breadcrumb.exactMatches, ...breadcrumb.stemMatches].filter(
    (term) => !isLowSignalTerm(term)
  );
  if (titleSpecificMatches.length > 0) {
    score = Math.min(1, score + 0.06);
  }

  const contentSpecificPhrases = [...content.phraseMatches, ...summary.phraseMatches].filter((phrase) => {
    return phrase.split(/\s+/).some((term) => !isLowSignalTerm(term));
  });
  if (contentSpecificPhrases.length > 0) {
    score = Math.min(1, score + 0.04);
  }

  const matches = [
    ...title.exactMatches,
    ...summary.exactMatches,
    ...content.exactMatches,
    ...title.phraseMatches,
    ...summary.phraseMatches,
    ...content.phraseMatches,
    ...title.cueMatches,
    ...summary.cueMatches,
    ...content.cueMatches
  ];

  return {
    score,
    matches: [...new Set(matches)],
    signals: {
      title,
      summary,
      content,
      keywords,
      breadcrumb
    }
  };
}

export function describeNodeMatch(match) {
  const reasons = [];

  if (match.signals.title.phraseMatches.length > 0) {
    reasons.push(`title phrases: ${match.signals.title.phraseMatches.join(", ")}`);
  }

  if (match.signals.content.cueMatches.length > 0) {
    reasons.push(`evidence cues: ${match.signals.content.cueMatches.slice(0, 4).join(", ")}`);
  }

  if (match.signals.content.exactMatches.length > 0) {
    reasons.push(`content matches: ${match.signals.content.exactMatches.slice(0, 5).join(", ")}`);
  }

  if (match.signals.content.conceptMatches.length > 0) {
    reasons.push(`concepts: ${match.signals.content.conceptMatches.slice(0, 4).join(", ")}`);
  }

  if (match.signals.summary.exactMatches.length > 0) {
    reasons.push(`summary matches: ${match.signals.summary.exactMatches.slice(0, 4).join(", ")}`);
  }

  if (match.signals.content.answerSignal > 0 || match.signals.summary.answerSignal > 0) {
    reasons.push("answer-shaped evidence");
  }

  return reasons.slice(0, 3).join("; ");
}
