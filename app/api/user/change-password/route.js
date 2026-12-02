import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, verifyPassword, hashPassword } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rateLimit";
import { readJsonBody } from "@/lib/validation";

export async function POST(req) {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  // Rate limit password change attempts: 5 attempts per 15 minutes per user
  const { allowed, resetMs } = checkRateLimit("change-password", user.id, 5, 15 * 60 * 1000);
  if (!allowed) {
    const mins = Math.ceil(resetMs / 60000);
    return NextResponse.json(
      { error: `Too many password change attempts. Please wait ${mins} minute${mins === 1 ? "" : "s"}.` },
      {
        status: 429,
        headers: { "Retry-After": Math.ceil(resetMs / 1000).toString() },
      }
    );
  }

  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const { currentPassword, newPassword } = parsed.data;
  if (!currentPassword || typeof currentPassword !== "string") {
    return NextResponse.json({ error: "Current password is required." }, { status: 400 });
  }
  if (!newPassword || typeof newPassword !== "string" || newPassword.length < 8) {
    return NextResponse.json({ error: "New password must be at least 8 characters long." }, { status: 400 });
  }
  if (newPassword.length > 128) {
    return NextResponse.json({ error: "New password must be 128 characters or fewer." }, { status: 400 });
  }

  const userAuth = await prisma.user.findUnique({
    where: { id: user.id },
    select: { passwordHash: true },
  });
  if (!userAuth) {
    return NextResponse.json({ error: "User not found." }, { status: 404 });
  }

  const isValidCurrent = await verifyPassword(currentPassword, userAuth.passwordHash);
  if (!isValidCurrent) {
    return NextResponse.json({ error: "Incorrect current password." }, { status: 400 });
  }

  const newHash = await hashPassword(newPassword);
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: newHash },
  });

  return NextResponse.json({ ok: true, message: "Password updated successfully." });
}
