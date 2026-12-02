import { CATEGORIES } from "./categories.js";

export const MAX_PDF_SIZE = 15 * 1024 * 1024; // 15MB
export const MAX_TITLE_LENGTH = 150;
export const MAX_NAME_LENGTH = 80;
export const MAX_CUSTOM_CATEGORY_LENGTH = 80;
export const MAX_CHAT_MESSAGE_LENGTH = 2000;

/**
 * Extracts the client IP address from request headers with safe localhost fallback.
 */
export function getClientIp(req) {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    req.ip ||
    "127.0.0.1"
  );
}

/**
 * Safely parses a JSON request body and guarantees a non-null plain object.
 */
export async function readJsonBody(req) {
  try {
    const data = await req.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: false, error: "Invalid JSON payload." };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: "Invalid JSON payload." };
  }
}

/**
 * Validates standard email format after trimming.
 */
export function isValidEmail(email) {
  if (typeof email !== "string") return false;
  const clean = email.trim();
  return clean.length > 3 && clean.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean);
}

/**
 * Normalizes and bounds a document title, falling back when empty.
 */
export function sanitizeTitle(raw, fallback = "Untitled document") {
  if (typeof raw !== "string") return fallback.slice(0, MAX_TITLE_LENGTH);
  const cleaned = raw.replace(/[\r\n]+/g, " ").trim();
  if (!cleaned) return fallback.slice(0, MAX_TITLE_LENGTH);
  return cleaned.slice(0, MAX_TITLE_LENGTH);
}

/**
 * Checks whether a category key belongs to the master taxonomy.
 */
export function isValidCategoryKey(key) {
  return typeof key === "string" && CATEGORIES.some((c) => c.key === key);
}

/**
 * Parses an optional expiry date string into a Date or null.
 * Rejects malformed date strings instead of returning an Invalid Date.
 */
export function parseOptionalExpiryDate(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, date: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "Invalid expiry date format." };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, date: null };
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return { ok: false, error: "Invalid expiry date format." };
  }
  return { ok: true, date: parsed };
}

/**
 * Verifies PDF magic bytes (`%PDF-`) within the first 1024 bytes of a buffer.
 */
export function isPdfBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 5) return false;
  const header = buffer.subarray(0, 1024).toString("latin1").replace(/^\uFEFF/, "").trimStart();
  return header.startsWith("%PDF-");
}
