import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { extractPagesDetailed, getQuerySearchRoots, retrieveTopChunks } from "../lib/rag.js";
import { generateGroundedAnswer } from "../lib/llm.js";
import { sendPasswordResetEmail } from "../lib/email.js";
import {
  isPdfBuffer,
  isValidCategoryKey,
  isValidEmail,
  parseOptionalExpiryDate,
  sanitizeTitle,
} from "../lib/validation.js";

/**
 * Generates a valid multi-page PDF 1.4 buffer with selectable text for deterministic testing.
 */
function createTestPdfBuffer(pagesText) {
  const objects = [];
  const pageObjIds = [];
  let nextId = 3;

  const fontId = nextId++;
  for (const text of pagesText) {
    const contentId = nextId++;
    const pageId = nextId++;
    pageObjIds.push(pageId);
    const escaped = String(text).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const stream = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET`;
    objects.push({
      id: contentId,
      body: `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
    });
    objects.push({
      id: pageId,
      body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    });
  }

  objects.push({
    id: fontId,
    body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  });
  objects.push({
    id: 1,
    body: "<< /Type /Catalog /Pages 2 0 R >>",
  });
  objects.push({
    id: 2,
    body: `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjIds.length} >>`,
  });

  objects.sort((a, b) => a.id - b.id);

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets[obj.id] = Buffer.byteLength(pdf, "latin1");
    pdf += `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f\r\n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n\r\n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

describe("Enhanced Validation, RAG, OCR & Email Utilities", () => {
  test("isPdfBuffer validates %PDF- magic bytes and rejects spoofed files", () => {
    const validPdf = createTestPdfBuffer(["Hello DocuMind vault page 1."]);
    assert.equal(isPdfBuffer(validPdf), true);

    const fakePdf = Buffer.from("MZ fake executable pretending to be PDF", "utf8");
    assert.equal(isPdfBuffer(fakePdf), false);
    assert.equal(isPdfBuffer(Buffer.alloc(0)), false);
  });

  test("validation helpers enforce email, title, category, and expiryDate integrity", () => {
    assert.equal(isValidEmail("user@example.com"), true);
    assert.equal(isValidEmail("bad-email"), false);
    assert.equal(isValidCategoryKey("insurance"), true);
    assert.equal(isValidCategoryKey("nonexistent_cat"), false);

    assert.equal(sanitizeTitle("  My\nTitle  "), "My Title");
    assert.equal(sanitizeTitle("   ", "Fallback"), "Fallback");

    const goodDate = parseOptionalExpiryDate("2028-05-15");
    assert.equal(goodDate.ok, true);
    assert.ok(goodDate.date instanceof Date);

    const badDate = parseOptionalExpiryDate("not-a-date");
    assert.equal(badDate.ok, false);
  });

  test("extractPagesDetailed extracts multi-page text PDFs with preserved page numbers", async () => {
    const pdfBuf = createTestPdfBuffer([
      "Page one contains Health Insurance Policy ID HLT-998811 with annual deductible 500.",
      "Page two specifies policy expiry date 2029-12-31 and emergency hotline.",
    ]);
    const result = await extractPagesDetailed(pdfBuf);
    assert.equal(result.usedOcr, false);
    assert.equal(result.pages.length, 2);
    assert.ok(result.pages[0].includes("HLT-998811"));
    assert.ok(result.pages[1].includes("2029-12-31"));
  });

  test("extractPagesDetailed invokes Gemini OCR fallback for scanned PDFs (<50 chars)", async () => {
    const emptyTextPdf = createTestPdfBuffer([""]);
    const origFetch = global.fetch;
    const origKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-gemini-key";

    global.fetch = async (url) => {
      assert.ok(String(url).includes("generateContent"));
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: "--- PAGE 1 ---\nVehicle Registration Number MH12AB1234\n--- PAGE 2 ---\nValid until 15-08-2030",
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    try {
      const result = await extractPagesDetailed(emptyTextPdf);
      assert.equal(result.usedOcr, true);
      assert.equal(result.ocrError, null);
      assert.equal(result.pages.length, 2);
      assert.ok(result.pages[0].includes("MH12AB1234"));
      assert.ok(result.pages[1].includes("15-08-2030"));
    } finally {
      global.fetch = origFetch;
      if (origKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = origKey;
    }
  });

  test("retrieveTopChunks handles stemmed inflections and domain synonyms", () => {
    const chunks = [
      {
        id: "c1",
        documentTitle: "Vehicle Registration",
        pageNumber: 1,
        text: "Automobile registration plate KA01XY9999 remains valid until November 2028.",
      },
      {
        id: "c2",
        documentTitle: "Utility Bill",
        pageNumber: 1,
        text: "Monthly electricity consumption charge for April.",
      },
    ];

    const roots = getQuerySearchRoots("When does my car expire?");
    assert.ok(roots.includes("car"));
    assert.ok(roots.includes("vehicle"));

    const results = retrieveTopChunks("When does my car expire?", chunks, 5);
    assert.equal(results.length, 1);
    assert.equal(results[0].id, "c1");
  });

  test("generateGroundedAnswer supports multi-turn history and Claude->Gemini failover", async () => {
    const origFetch = global.fetch;
    const origClaude = process.env.ANTHROPIC_API_KEY;
    const origGemini = process.env.GEMINI_API_KEY;
    process.env.ANTHROPIC_API_KEY = "test-claude-key";
    process.env.GEMINI_API_KEY = "test-gemini-key";

    let geminiPayload = null;
    global.fetch = async (url, init) => {
      if (String(url).includes("anthropic.com")) {
        return new Response("Rate limited", { status: 429 });
      }
      geminiPayload = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Your deductible is **$500**." }] } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    try {
      const res = await generateGroundedAnswer(
        "What is its deductible?",
        [{ documentTitle: "Health Policy", pageNumber: 2, text: "Annual deductible: $500." }],
        {
          userName: "Alice",
          history: [
            { role: "user", content: "Tell me about my health policy" },
            { role: "assistant", content: "Your health policy is active through 2027." },
          ],
        }
      );

      assert.equal(res.provider, "gemini");
      assert.ok(res.text.includes("$500"));
      assert.equal(geminiPayload.contents.length, 3);
      assert.ok(geminiPayload.systemInstruction.parts[0].text.includes("Alice"));
    } finally {
      global.fetch = origFetch;
      if (origClaude === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = origClaude;
      if (origGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = origGemini;
    }
  });

  test("sendPasswordResetEmail does not fabricate delivery when unconfigured and sends via Resend when configured", async () => {
    const origResend = process.env.RESEND_API_KEY;
    const origSmtp = process.env.SMTP_HOST;
    delete process.env.RESEND_API_KEY;
    delete process.env.SMTP_HOST;

    const unconfigured = await sendPasswordResetEmail({
      to: "user@example.com",
      name: "Alice",
      resetUrl: "http://localhost:3000/reset-password?token=abc",
    });
    assert.equal(unconfigured.sent, false);
    assert.equal(unconfigured.configured, false);

    const origFetch = global.fetch;
    process.env.RESEND_API_KEY = "re_test_123";
    global.fetch = async (url) => {
      assert.equal(url, "https://api.resend.com/emails");
      return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
    };

    try {
      const sent = await sendPasswordResetEmail({
        to: "user@example.com",
        name: "Alice",
        resetUrl: "http://localhost:3000/reset-password?token=abc",
      });
      assert.equal(sent.sent, true);
      assert.equal(sent.provider, "resend");
    } finally {
      global.fetch = origFetch;
      if (origResend === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = origResend;
      if (origSmtp === undefined) delete process.env.SMTP_HOST;
      else process.env.SMTP_HOST = origSmtp;
    }
  });
});
