import path from "path";
import fs from "fs/promises";
import { v4 as uuid } from "uuid";
import { extractPagesDetailed, chunkPageText } from "./rag.js";
import { isPdfBuffer, MAX_PDF_SIZE } from "./validation.js";

export const UPLOAD_DIR = path.join(process.cwd(), "uploads");

/**
 * Validates an uploaded FormData File object and reads/verifies its PDF buffer.
 */
export async function validateAndReadPdfUpload(file) {
  if (!file || typeof file === "string") {
    return { ok: false, status: 400, error: "A PDF file is required." };
  }
  if (file.type && file.type !== "application/pdf") {
    return { ok: false, status: 400, error: "Only PDF files are supported." };
  }
  if (typeof file.size !== "number" || file.size <= 0) {
    return { ok: false, status: 400, error: "Uploaded PDF file is empty." };
  }
  if (file.size > MAX_PDF_SIZE) {
    return { ok: false, status: 400, error: "File is too large (max 15MB)." };
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  if (!isPdfBuffer(buffer)) {
    return {
      ok: false,
      status: 400,
      error: "Invalid file signature. Please upload a genuine PDF document.",
    };
  }

  return { ok: true, buffer };
}

/**
 * Writes a validated PDF buffer to disk inside UPLOAD_DIR using a UUID filename.
 */
export async function savePdfBuffer(buffer) {
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  const storedName = `${uuid()}.pdf`;
  const safeUploadDir = path.resolve(UPLOAD_DIR);
  const filePath = path.resolve(path.join(safeUploadDir, storedName));
  if (!filePath.startsWith(safeUploadDir)) {
    throw new Error("Invalid upload path");
  }
  await fs.writeFile(filePath, buffer);
  return { storedName, filePath };
}

/**
 * Safely deletes a stored PDF from UPLOAD_DIR without throwing if already missing.
 */
export async function removeStoredPdf(storedName) {
  if (!storedName) return;
  const safeUploadDir = path.resolve(UPLOAD_DIR);
  const filePath = path.resolve(path.join(safeUploadDir, storedName));
  if (!filePath.startsWith(safeUploadDir)) return;
  await fs.unlink(filePath).catch(() => {});
}

/**
 * Runs stage-1 text extraction (with OCR fallback) and stage-2 page-aware chunking.
 */
export async function extractAndChunkPdf(buffer, { userId, documentId = null, documentVersionId = null, pipelineLabel = "Upload Pipeline" }) {
  const { pages, usedOcr, ocrError } = await extractPagesDetailed(buffer);
  const totalChars = pages.reduce((acc, p) => acc + (p?.length || 0), 0);
  console.log(
    `[${pipelineLabel}] Stage 1 (Text Extraction${usedOcr ? " + OCR" : ""}): Extracted ${totalChars} characters across ${pages.length} pages.`
  );

  const chunkRows = [];
  pages.forEach((pageText, pageIdx) => {
    const chunks = chunkPageText(pageText);
    chunks.forEach((text, chunkIdx) => {
      chunkRows.push({
        userId,
        documentId,
        documentVersionId,
        pageNumber: pageIdx + 1,
        chunkIndex: chunkIdx,
        text,
      });
    });
  });

  console.log(`[${pipelineLabel}] Stage 2 (Chunking): Generated ${chunkRows.length} chunks.`);
  return { pages, chunkRows, usedOcr, ocrError };
}
