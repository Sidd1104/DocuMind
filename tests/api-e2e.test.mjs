import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import jwt from "jsonwebtoken";
import { PrismaClient } from "@prisma/client";

const PORT = 3199;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TEST_DB_NAME = `test-e2e-${process.pid}.db`;
const TEST_DB_PATH = path.resolve(process.cwd(), "prisma", TEST_DB_NAME);
const UPLOAD_DIR = path.resolve(process.cwd(), "uploads");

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

  objects.push({ id: fontId, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" });
  objects.push({ id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" });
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

function createSessionClient() {
  const cookies = new Map();

  function updateCookies(res) {
    const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const [pair] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq > 0) {
        const name = pair.slice(0, eq).trim();
        const val = pair.slice(eq + 1).trim();
        if (!val) cookies.delete(name);
        else cookies.set(name, val);
      }
    }
  }

  async function request(pathname, options = {}) {
    const headers = new Headers(options.headers || {});
    if (cookies.size > 0) {
      const cookieHeader = Array.from(cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
      headers.set("cookie", cookieHeader);
    }
    const res = await fetch(`${BASE_URL}${pathname}`, {
      ...options,
      headers,
      redirect: options.redirect || "manual",
    });
    updateCookies(res);
    return res;
  }

  return { request, cookies };
}

describe("Live HTTP API & End-to-End Workflow Integration", { timeout: 90000 }, () => {
  let serverProc = null;
  let existingUploads = new Set();

  before(async () => {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    existingUploads = new Set(fs.readdirSync(UPLOAD_DIR));

    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      const p = `${TEST_DB_PATH}${suffix}`;
      if (fs.existsSync(p)) {
        try { fs.unlinkSync(p); } catch {}
      }
    }

    const testEnv = {
      ...process.env,
      DATABASE_URL: `file:./${TEST_DB_NAME}`,
      AUTH_SECRET: "integration-test-secret-minimum-32-characters",
      ANTHROPIC_API_KEY: "",
      GEMINI_API_KEY: "",
      RESEND_API_KEY: "",
      SMTP_HOST: "",
      NODE_ENV: "test",
    };

    const prismaCli = path.resolve(process.cwd(), "node_modules", "prisma", "build", "index.js");
    execFileSync(process.execPath, [prismaCli, "db", "push", "--skip-generate"], {
      env: testEnv,
      stdio: "pipe",
    });

    const hasBuild = fs.existsSync(path.resolve(process.cwd(), ".next", "BUILD_ID"));
    const nextCli = path.resolve(process.cwd(), "node_modules", "next", "dist", "bin", "next");
    const nextArgs = hasBuild ? [nextCli, "start", "-p", String(PORT)] : [nextCli, "dev", "-p", String(PORT)];

    let serverLogs = "";
    serverProc = spawn(process.execPath, nextArgs, {
      env: testEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    serverProc.stdout?.on("data", (d) => { serverLogs += d.toString(); });
    serverProc.stderr?.on("data", (d) => { serverLogs += d.toString(); });

    let ready = false;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${BASE_URL}/`);
        if (res.status === 200) {
          ready = true;
          break;
        }
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    if (!ready) {
      throw new Error(`Test Next.js server failed to start on ${BASE_URL}. Logs:\n${serverLogs}`);
    }
  });

  after(async () => {
    if (serverProc && !serverProc.killed) {
      if (process.platform === "win32") {
        try {
          execFileSync("taskkill", ["/pid", String(serverProc.pid), "/T", "/F"], { stdio: "ignore" });
        } catch {
          serverProc.kill("SIGKILL");
        }
      } else {
        serverProc.kill("SIGTERM");
      }
    }

    await new Promise((r) => setTimeout(r, 300));
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      const p = `${TEST_DB_PATH}${suffix}`;
      if (fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          // ignore locked cleanup
        }
      }
    }

    // Clean up any PDFs created during this test run without touching pre-existing uploads
    for (const f of fs.readdirSync(UPLOAD_DIR)) {
      if (!existingUploads.has(f)) {
        fs.unlinkSync(path.join(UPLOAD_DIR, f));
      }
    }
  });

  test("complete multi-user auth, upload, versioning, reindex, RAG chat, citations, isolation & deletion flow", async () => {
    const alice = createSessionClient();
    const bob = createSessionClient();

    // 1. Unauthenticated access checks (Middleware + API)
    const dashUnauth = await alice.request("/dashboard");
    assert.equal(dashUnauth.status, 307);
    assert.ok(dashUnauth.headers.get("location")?.includes("/login"));

    const docsUnauth = await alice.request("/api/documents");
    assert.equal(docsUnauth.status, 401);

    // 2. Signup validation & success
    const badSignup = await alice.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad-json",
    });
    assert.equal(badSignup.status, 400);

    const signupRes = await alice.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Alice Tester", email: "alice@test.local", password: "Password123!" }),
    });
    assert.equal(signupRes.status, 200);
    const signupJson = await signupRes.json();
    assert.equal(signupJson.ok, true);
    assert.equal(signupJson.user.passwordHash, undefined);

    const dupSignup = await alice.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Alice Dup", email: "alice@test.local", password: "Password123!" }),
    });
    assert.equal(dupSignup.status, 409);

    // 3. Logout & Login
    const logoutRes = await alice.request("/api/auth/logout", { method: "POST" });
    assert.equal(logoutRes.status, 200);
    assert.equal((await alice.request("/api/documents")).status, 401);

    const badLogin = await alice.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@test.local", password: "WrongPassword!" }),
    });
    assert.equal(badLogin.status, 401);

    const loginRes = await alice.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@test.local", password: "Password123!" }),
    });
    assert.equal(loginRes.status, 200);

    // 4. Password recovery lifecycle
    const forgotRes = await alice.request("/api/auth/forgot-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@test.local" }),
    });
    let resetToken;
    if (forgotRes.status === 503) {
      // Production mode (`next start`) with no email provider configured honestly refuses to pretend delivery
      const testPrisma = new PrismaClient({ datasources: { db: { url: `file:${TEST_DB_PATH}` } } });
      try {
        const dbUser = await testPrisma.user.findUnique({ where: { email: "alice@test.local" } });
        resetToken = jwt.sign(
          {
            sub: dbUser.id,
            email: dbUser.email,
            type: "password_reset",
            pwhash: dbUser.passwordHash.slice(-10),
          },
          "integration-test-secret-minimum-32-characters",
          { expiresIn: "1h" }
        );
      } finally {
        await testPrisma.$disconnect();
      }
    } else {
      assert.equal(forgotRes.status, 200);
      const forgotJson = await forgotRes.json();
      assert.ok(forgotJson.devResetUrl?.includes("token="));
      resetToken = new URL(`http://localhost${forgotJson.devResetUrl}`).searchParams.get("token");
    }

    const resetRes = await alice.request("/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: resetToken, password: "NewPassword123!" }),
    });
    assert.equal(resetRes.status, 200);

    // Replay of used reset token must fail
    const replayRes = await alice.request("/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: resetToken, password: "AnotherPassword123!" }),
    });
    assert.equal(replayRes.status, 400);

    // Re-login with the reset password & update profile + change password
    const reloginRes = await alice.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@test.local", password: "NewPassword123!" }),
    });
    assert.equal(reloginRes.status, 200);

    const profilePatch = await alice.request("/api/user/profile", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Alice Updated" }),
    });
    assert.equal(profilePatch.status, 200);
    assert.equal((await profilePatch.json()).user.name, "Alice Updated");

    const changePwRes = await alice.request("/api/user/change-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "NewPassword123!", newPassword: "FinalPassword123!" }),
    });
    assert.equal(changePwRes.status, 200);

    // 5. Upload invalid & spoofed files
    const spoofForm = new FormData();
    spoofForm.append("file", new Blob(["NOT_A_PDF_BINARY"], { type: "application/pdf" }), "fake.pdf");
    spoofForm.append("title", "Fake PDF");
    spoofForm.append("category", "insurance");
    const spoofRes = await alice.request("/api/documents", { method: "POST", body: spoofForm });
    assert.equal(spoofRes.status, 400);

    const blankPdf = createTestPdfBuffer([""]);
    const blankForm = new FormData();
    blankForm.append("file", new Blob([blankPdf], { type: "application/pdf" }), "blank.pdf");
    blankForm.append("title", "Blank PDF");
    blankForm.append("category", "insurance");
    const uploadsBeforeBlank = fs.readdirSync(UPLOAD_DIR).length;
    const blankRes = await alice.request("/api/documents", { method: "POST", body: blankForm });
    assert.equal(blankRes.status, 422);
    assert.equal(fs.readdirSync(UPLOAD_DIR).length, uploadsBeforeBlank, "Failed upload must leave zero orphan files");

    // 6. Upload valid multi-page PDF + expired PDF
    const policyV1Pdf = createTestPdfBuffer([
      "Health Insurance Policy LEGACYCODE777 issued to Alice Tester.",
      "Annual deductible is 500 USD and coverage expires on 2028-06-30.",
    ]);
    const uploadForm = new FormData();
    uploadForm.append("file", new Blob([policyV1Pdf], { type: "application/pdf" }), "health-policy.pdf");
    uploadForm.append("title", "Health Insurance Policy");
    uploadForm.append("category", "insurance");
    uploadForm.append("subcategory", "Health Insurance");
    uploadForm.append("expiryDate", new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10));

    const uploadRes = await alice.request("/api/documents", { method: "POST", body: uploadForm });
    assert.equal(uploadRes.status, 200);
    const uploadJson = await uploadRes.json();
    assert.equal(uploadJson.ok, true);
    assert.equal(uploadJson.pageCount, 2);
    assert.ok(uploadJson.chunksIndexed >= 2);
    const docId = uploadJson.documentId;

    const expiredPdf = createTestPdfBuffer(["Old apartment lease expired in 2020."]);
    const expiredForm = new FormData();
    expiredForm.append("file", new Blob([expiredPdf], { type: "application/pdf" }), "old-lease.pdf");
    expiredForm.append("title", "Old Lease");
    expiredForm.append("category", "property");
    expiredForm.append("expiryDate", "2020-01-01");
    const expiredRes = await alice.request("/api/documents", { method: "POST", body: expiredForm });
    assert.equal(expiredRes.status, 200);
    const expiredId = (await expiredRes.json()).documentId;

    // 7. Verify SSR Dashboard & Documents HTML
    const dashHtml = await (await alice.request("/dashboard")).text();
    assert.ok(dashHtml.includes("Health Insurance Policy"));
    assert.ok(dashHtml.includes("Old Lease"));
    assert.ok(dashHtml.includes("Expired documents"));
    assert.equal(dashHtml.includes("passwordHash"), false);

    // 8. Metadata PATCH & validation
    const badPatch = await alice.request(`/api/documents/${docId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expiryDate: "invalid-date" }),
    });
    assert.equal(badPatch.status, 400);

    const patchRes = await alice.request(`/api/documents/${docId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true, title: "Alice Health Policy 2026" }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal((await patchRes.json()).document.pinned, true);

    // 9. Upload Version 2 & Re-index
    const policyV2Pdf = createTestPdfBuffer([
      "Renewed Health Insurance Policy ACTIVECODE888 for Alice Tester.",
      "Updated annual deductible is 750 USD with zero co-pay.",
    ]);
    const v2Form = new FormData();
    v2Form.append("file", new Blob([policyV2Pdf], { type: "application/pdf" }), "health-policy-v2.pdf");
    const v2Res = await alice.request(`/api/documents/${docId}/versions`, { method: "POST", body: v2Form });
    assert.equal(v2Res.status, 200);
    assert.equal((await v2Res.json()).versionNumber, 2);

    const reindexRes = await alice.request(`/api/documents/${docId}/reindex`, { method: "POST" });
    assert.equal(reindexRes.status, 200);
    assert.ok((await reindexRes.json()).chunksIndexed >= 2);

    // 10. File streaming for v1 & v2
    const streamV1 = await alice.request(`/api/documents/${docId}/file?version=1`);
    assert.equal(streamV1.status, 200);
    assert.equal(streamV1.headers.get("content-type"), "application/pdf");
    const v1Bytes = Buffer.from(await streamV1.arrayBuffer());
    assert.ok(v1Bytes.subarray(0, 5).toString("latin1").startsWith("%PDF-"));

    const badVersionRes = await alice.request(`/api/documents/${docId}/file?version=abc`);
    assert.equal(badVersionRes.status, 400);

    // 11. Chat retrieval, version pinning, multi-turn follow-up & history
    const chatNew = await alice.request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "What is my policy ACTIVECODE888?" }),
    });
    assert.equal(chatNew.status, 200);
    const chatNewJson = await chatNew.json();
    assert.equal(chatNewJson.sources.length, 1);
    assert.equal(chatNewJson.sources[0].documentId, docId);
    assert.equal(chatNewJson.sources[0].pageNumber, 1);

    // Superseded v1 term must NOT retrieve sources
    const chatOld = await alice.request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "LEGACYCODE777" }),
    });
    assert.equal(chatOld.status, 200);
    assert.equal((await chatOld.json()).sources.length, 0);

    // Follow-up pronoun question resolves prior turn context
    const chatFollowUp = await alice.request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "What is its deductible?" }),
    });
    assert.equal(chatFollowUp.status, 200);
    const followJson = await chatFollowUp.json();
    assert.ok(followJson.sources.some((s) => s.documentId === docId && s.pageNumber === 2));

    const historyRes = await alice.request("/api/chat");
    assert.equal(historyRes.status, 200);
    assert.equal((await historyRes.json()).messages.length, 6);

    const clearRes = await alice.request("/api/chat", { method: "DELETE" });
    assert.equal(clearRes.status, 200);
    assert.equal((await (await alice.request("/api/chat")).json()).messages.length, 0);

    // 12. Cross-user isolation (Bob cannot read, modify, stream, reindex, chat, or delete Alice's doc)
    const bobSignup = await bob.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bob Isolate", email: "bob@test.local", password: "Password123!" }),
    });
    assert.equal(bobSignup.status, 200);

    assert.equal((await bob.request(`/api/documents/${docId}`)).status, 404);
    assert.equal(
      (
        await bob.request(`/api/documents/${docId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "Hacked" }),
        })
      ).status,
      404
    );
    assert.equal((await bob.request(`/api/documents/${docId}/file`)).status, 404);
    assert.equal((await bob.request(`/api/documents/${docId}/reindex`, { method: "POST" })).status, 404);
    assert.equal((await bob.request(`/api/documents/${docId}`, { method: "DELETE" })).status, 404);

    const bobChat = await bob.request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "What is ACTIVECODE888?" }),
    });
    assert.equal(bobChat.status, 200);
    assert.equal((await bobChat.json()).sources.length, 0);

    // 13. Delete Alice's documents and verify disk cleanup
    const delRes1 = await alice.request(`/api/documents/${docId}`, { method: "DELETE" });
    assert.equal(delRes1.status, 200);
    const delRes2 = await alice.request(`/api/documents/${expiredId}`, { method: "DELETE" });
    assert.equal(delRes2.status, 200);
    assert.equal((await alice.request(`/api/documents/${docId}`)).status, 404);
    assert.equal(fs.readdirSync(UPLOAD_DIR).length, uploadsBeforeBlank);
  });
});
