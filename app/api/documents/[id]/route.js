import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { removeStoredPdf } from "@/lib/ingestion";
import {
  isValidCategoryKey,
  MAX_CUSTOM_CATEGORY_LENGTH,
  MAX_TITLE_LENGTH,
  parseOptionalExpiryDate,
  readJsonBody,
} from "@/lib/validation";

// Fetches a document and returns null unless it belongs to `userId`.
// Every handler below calls this first — ownership is never assumed from the URL.
async function getOwnedDocument(id, userId) {
  const doc = await prisma.document.findUnique({
    where: { id },
    include: { versions: { orderBy: { versionNumber: "desc" } } },
  });
  if (!doc || doc.userId !== userId) return null;
  return doc;
}

export async function GET(req, { params }) {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const doc = await getOwnedDocument(params.id, user.id);
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ document: doc });
}

export async function PATCH(req, { params }) {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const doc = await getOwnedDocument(params.id, user.id);
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const body = parsed.data;

  const data = {};
  if (body.title !== undefined) {
    if (typeof body.title !== "string" || !body.title.trim()) {
      return NextResponse.json({ error: "Document title cannot be empty." }, { status: 400 });
    }
    data.title = body.title.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_TITLE_LENGTH);
  }
  if (body.pinned !== undefined) {
    if (typeof body.pinned !== "boolean") {
      return NextResponse.json({ error: "Invalid pinned flag." }, { status: 400 });
    }
    data.pinned = body.pinned;
  }
  if (body.category !== undefined) {
    if (!isValidCategoryKey(body.category)) {
      return NextResponse.json({ error: "Invalid category key." }, { status: 400 });
    }
    data.category = body.category;
  }
  if (body.subcategory !== undefined) {
    if (body.subcategory !== null && typeof body.subcategory !== "string") {
      return NextResponse.json({ error: "Invalid subcategory." }, { status: 400 });
    }
    data.subcategory = body.subcategory?.trim()
      ? body.subcategory.trim().slice(0, MAX_CUSTOM_CATEGORY_LENGTH)
      : null;
  }
  if (body.customCategory !== undefined) {
    if (body.customCategory !== null && typeof body.customCategory !== "string") {
      return NextResponse.json({ error: "Invalid custom category." }, { status: 400 });
    }
    data.customCategory = body.customCategory?.trim()
      ? body.customCategory.trim().slice(0, MAX_CUSTOM_CATEGORY_LENGTH)
      : null;
  }
  if (body.expiryDate !== undefined) {
    const expiryCheck = parseOptionalExpiryDate(body.expiryDate);
    if (!expiryCheck.ok) {
      return NextResponse.json({ error: expiryCheck.error }, { status: 400 });
    }
    data.expiryDate = expiryCheck.date;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "No valid fields provided for update." }, { status: 400 });
  }

  const updated = await prisma.document.update({ where: { id: doc.id }, data });
  return NextResponse.json({ document: updated });
}

export async function DELETE(req, { params }) {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const doc = await getOwnedDocument(params.id, user.id);
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });

  await prisma.$transaction([
    prisma.chunk.deleteMany({ where: { documentId: doc.id } }),
    prisma.documentVersion.deleteMany({ where: { documentId: doc.id } }),
    prisma.document.delete({ where: { id: doc.id } }),
  ]);

  for (const v of doc.versions) {
    await removeStoredPdf(v.filePath);
  }

  return NextResponse.json({ ok: true });
}
