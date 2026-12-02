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

export async function POST(req, { params }) {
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

  const doc = await prisma.document.findUnique({
    where: { id: params.id },
    include: { versions: true },
  });
  if (!doc || doc.userId !== user.id) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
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

  let pages = [];
  let chunkRows = [];
  let ocrError = null;
  try {
    const extracted = await extractAndChunkPdf(fileCheck.buffer, {
      userId: user.id,
      documentId: doc.id,
      pipelineLabel: "Version Pipeline",
    });
    pages = extracted.pages;
    chunkRows = extracted.chunkRows;
    ocrError = extracted.ocrError;
  } catch (err) {
    console.error("[Version Pipeline] Extraction Error:", err.message);
    return NextResponse.json({ error: "Failed to read or index the PDF version." }, { status: 422 });
  }

  if (chunkRows.length === 0) {
    console.error("[Version Pipeline] Ingestion failed for version: 0 passages extracted.");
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

    const nextVersionNumber = Math.max(...doc.versions.map((v) => v.versionNumber), 0) + 1;

    await prisma.$transaction(async (tx) => {
      const version = await tx.documentVersion.create({
        data: {
          documentId: doc.id,
          versionNumber: nextVersionNumber,
          filePath: storedName,
          originalName: file.name || "document.pdf",
          fileSize: file.size,
          pageCount: pages.length,
        },
      });

      await tx.document.update({
        where: { id: doc.id },
        data: { currentVersionId: version.id, updatedAt: new Date() },
      });

      const rowsToInsert = chunkRows.map((row) => ({
        ...row,
        documentVersionId: version.id,
      }));

      await tx.chunk.createMany({ data: rowsToInsert });
    });

    console.log(
      `[Version Pipeline] Stage 3 (Indexing Success): Persisted ${chunkRows.length} passages for version ${nextVersionNumber}.`
    );

    const pageLabel = `${pages.length} page${pages.length === 1 ? "" : "s"}`;
    const passageLabel = `${chunkRows.length} passage${chunkRows.length === 1 ? "" : "s"}`;

    return NextResponse.json({
      ok: true,
      versionNumber: nextVersionNumber,
      pageCount: pages.length,
      chunksIndexed: chunkRows.length,
      message: `Version ${nextVersionNumber}: ${pageLabel}, ${passageLabel} indexed`,
    });
  } catch (dbErr) {
    console.error("[Version Ingestion Error]", dbErr.message);
    await removeStoredPdf(storedName);
    return NextResponse.json({ error: "Failed to persist updated version." }, { status: 500 });
  }
}
