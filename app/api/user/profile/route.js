import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { MAX_NAME_LENGTH, readJsonBody } from "@/lib/validation";

export async function GET() {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const [documentCount, versions, chunkCount] = await Promise.all([
    prisma.document.count({ where: { userId: user.id } }),
    prisma.documentVersion.findMany({
      where: { document: { userId: user.id } },
      select: { fileSize: true },
    }),
    prisma.chunk.count({ where: { userId: user.id } }),
  ]);

  const versionCount = versions.length;
  const totalSizeBytes = versions.reduce((sum, v) => sum + (v.fileSize || 0), 0);

  return NextResponse.json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      createdAt: user.createdAt,
    },
    stats: {
      documentCount,
      versionCount,
      chunkCount,
      totalSizeBytes,
    },
  });
}

export async function PATCH(req) {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const { name } = parsed.data;
  if (!name || typeof name !== "string" || name.trim().length === 0) {
    return NextResponse.json({ error: "Name is required." }, { status: 400 });
  }
  if (name.trim().length > MAX_NAME_LENGTH) {
    return NextResponse.json({ error: `Name must be ${MAX_NAME_LENGTH} characters or fewer.` }, { status: 400 });
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { name: name.trim() },
    select: { id: true, name: true, email: true, createdAt: true },
  });

  return NextResponse.json({ ok: true, user: updated });
}
