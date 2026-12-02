import { createRequire } from "module";

const require = createRequire(import.meta.url);
const pdfParse = require("pdf-parse/lib/pdf-parse.js");

const CHUNK_SIZE = 900; // characters
const CHUNK_OVERLAP = 150;

const MAX_OCR_INLINE_BYTES = 10 * 1024 * 1024; // 10MB safe cap for base64 inlineData

/**
 * Extracts text page-by-page from a PDF buffer and reports OCR metadata/errors.
 * Handles both digital text PDFs and scanned/image PDFs (via Gemini Vision OCR fallback).
 */
export async function extractPagesDetailed(buffer) {
  const pages = [];
  let parseError = null;
  try {
    await pdfParse(new Uint8Array(buffer), {
      pagerender: async (pageData) => {
        const textContent = await pageData.getTextContent({ normalizeWhitespace: true });
        let lastY = null;
        let lastX = null;
        let lastWidth = 0;
        let text = "";

        for (const item of textContent.items) {
          const x = item.transform[4];
          const y = item.transform[5];
          const str = item.str;

          if (lastY === null) {
            text += str;
          } else if (Math.abs(y - lastY) > 4) {
            text += "\n" + str;
          } else {
            const expectedX = lastX + lastWidth;
            const gap = x - expectedX;
            if (gap > 1.5 && !text.endsWith(" ") && !str.startsWith(" ")) {
              text += " " + str;
            } else {
              text += str;
            }
          }
          lastY = y;
          lastX = x;
          lastWidth = item.width || 0;
        }
        pages.push(text.trim());
        return text;
      },
    });
  } catch (err) {
    parseError = err.message || "PDF parser error";
    console.error("[PDF Parse Error]", parseError);
  }

  const totalTextLen = pages.reduce((acc, p) => acc + (p ? p.length : 0), 0);
  console.log(`[Upload Pipeline] Stage 1 (PDF Parse): Extracted ${totalTextLen} characters across ${pages.length} pages.`);

  if (totalTextLen >= 50) {
    return { pages, usedOcr: false, ocrError: null, parseError };
  }

  // Fallback: Scanned or image-based PDF (empty or under 50 chars) -> Use Gemini OCR to transcribe pages
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    return {
      pages,
      usedOcr: false,
      ocrError: "Scanned PDF detected, but GEMINI_API_KEY is not configured for OCR.",
      parseError,
    };
  }

  if (buffer.length > MAX_OCR_INLINE_BYTES) {
    return {
      pages,
      usedOcr: false,
      ocrError: "Scanned PDF exceeds the 10MB OCR inline payload limit. Please compress or split the PDF before uploading.",
      parseError,
    };
  }

  try {
    const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
    console.log(`[Upload Pipeline] Stage 1 (OCR Fallback): Text was under 50 chars (${totalTextLen} chars). Transcribing with Gemini OCR (${model})...`);
    const base64Pdf = buffer.toString("base64");
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                {
                  inlineData: {
                    mimeType: "application/pdf",
                    data: base64Pdf,
                  },
                },
                {
                  text: "Transcribe the text of each page in this document accurately. Delimit each page clearly with header: '--- PAGE X ---' where X is the 1-based page number.",
                },
              ],
            },
          ],
        }),
      }
    );
    if (res.ok) {
      const data = await res.json();
      const fullTranscription = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
      if (fullTranscription.trim()) {
        const pageSections = fullTranscription
          .split(/---\s*PAGE\s*\d+\s*---/i)
          .map((s) => s.trim())
          .filter(Boolean);
        const finalPages = pageSections.length > 0 ? pageSections : [fullTranscription.trim()];
        console.log(`[Upload Pipeline] Stage 1 (OCR Complete): Transcribed ${fullTranscription.length} characters across ${finalPages.length} pages.`);
        return { pages: finalPages, usedOcr: true, ocrError: null, parseError };
      }
      return {
        pages,
        usedOcr: true,
        ocrError: "OCR completed but returned no readable text.",
        parseError,
      };
    }

    const errText = await res.text();
    console.error(`[Upload Pipeline] OCR HTTP ${res.status}: ${errText}`);
    return {
      pages,
      usedOcr: true,
      ocrError: `OCR service returned HTTP ${res.status}.`,
      parseError,
    };
  } catch (ocrErr) {
    console.error("[Upload Pipeline] OCR Fallback Error:", ocrErr.message);
    return {
      pages,
      usedOcr: true,
      ocrError: `OCR request failed (${ocrErr.message}).`,
      parseError,
    };
  }
}

// Extracts text page-by-page from a PDF buffer.
// Handles both digital text PDFs and scanned/image PDFs (via OCR fallback).
// We keep page numbers because "which page is this on" is core to the product's
// trust story (every answer should be able to point at a page).
export async function extractPages(buffer) {
  const { pages } = await extractPagesDetailed(buffer);
  return pages;
}

// Splits one page's text into overlapping chunks so retrieval can be precise
// even when a page contains several unrelated facts.
export function chunkPageText(text) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const chunks = [];
  let start = 0;
  while (start < clean.length) {
    const end = Math.min(start + CHUNK_SIZE, clean.length);
    chunks.push(clean.slice(start, end));
    if (end === clean.length) break;
    start = end - CHUNK_OVERLAP;
  }
  return chunks;
}

const STOPWORDS = new Set([
  "the","is","at","which","on","a","an","and","or","of","to","in","for","with",
  "my","what","when","does","do","did","was","were","are","it","this","that",
  "i","me","how","much","who","where","be","as","by","from","has","have","will",
  "can","could","would","should","about","tell","please","there","their","its",
]);

const SYNONYM_GROUPS = [
  ["car", "vehicle", "automobile", "auto", "bike", "motorcycle"],
  ["expire", "expiry", "expiration", "valid", "validity", "renew", "renewal", "end"],
  ["amount", "total", "cost", "price", "fee", "premium", "charge", "sum", "payment"],
  ["policy", "insurance", "coverage", "plan", "insured"],
  ["rent", "lease", "tenancy", "rental", "landlord", "tenant"],
  ["salary", "compensation", "income", "wage", "ctc", "paycheck"],
  ["registration", "plate", "rc", "chassis", "engine"],
  ["deductible", "copay", "excess"],
  ["doctor", "physician", "hospital", "clinic", "medical", "diagnosis", "prescription"],
  ["address", "residence", "location", "premises"],
];

const SYNONYM_MAP = new Map();
for (const group of SYNONYM_GROUPS) {
  for (const word of group) {
    SYNONYM_MAP.set(
      word,
      group.filter((w) => w !== word)
    );
  }
}

/**
 * Lightweight deterministic suffix stemmer so inflected forms ("expires", "expired",
 * "deductions", "covering") match root terms consistently without external NLP deps.
 */
function stemTerm(term) {
  if (term.length <= 3 || /^[0-9]+$/.test(term)) return term;
  if (term.endsWith("ies") && term.length > 4) return term.slice(0, -3) + "y";
  if (term.endsWith("sses") && term.length > 5) return term.slice(0, -2);
  if (term.endsWith("ing") && term.length > 5) return term.slice(0, -3);
  if (term.endsWith("ied") && term.length > 4) return term.slice(0, -3) + "y";
  if (term.endsWith("ed") && term.length > 4) return term.slice(0, -2);
  if (term.endsWith("es") && term.length > 4) return term.slice(0, -2);
  if (term.endsWith("s") && !term.endsWith("ss") && term.length > 3) return term.slice(0, -1);
  return term;
}

export function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/**
 * Extracts unique search terms and stem roots suitable for SQLite pre-filtering.
 */
export function getQuerySearchRoots(query) {
  const terms = tokenize(query);
  const roots = new Set();
  for (const t of terms) {
    roots.add(t);
    const stemmed = stemTerm(t);
    if (stemmed.length >= 3) roots.add(stemmed);
  }
  for (const t of terms) {
    const stemmed = stemTerm(t);
    const syns = SYNONYM_MAP.get(t) || SYNONYM_MAP.get(stemmed) || [];
    for (const s of syns) roots.add(s);
  }
  return Array.from(roots);
}

// Lightweight lexical + stemmed + synonym-assisted scoring — transparent, fast,
// deterministic, and zero external embedding latency.
function scoreChunk(queryTerms, chunk, rawQuery = "") {
  const chunkText = chunk.text || "";
  const chunkTerms = tokenize(chunkText);
  if (chunkTerms.length === 0) return 0;

  const exactFreq = new Map();
  const stemFreq = new Map();
  for (const t of chunkTerms) {
    exactFreq.set(t, (exactFreq.get(t) || 0) + 1);
    const s = stemTerm(t);
    stemFreq.set(s, (stemFreq.get(s) || 0) + 1);
  }

  let contentScore = 0;
  let matchedTerms = 0;
  const seenQueryStems = new Set();

  for (const term of queryTerms) {
    const stemmed = stemTerm(term);
    if (seenQueryStems.has(stemmed)) continue;
    seenQueryStems.add(stemmed);

    const isIdentifier = /^[0-9]+$/.test(term) || (term.length >= 4 && /[0-9]/.test(term));
    const termWeight = isIdentifier ? 2.5 : 1.0;

    const exactHits = exactFreq.get(term) || 0;
    const stemHits = stemFreq.get(stemmed) || 0;

    if (exactHits > 0) {
      matchedTerms += 1;
      contentScore += termWeight * (1 + Math.log(1 + exactHits));
    } else if (stemHits > 0) {
      matchedTerms += 1;
      contentScore += termWeight * 0.85 * (1 + Math.log(1 + stemHits));
    } else {
      const syns = SYNONYM_MAP.get(term) || SYNONYM_MAP.get(stemmed) || [];
      let bestSynHits = 0;
      for (const syn of syns) {
        const synCount = (exactFreq.get(syn) || 0) + (stemFreq.get(stemTerm(syn)) || 0);
        if (synCount > bestSynHits) bestSynHits = synCount;
      }
      if (bestSynHits > 0) {
        matchedTerms += 0.5;
        contentScore += 0.55 * (1 + Math.log(1 + bestSynHits));
      }
    }
  }

  if (contentScore === 0) return 0;

  // Coverage bonus: chunks matching a higher fraction of query concepts rank higher.
  if (seenQueryStems.size > 1) {
    contentScore *= 1 + 0.25 * (matchedTerms / seenQueryStems.size);
  }

  // Exact phrase boost: if the clean query appears verbatim in the chunk text,
  // award a decisive boost so direct evidence ranks at the top.
  const cleanQ = (rawQuery || "").trim().toLowerCase();
  if (cleanQ.length >= 4 && chunkText.toLowerCase().includes(cleanQ)) {
    contentScore += 4.0;
  }

  // Mild tie-breaker bonus if the document title aligns with query terms (only after content matched).
  if (chunk.documentTitle) {
    const titleTokens = new Set(tokenize(chunk.documentTitle).map(stemTerm));
    let titleMatches = 0;
    for (const s of seenQueryStems) {
      if (titleTokens.has(s)) titleMatches += 1;
    }
    if (titleMatches > 0) {
      contentScore += 0.4 * titleMatches;
    }
  }

  // Mild length normalization so long chunks don't win purely on volume.
  return contentScore / Math.sqrt(chunkText.length / 200 + 1);
}

// THE MOST IMPORTANT FUNCTION IN THE APP:
// retrieval is always scoped to a single userId at the query level.
// Callers must pass in only chunks already filtered `WHERE userId = ?`.
export function retrieveTopChunks(query, chunks, topK = 5) {
  const queryTerms = tokenize(query);
  if (queryTerms.length === 0) return [];
  const scored = chunks
    .map((c) => ({ chunk: c, score: scoreChunk(queryTerms, c, query) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).map((s) => s.chunk);
}
