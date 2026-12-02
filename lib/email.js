/**
 * Transactional email delivery utility for DocuMind.
 *
 * Supported providers (checked in order):
 * 1. Resend REST API (`RESEND_API_KEY` + `EMAIL_FROM`) — zero external dependencies via `fetch`.
 * 2. SMTP via Nodemailer (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`)
 *    if `nodemailer` is installed in node_modules.
 *
 * Never fabricates delivery: returns `{ sent: false, configured: false }` when no provider
 * is configured, or `{ sent: false, configured: true, error }` if delivery fails.
 */

function buildResetHtml({ name, resetUrl }) {
  const safeName = name ? name.replace(/[<>&"]/g, "") : "there";
  return `
    <div style="font-family: system-ui, -apple-system, sans-serif; max-width: 520px; margin: 0 auto; color: #0B1220;">
      <h2 style="color: #071A3D;">Reset your DocuMind password</h2>
      <p>Hi ${safeName},</p>
      <p>We received a request to reset the password for your DocuMind vault. Click the button below to choose a new password. This link expires in <strong>1 hour</strong> and can only be used once.</p>
      <p style="margin: 24px 0;">
        <a href="${resetUrl}" style="background-color: #071A3D; color: #FFFFFF; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: 600;">
          Reset Password
        </a>
      </p>
      <p style="font-size: 13px; color: #475569;">If you did not request this change, you can safely ignore this email.</p>
    </div>
  `.trim();
}

export async function sendPasswordResetEmail({ to, name, resetUrl }) {
  const from = process.env.EMAIL_FROM || "DocuMind <onboarding@resend.dev>";
  const resendKey = process.env.RESEND_API_KEY?.trim();

  if (resendKey) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${resendKey}`,
          "content-type": "application/json",
        },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          from,
          to: [to],
          subject: "Reset your DocuMind password",
          html: buildResetHtml({ name, resetUrl }),
          text: `Reset your DocuMind password using this single-use link (expires in 1 hour): ${resetUrl}`,
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        console.error(`[Email/Resend Error] HTTP ${res.status}: ${errText}`);
        return { sent: false, configured: true, provider: "resend", error: `HTTP ${res.status}` };
      }

      return { sent: true, configured: true, provider: "resend" };
    } catch (err) {
      console.error("[Email/Resend Error]", err.message);
      return { sent: false, configured: true, provider: "resend", error: err.message };
    }
  }

  const smtpHost = process.env.SMTP_HOST?.trim();
  if (smtpHost) {
    try {
      const smtpModule = "nodemailer";
      const nodemailer = await import(/* webpackIgnore: true */ smtpModule).catch(() => null);
      if (!nodemailer?.default && !nodemailer?.createTransport) {
        return {
          sent: false,
          configured: true,
          provider: "smtp",
          error: "SMTP_HOST is set, but the 'nodemailer' package is not installed.",
        };
      }
      const createTransport = nodemailer.createTransport || nodemailer.default.createTransport;
      const port = Number(process.env.SMTP_PORT || 587);
      const transporter = createTransport({
        host: smtpHost,
        port,
        secure: port === 465,
        auth: process.env.SMTP_USER
          ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || "" }
          : undefined,
      });

      await transporter.sendMail({
        from,
        to,
        subject: "Reset your DocuMind password",
        text: `Reset your DocuMind password using this single-use link (expires in 1 hour): ${resetUrl}`,
        html: buildResetHtml({ name, resetUrl }),
      });

      return { sent: true, configured: true, provider: "smtp" };
    } catch (err) {
      console.error("[Email/SMTP Error]", err.message);
      return { sent: false, configured: true, provider: "smtp", error: err.message };
    }
  }

  return {
    sent: false,
    configured: false,
    provider: "none",
    error: "No email provider configured (set RESEND_API_KEY or SMTP_HOST).",
  };
}
