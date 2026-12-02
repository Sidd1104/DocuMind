import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashPassword, issueSessionCookie } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rateLimit";
import { getClientIp, isValidEmail, MAX_NAME_LENGTH, readJsonBody } from "@/lib/validation";

export async function POST(req) {
  const ip = getClientIp(req);
  const { allowed, resetMs } = checkRateLimit("signup", ip, 5, 10 * 60 * 1000);
  if (!allowed) {
    const waitMins = Math.ceil(resetMs / 60000);
    return NextResponse.json(
      { error: `Too many registration attempts. Please try again in ${waitMins} minute${waitMins === 1 ? "" : "s"}.` },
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

  const { name, email, password } = parsed.data;

  if (typeof name !== "string" || !name.trim()) {
    return NextResponse.json({ error: "Name, email, and password are required." }, { status: 400 });
  }
  const cleanName = name.trim();
  if (cleanName.length > MAX_NAME_LENGTH) {
    return NextResponse.json({ error: `Name must be ${MAX_NAME_LENGTH} characters or fewer.` }, { status: 400 });
  }

  if (!isValidEmail(email)) {
    return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
  }
  const cleanEmail = email.trim().toLowerCase();

  if (typeof password !== "string" || password.length < 8) {
    return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 });
  }
  if (password.length > 128) {
    return NextResponse.json({ error: "Password must be 128 characters or fewer." }, { status: 400 });
  }

  const existing = await prisma.user.findUnique({ where: { email: cleanEmail }, select: { id: true } });
  if (existing) {
    return NextResponse.json({ error: "An account with this email already exists." }, { status: 409 });
  }

  const passwordHash = await hashPassword(password);
  try {
    const user = await prisma.user.create({
      data: { name: cleanName, email: cleanEmail, passwordHash },
      select: { id: true, name: true, email: true },
    });

    issueSessionCookie(user.id);
    return NextResponse.json({ ok: true, user });
  } catch (err) {
    if (err?.code === "P2002") {
      return NextResponse.json({ error: "An account with this email already exists." }, { status: 409 });
    }
    console.error("[Signup Error]", err.message);
    return NextResponse.json({ error: "Failed to create account." }, { status: 500 });
  }
}
