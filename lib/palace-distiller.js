"use strict";

const NOISE_RE = /^\[?(?:blank_audio|music|noise|silence|applause|laughter|inaudible)\]?$/i;
const FILLER_RE = /^(?:um+|uh+|hmm+|ah+|oh+|ok|okay|yeah|yep|nope|no|yes|hey|hi|hello|thanks|thank you|bye|goodbye)[.!?]*$/i;
const COMMITMENT_RE = /\b(?:need to|have to|got to|gotta|don't forget|remember to|remind me|todo|to do|pick up|buy|grab|order|send|call|email|text|fix|deploy|build|check|schedule|finish|clean|bring)\b/i;
const IDEA_RE = /\b(?:idea|what if|we should|could we|let's build|brainstorm|concept|imagine if|maybe we)\b/i;
const QUESTION_RE = /\?$|\b(?:what|when|where|who|why|how|can you|do we|is there)\b/i;

const KNOWN_APPS = [
  "waymark",
  "home-hub",
  "home hub",
  "cad-studio",
  "cad studio",
  "esp-flasher",
  "disc-caster",
  "sound-caster",
  "media-caster",
  "paper-caster",
  "vision-lab",
  "knowledge-graph",
  "knowledge graph",
  "mqtt-profiler",
  "even-caster",
  "pocket cloud",
];

const KNOWN_ROOMS = [
  "kitchen",
  "office",
  "living room",
  "sitting room",
  "media room",
  "garage",
  "nursery",
  "bedroom",
  "basement",
  "backyard",
  "front door",
  "upstairs",
  "downstairs",
];

const STOPWORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "have", "what", "when", "where",
  "your", "about", "just", "like", "into", "over", "then", "they", "them", "some",
  "need", "want", "will", "would", "could", "should", "make", "sure", "really", "going",
  "sheet", "list", "pocket", "cloud", "mental", "palace", "today", "thing", "stuff",
]);

function extractKeywords(text) {
  return Array.from(
    new Set(
      String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    )
  );
}

function summarizeTitle(text, category) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  const stripped = clean
    .replace(/^(?:i |we )?(?:need to|have to|gotta|remember to|don't forget to|remind me to|idea:?)\s+/i, "")
    .replace(/[.!?]+$/, "");
  const words = stripped.split(/\s+/).slice(0, 6).join(" ");
  if (!words) return category;
  return words.charAt(0).toUpperCase() + words.slice(1, 52);
}

function extractTags(text, { roomHint = "", existingSheets = [] } = {}) {
  const lower = String(text || "").toLowerCase();
  const tags = new Set();

  if (roomHint) tags.add(String(roomHint).toLowerCase());
  for (const room of KNOWN_ROOMS) {
    if (lower.includes(room)) tags.add(room);
  }
  for (const app of KNOWN_APPS) {
    if (lower.includes(app)) tags.add(app.replace(/\s+/g, "-"));
  }

  const spokenWords = new Set(extractKeywords(text));
  for (const sheet of existingSheets || []) {
    if (!sheet || !sheet.name || sheet.isMentalPalace) continue;
    const sheetWords = extractKeywords(sheet.name);
    const hits = sheetWords.filter((w) => spokenWords.has(w));
    if (hits.length > 0 && (hits.length >= Math.min(2, sheetWords.length) || sheetWords.length === 1)) {
      tags.add(`waymark:${sheet.name}`);
    }
  }

  return Array.from(tags).slice(0, 8);
}

function distillTranscript({
  transcript,
  source = "scribe",
  roomHint = "",
  existingSheets = [],
  existingMemories = [],
} = {}) {
  const clean = String(transcript || "").replace(/\s+/g, " ").trim();
  if (!clean || NOISE_RE.test(clean) || FILLER_RE.test(clean)) {
    return { keep: false, reason: "noise-or-filler" };
  }

  const words = clean.split(/\s+/);
  if (words.length < 4 && !COMMITMENT_RE.test(clean) && !IDEA_RE.test(clean)) {
    return { keep: false, reason: "too-short" };
  }

  let category = "Highlight";
  if (COMMITMENT_RE.test(clean)) {
    category = "Commitment";
  } else if (IDEA_RE.test(clean)) {
    category = "Idea";
  } else if (QUESTION_RE.test(clean) && words.length < 8) {
    // Brief passing questions aren't durable memories unless paired with recall
    const recall = findContextualRecall({ text: clean, sheets: existingSheets, memories: existingMemories });
    return { keep: false, reason: "passing-question", recall };
  }

  const tags = extractTags(clean, { roomHint, existingSheets });
  const title = summarizeTitle(clean, category);
  const recall = findContextualRecall({ text: clean, sheets: existingSheets, memories: existingMemories });

  return {
    keep: true,
    entry: {
      title,
      category,
      content: clean,
      tags,
      author: "Even G2",
      updated: new Date().toISOString(),
      status: category === "Commitment" ? "Open" : "Active",
      source,
    },
    recall,
  };
}

function findContextualRecall({ text, sheets = [], memories = [] } = {}) {
  const spoken = new Set(extractKeywords(text));
  if (!spoken.size) return null;

  let best = null;
  let bestScore = 0;

  for (const sheet of sheets || []) {
    if (!sheet || !sheet.name || sheet.isMentalPalace) continue;
    const kw = extractKeywords(sheet.name);
    if (!kw.length) continue;
    const hits = kw.filter((w) => spoken.has(w));
    const score = hits.length + (hits.length === kw.length ? 1 : 0);
    if (hits.length > 0 && score > bestScore) {
      bestScore = score;
      best = {
        kind: "waymark_sheet",
        sheetId: sheet.id,
        title: `Waymark: ${sheet.name}`,
        lines: [
          `Matched sheet: ${sheet.name}`,
          sheet.modifiedTime ? `Updated: ${String(sheet.modifiedTime).slice(0, 10)}` : "Tap to open sheet on lenses",
        ],
        matchedKeywords: hits,
      };
    }
  }

  for (const mem of memories || []) {
    if (!mem || (!mem.title && !mem.content)) continue;
    const kw = extractKeywords(`${mem.title} ${(mem.tags || []).join(" ")} ${mem.content}`);
    const hits = kw.filter((w) => spoken.has(w));
    const score = hits.length;
    if (hits.length >= 2 && score > bestScore) {
      bestScore = score;
      best = {
        kind: "memory",
        memoryId: mem.id,
        title: `Recall: ${mem.title || mem.category}`,
        lines: [
          `[${mem.category}] ${mem.content}`,
          mem.updated ? `Captured: ${String(mem.updated).slice(0, 16).replace("T", " ")}` : "",
        ].filter(Boolean),
        matchedKeywords: hits,
      };
    }
  }

  return best;
}

function buildDayRecap({ dateStr, memories = [], agySessions = [] } = {}) {
  const today = dateStr || new Date().toISOString().slice(0, 10);
  const todaysMem = memories.filter((m) => String(m.updated || "").startsWith(today));
  const commitments = todaysMem.filter((m) => m.category === "Commitment");
  const ideas = todaysMem.filter((m) => m.category === "Idea");
  const highlights = todaysMem.filter((m) => m.category !== "Commitment" && m.category !== "Idea" && m.category !== "Day Recap");
  const agyDone = (agySessions || []).filter((s) => String(s.updatedAt || "").startsWith(today));

  const lines = [];
  if (commitments.length) {
    lines.push(`Commitments (${commitments.length}):`);
    for (const c of commitments.slice(0, 3)) lines.push(`• ${c.title}`);
  }
  if (highlights.length) {
    lines.push(`Highlights (${highlights.length}):`);
    for (const h of highlights.slice(0, 3)) lines.push(`• ${h.title}`);
  }
  if (ideas.length) {
    lines.push(`Ideas (${ideas.length}):`);
    for (const id of ideas.slice(0, 2)) lines.push(`• ${id.title}`);
  }
  if (agyDone.length) {
    lines.push(`AGY Tasks (${agyDone.length}):`);
    for (const a of agyDone.slice(0, 2)) lines.push(`• ${a.title || a.id}`);
  }
  if (!lines.length) {
    lines.push("No highlights captured yet today.", "Enable Scribe or add a Quick Note.");
  }

  return {
    date: today,
    counts: {
      total: todaysMem.length,
      commitments: commitments.length,
      ideas: ideas.length,
      highlights: highlights.length,
      agyTasks: agyDone.length,
    },
    entry: {
      title: `Day Recap ${today}`,
      category: "Day Recap",
      content: lines.join(" | "),
      tags: ["day-recap", today],
      author: "Even G2",
      updated: new Date().toISOString(),
      status: "Active",
      source: "palace:recap",
    },
    scene: {
      type: "card",
      title: `Mental Palace · ${today}`,
      lines,
      footer: "",
      source: "palace:recap",
    },
  };
}

const ALLOWED_CATEGORIES = new Set(["Commitment", "Idea", "Highlight", "Question"]);

/**
 * Distill a transcript locally using fast regex triage followed by optional GPU structured JSON refinement.
 */
async function distillTranscriptWithLocalAi(opts = {}) {
  const base = distillTranscript(opts);
  if (!base.keep || !base.entry || !opts.localAi || typeof opts.localAi.extractJson !== "function") {
    return base;
  }
  const sheetNames = (opts.existingSheets || [])
    .filter((s) => s && s.name && !s.isMentalPalace)
    .slice(0, 12)
    .map((s) => s.name);

  try {
    const res = await opts.localAi.extractJson({
      model: opts.model || "qwen2.5:3b",
      timeoutMs: Number(opts.timeoutMs) || 3500,
      system:
        "Classify a short spoken note into JSON: {\"category\":\"Commitment|Idea|Highlight|Question\",\"title\":\"max 6 words\",\"tags\":[\"lowercase\"],\"summary\":\"concise 1 sentence\"}. Keep tags to 1-5 short terms.",
      prompt: JSON.stringify({
        transcript: base.entry.content,
        roomHint: opts.roomHint || "",
        sheets: sheetNames,
      }),
    });
    if (!res || !res.ok || !res.data) return base;
    const data = res.data;
    const category = ALLOWED_CATEGORIES.has(data.category) ? data.category : base.entry.category;
    const title =
      typeof data.title === "string" && data.title.trim()
        ? data.title.trim().slice(0, 64)
        : base.entry.title;
    const aiTags = Array.isArray(data.tags)
      ? data.tags.map((t) => String(t || "").trim().toLowerCase()).filter(Boolean)
      : [];
    const mergedTags = Array.from(new Set([...(base.entry.tags || []), ...aiTags])).slice(0, 8);
    const summary =
      typeof data.summary === "string" && data.summary.trim() ? data.summary.trim().slice(0, 400) : null;

    return {
      ...base,
      aiRefined: true,
      entry: {
        ...base.entry,
        title,
        category,
        tags: mergedTags,
        status: category === "Commitment" ? "Open" : "Active",
        content: summary && summary.length >= 12 ? summary : base.entry.content,
        rawTranscript: summary ? base.entry.content : undefined,
      },
    };
  } catch {
    return base;
  }
}

module.exports = {
  extractKeywords,
  extractTags,
  distillTranscript,
  distillTranscriptWithLocalAi,
  findContextualRecall,
  buildDayRecap,
};
