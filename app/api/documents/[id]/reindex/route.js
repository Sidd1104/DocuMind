import { NextResponse } from "next/server";
import path from "path";
import fs from "fs/promises";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rateLimit";
import { extractAndChunkPdf, UPLOAD_DIR } from "@/lib/ingestion";

export async function POST(req, { params }) {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const { allowed, resetMs } = checkRateLimit("reindex", user.id, 15, 10 * 60 * 1000);
  if (!allowed) {
    const waitMins = Math.ceil(resetMs / 60000);
    return NextResponse.json(
      { error: `Re-index rate limit reached. Please wait ${waitMins} minute${waitMins === 1 ? "" : "s"}.` },
      { status: 429, headers: { "Retry-After": Math.ceil(resetMs / 1000).toString() } }
    );
  }

  const doc = await prisma.document.findUnique({
    where: { id: params.id },
    include: { versions: { orderBy: { versionNumber: "desc" } } },
  });
  if (!doc || doc.userId !== user.id) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  const currentVersion = doc.versions.find((v) => v.id === doc.currentVersionId) || doc.versions[0];
  if (!currentVersion) {
    return NextResponse.json({ error: "No document versions available to re-index." }, { status: 404 });
  }

  const safeUploadDir = path.resolve(UPLOAD_DIR);
  const filePath = path.resolve(path.join(safeUploadDir, currentVersion.filePath));
  if (!filePath.startsWith(safeUploadDir)) {
    return NextResponse.json({ error: "Access denied." }, { status: 403 });
  }

  let buffer;
  try {
    buffer = await fs.readFile(filePath);
  } catch {
    return NextResponse.json({ error: "Document file missing on disk." }, { status: 404 });
  }

  console.log(
    `[Re-index Pipeline] Initiating re-index for "${doc.title}" (version ${currentVersion.versionNumber})...`
  );

  let pages = [];
  let chunkRows = [];
  let ocrError = null;
  try {
    const extracted = await extractAndChunkPdf(buffer, {
      userId: user.id,
      documentId: doc.id,
      documentVersionId: currentVersion.id,
      pipelineLabel: "Re-index Pipeline",
    });
    pages = extracted.pages;
    chunkRows = extracted.chunkRows;
    ocrError = extracted.ocrError;
  } catch (err) {
    console.error("[Re-index Pipeline] Extraction error:", err.message);
    return NextResponse.json({ error: "Failed to re-extract text from document." }, { status: 422 });
  }

  if (chunkRows.length === 0) {
    console.error(`[Re-index Pipeline] Re-indexing failed for "${doc.title}": 0 passages generated.`);
    return NextResponse.json(
      {
        error:
          ocrError ||
          "Re-indexing produced 0 passages. The document may be empty, unscannable, or password-protected.",
        chunksIndexed: 0,
        pageCount: pages.length,
      },
      { status: 422 }
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.chunk.deleteMany({
      where: { documentId: doc.id, documentVersionId: currentVersion.id },
    });
    await tx.chunk.createMany({ data: chunkRows });
    await tx.documentVersion.update({
      where: { id: currentVersion.id },
      data: { pageCount: pages.length },
    });
    await tx.document.update({
      where: { id: doc.id },
      data: { updatedAt: new Date() },
    });
  });

  console.log(
    `[Re-index Pipeline] Stage 3 (Indexing Success): Persisted ${chunkRows.length} passages scoped to userId ${user.id}.`
  );

  const pageLabel = `${pages.length} page${pages.length === 1 ? "" : "s"}`;
  const passageLabel = `${chunkRows.length} passage${chunkRows.length === 1 ? "" : "s"}`;

  return NextResponse.json({
    ok: true,
    pageCount: pages.length,
    chunksIndexed: chunkRows.length,
    message: `Re-indexed: ${pageLabel}, ${passageLabel} indexed`,
  });
}
