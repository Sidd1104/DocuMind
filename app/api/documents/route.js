import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rateLimit";
import {
  extractAndChunkPdf,
  removeStoredPdf,
  savePdfBuffer,
  validateAndReadPdfUpload,
} from "@/lib/ingestion";
import {
  isValidCategoryKey,
  MAX_CUSTOM_CATEGORY_LENGTH,
  parseOptionalExpiryDate,
  sanitizeTitle,
} from "@/lib/validation";

export async function GET() {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  // Every query is scoped to this user's id — never a global document table scan.
  const documents = await prisma.document.findMany({
    where: { userId: user.id },
    orderBy: { updatedAt: "desc" },
    include: { versions: { orderBy: { versionNumber: "desc" }, take: 1 } },
  });

  return NextResponse.json({ documents });
}

export async function POST(req) {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const { allowed, resetMs } = checkRateLimit("upload", user.id, 20, 10 * 60 * 1000);
  if (!allowed) {
    const waitMins = Math.ceil(resetMs / 60000);
    return NextResponse.json(
      { error: `Upload rate limit reached. Please wait ${waitMins} minute${waitMins === 1 ? "" : "s"}.` },
      { status: 429, headers: { "Retry-After": Math.ceil(resetMs / 1000).toString() } }
    );
  }

  let form;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid multipart form data." }, { status: 400 });
  }

  const file = form.get("file");
  const fileCheck = await validateAndReadPdfUpload(file);
  if (!fileCheck.ok) {
    return NextResponse.json({ error: fileCheck.error }, { status: fileCheck.status });
  }

  const category = form.get("category");
  if (!isValidCategoryKey(category)) {
    return NextResponse.json({ error: "Please select a valid category." }, { status: 400 });
  }

  const rawTitle = form.get("title");
  const fallbackName = file.name ? file.name.replace(/\.[^/.]+$/, "") : "Untitled document";
  const title = sanitizeTitle(typeof rawTitle === "string" ? rawTitle : "", fallbackName);

  const subRaw = form.get("subcategory");
  const subcategory = typeof subRaw === "string" && subRaw.trim() ? subRaw.trim().slice(0, MAX_CUSTOM_CATEGORY_LENGTH) : null;

  const customRaw = form.get("customCategory");
  const customCategory =
    typeof customRaw === "string" && customRaw.trim()
      ? customRaw.trim().slice(0, MAX_CUSTOM_CATEGORY_LENGTH)
      : null;

  const expiryCheck = parseOptionalExpiryDate(form.get("expiryDate"));
  if (!expiryCheck.ok) {
    return NextResponse.json({ error: expiryCheck.error }, { status: 400 });
  }

  let pages = [];
  let chunkRows = [];
  let ocrError = null;
  try {
    const extracted = await extractAndChunkPdf(fileCheck.buffer, {
      userId: user.id,
      pipelineLabel: "Upload Pipeline",
    });
    pages = extracted.pages;
    chunkRows = extracted.chunkRows;
    ocrError = extracted.ocrError;
  } catch (err) {
    console.error("[Upload Pipeline] Extraction Error:", err.message);
    return NextResponse.json(
      { error: "Failed to read or index the PDF file." },
      { status: 422 }
    );
  }

  // Guardrail: Never report success with 0 passages.
  if (chunkRows.length === 0) {
    console.error(`[Upload Pipeline] Ingestion failed for "${title}": 0 passages extracted.`);
    return NextResponse.json(
      {
        error:
          ocrError ||
          "No readable passages could be extracted from this PDF (0 passages indexed). Please verify the document is not password-protected, blank, or unscannable.",
        chunksIndexed: 0,
        pageCount: pages.length,
      },
      { status: 422 }
    );
  }

  let storedName = null;
  try {
    const saved = await savePdfBuffer(fileCheck.buffer);
    storedName = saved.storedName;

    const result = await prisma.$transaction(async (tx) => {
      const document = await tx.document.create({
        data: {
          userId: user.id,
          title,
          category,
          subcategory,
          customCategory,
          expiryDate: expiryCheck.date,
        },
      });

      const version = await tx.documentVersion.create({
        data: {
          documentId: document.id,
          versionNumber: 1,
          filePath: storedName,
          originalName: file.name || "document.pdf",
          fileSize: file.size,
          pageCount: pages.length,
        },
      });

      await tx.document.update({
        where: { id: document.id },
        data: { currentVersionId: version.id },
      });

      const rowsToInsert = chunkRows.map((row) => ({
        ...row,
        documentId: document.id,
        documentVersionId: version.id,
      }));

      await tx.chunk.createMany({ data: rowsToInsert });

      return { document, version };
    });

    console.log(
      `[Upload Pipeline] Stage 3 (Indexing Success): Persisted ${chunkRows.length} passages scoped to userId ${user.id}.`
    );

    const pageLabel = `${pages.length} page${pages.length === 1 ? "" : "s"}`;
    const passageLabel = `${chunkRows.length} passage${chunkRows.length === 1 ? "" : "s"}`;

    return NextResponse.json({
      ok: true,
      documentId: result.document.id,
      pageCount: pages.length,
      chunksIndexed: chunkRows.length,
      message: `${pageLabel}, ${passageLabel} indexed`,
    });
  } catch (dbErr) {
    console.error("[Upload Pipeline] Persistence Error:", dbErr.message);
    await removeStoredPdf(storedName);
    return NextResponse.json({ error: "Failed to persist document and passages." }, { status: 500 });
  }
}
