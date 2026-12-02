import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { getQuerySearchRoots, retrieveTopChunks, tokenize } from "@/lib/rag";
import { generateGroundedAnswer } from "@/lib/llm";
import { checkRateLimit } from "@/lib/rateLimit";
import { MAX_CHAT_MESSAGE_LENGTH, readJsonBody } from "@/lib/validation";

function safeParseSources(sourcesJson) {
  if (!sourcesJson) return [];
  try {
    const parsed = JSON.parse(sourcesJson);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Expands short follow-up questions containing coreference pronouns ("it", "that", "its", etc.)
 * using keywords and cited document titles from the immediately preceding turn only,
 * preventing unrelated historical topics from contaminating retrieval.
 */
export function buildRetrievalQuery(currentMessage, recentHistory) {
  const clean = currentMessage.trim();
  const hasPronounOrFollowUp =
    /\b(it|its|that|this|they|them|their|those|these|same|above|also|more|else|what about|how about)\b/i.test(
      clean
    );

  if (!hasPronounOrFollowUp || !Array.isArray(recentHistory) || recentHistory.length === 0) {
    return clean;
  }

  const lastUserMsg = [...recentHistory].reverse().find((m) => m.role === "user");
  const lastAssistantMsg = [...recentHistory].reverse().find((m) => m.role === "assistant");
  const lastSources = lastAssistantMsg ? safeParseSources(lastAssistantMsg.sourcesJson) : [];
  const docTitleHints = lastSources
    .map((s) => s.documentTitle || s.docTitle)
    .filter(Boolean)
    .join(" ");

  const contextTokens = tokenize(`${lastUserMsg?.content || ""} ${docTitleHints}`).slice(0, 6);
  if (contextTokens.length === 0) return clean;
  return `${clean} ${contextTokens.join(" ")}`;
}

export async function GET() {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const messages = await prisma.chatMessage.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({
    messages: messages.map((m) => ({
      ...m,
      sources: safeParseSources(m.sourcesJson),
    })),
  });
}

export async function DELETE() {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  await prisma.chatMessage.deleteMany({
    where: { userId: user.id },
  });
  return NextResponse.json({ ok: true });
}

export async function POST(req) {
  const user = await requireUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const { allowed, resetMs } = checkRateLimit("chat", user.id, 20, 10 * 60 * 1000);
  if (!allowed) {
    const waitMins = Math.ceil(resetMs / 60000);
    return NextResponse.json(
      {
        error: `Chat rate limit reached (max 20 messages per 10 minutes). Please wait ${waitMins} minute${
          waitMins === 1 ? "" : "s"
        }.`,
      },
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

  const { message } = parsed.data;
  if (typeof message !== "string" || !message.trim()) {
    return NextResponse.json({ error: "Message is required." }, { status: 400 });
  }

  const cleanMessage = message.trim();
  if (cleanMessage.length > MAX_CHAT_MESSAGE_LENGTH) {
    return NextResponse.json(
      { error: `Message must be ${MAX_CHAT_MESSAGE_LENGTH} characters or fewer.` },
      { status: 400 }
    );
  }

  // Fetch recent turns for conversational continuity before saving the new turn.
  const recentDesc = await prisma.chatMessage.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    take: 6,
    select: { role: true, content: true, sourcesJson: true },
  });
  const recentHistory = recentDesc.reverse();

  await prisma.chatMessage.create({
    data: { userId: user.id, role: "user", content: cleanMessage },
  });

  // Retrieval is scoped to this user's documents AND to each document's
  // CURRENT version only, so an answer never cites a superseded version.
  const documents = await prisma.document.findMany({
    where: { userId: user.id, currentVersionId: { not: null } },
    select: { id: true, title: true, currentVersionId: true },
  });

  let topChunks = [];
  const retrievalQuery = buildRetrievalQuery(cleanMessage, recentHistory);
  const searchRoots = getQuerySearchRoots(retrievalQuery);

  if (documents.length > 0 && searchRoots.length > 0) {
    const versionToTitle = new Map(documents.map((d) => [d.currentVersionId, d.title]));
    const activeVersionIds = documents.map((d) => d.currentVersionId);

    // Pre-filter candidate chunks in SQLite using extracted query roots/synonyms
    // so unrelated chunks do not need to be loaded into Node.js memory.
    const candidateWhere = {
      userId: user.id,
      documentVersionId: { in: activeVersionIds },
      OR: searchRoots.slice(0, 12).map((root) => ({ text: { contains: root } })),
    };

    const chunks = await prisma.chunk.findMany({
      where: candidateWhere,
      select: {
        id: true,
        documentId: true,
        documentVersionId: true,
        pageNumber: true,
        chunkIndex: true,
        text: true,
      },
    });

    const enrichedChunks = chunks.map((c) => ({
      ...c,
      documentTitle: versionToTitle.get(c.documentVersionId) || "Document",
    }));

    topChunks = retrieveTopChunks(retrievalQuery, enrichedChunks, 5);
  }

  const { text, provider, error } = await generateGroundedAnswer(cleanMessage, topChunks, {
    userName: user.name,
    history: recentHistory.map((m) => ({ role: m.role, content: m.content })),
  });

  const sources = topChunks.map((c) => ({
    documentId: c.documentId,
    documentTitle: c.documentTitle,
    docTitle: c.documentTitle,
    pageNumber: c.pageNumber,
    page: c.pageNumber,
  }));
  // De-duplicate sources by document+page for a cleaner citation list.
  const uniqueSources = Array.from(
    new Map(sources.map((s) => [`${s.documentId}-${s.pageNumber}`, s])).values()
  );

  await prisma.chatMessage.create({
    data: {
      userId: user.id,
      role: "assistant",
      content: text,
      sourcesJson: JSON.stringify(uniqueSources),
    },
  });

  const isDev = process.env.NODE_ENV !== "production";
  return NextResponse.json({
    answer: text,
    sources: uniqueSources,
    provider,
    ...(isDev && error ? { debug: error } : {}),
  });
}
