import { NextResponse } from "next/server";
import jwt from "jsonwebtoken";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rateLimit";
import { sendPasswordResetEmail } from "@/lib/email";
import { getClientIp, isValidEmail, readJsonBody } from "@/lib/validation";

export async function POST(req) {
  const secret = process.env.AUTH_SECRET ? process.env.AUTH_SECRET.trim() : "";
  if (!secret) {
    return NextResponse.json({ error: "Server authentication misconfigured." }, { status: 500 });
  }

  // Rate limit by client IP: 5 attempts per 15 minutes
  const ip = getClientIp(req);
  const { allowed, resetMs } = checkRateLimit("forgot-password", ip, 5, 15 * 60 * 1000);
  if (!allowed) {
    const mins = Math.ceil(resetMs / 60000);
    return NextResponse.json(
      { error: `Too many password reset requests. Please try again in ${mins} minute${mins === 1 ? "" : "s"}.` },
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

  const { email } = parsed.data;
  if (!isValidEmail(email)) {
    return NextResponse.json({ error: "A valid email address is required." }, { status: 400 });
  }

  const cleanEmail = email.trim().toLowerCase();
  const user = await prisma.user.findUnique({
    where: { email: cleanEmail },
    select: { id: true, name: true, email: true, passwordHash: true },
  });

  // Uniform response message to prevent email enumeration attacks
  const standardMessage =
    "If an account with that email exists, password reset instructions have been sent to your email.";

  const isDev = process.env.NODE_ENV !== "production";

  if (!user) {
    return NextResponse.json({ ok: true, message: standardMessage });
  }

  // Generate a cryptographically signed, expiring (1 hour), single-use token.
  // Including the last 10 characters of the current passwordHash ensures that
  // once the password is reset, the token is permanently invalidated against replay.
  const token = jwt.sign(
    {
      sub: user.id,
      email: user.email,
      type: "password_reset",
      pwhash: user.passwordHash.slice(-10),
    },
    secret,
    { expiresIn: "1h" }
  );

  const origin = process.env.APP_URL?.trim() || req.nextUrl?.origin || "http://localhost:3000";
  const relativeResetPath = `/reset-password?token=${token}`;
  const fullResetUrl = `${origin.replace(/\/$/, "")}${relativeResetPath}`;

  const emailResult = await sendPasswordResetEmail({
    to: user.email,
    name: user.name,
    resetUrl: fullResetUrl,
  });

  if (emailResult.sent) {
    return NextResponse.json({
      ok: true,
      emailSent: true,
      message: standardMessage,
    });
  }

  if (!emailResult.configured) {
    if (isDev) {
      return NextResponse.json({
        ok: true,
        emailSent: false,
        message:
          "Development mode: no email provider is configured, so no email was delivered. Use the testing link below.",
        devResetUrl: relativeResetPath,
      });
    }
    console.error("[Forgot Password] Email provider is not configured in production.");
    return NextResponse.json(
      {
        error:
          "Password reset email delivery is not configured on this server. Please contact the administrator.",
      },
      { status: 503 }
    );
  }

  console.error(`[Forgot Password] Delivery failed (${emailResult.provider}): ${emailResult.error}`);
  return NextResponse.json(
    { error: "Unable to send password reset email right now. Please try again later." },
    { status: 502 }
  );
}
