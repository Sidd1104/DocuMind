"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { DocuMindSymbol } from "@/components/DocuMindLogo";

const SUGGESTIONS = [
  "When does my insurance policy expire?",
  "What is my vehicle registration number?",
  "What was the total amount in my agreement?",
];

export default function ChatPanel({ documents = [], documentTitles = [] }) {
  const vaultDocs =
    documents.length > 0
      ? documents
      : documentTitles.map((title, idx) => ({ id: `doc-${idx}`, title }));

  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState("");
  const [chatError, setChatError] = useState("");
  const [clearing, setClearing] = useState(false);
  const bottomRef = useRef(null);

  async function loadHistory() {
    setLoadingHistory(true);
    setHistoryError("");
    try {
      const res = await fetch("/api/chat");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setHistoryError(data.error || "Unable to load conversation history.");
        return;
      }
      setMessages(data.messages || []);
    } catch {
      setHistoryError("Network error while loading conversation history.");
    } finally {
      setLoadingHistory(false);
    }
  }

  useEffect(() => {
    loadHistory();
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  async function send(text) {
    const content = (text ?? input).trim();
    if (!content || loading) return;
    setInput("");
    setChatError("");
    const tempUserId = `user-${Date.now()}`;
    setMessages((prev) => [...prev, { id: tempUserId, role: "user", content, sources: [] }]);
    setLoading(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: content }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        const errMsg = data.error || "Something went wrong while contacting DocuMind AI.";
        setChatError(errMsg);
        setMessages((prev) => [
          ...prev,
          { id: `err-${Date.now()}`, role: "assistant", content: errMsg, sources: [], isError: true },
        ]);
        return;
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `asst-${Date.now()}`,
          role: "assistant",
          content: data.answer,
          sources: data.sources || [],
          provider: data.provider,
        },
      ]);
    } catch {
      const errMsg = "Network connection failed. Please check your connection and try again.";
      setChatError(errMsg);
      setMessages((prev) => [
        ...prev,
        { id: `err-${Date.now()}`, role: "assistant", content: errMsg, sources: [], isError: true },
      ]);
    } finally {
      setLoading(false);
    }
  }

  async function clearChat() {
    if (!messages.length || clearing) return;
    if (!confirm("Clear your conversation history with DocuMind AI?")) return;
    setClearing(true);
    setChatError("");
    try {
      const res = await fetch("/api/chat", { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatError(data.error || "Failed to clear conversation history.");
        return;
      }
      setMessages([]);
    } catch {
      setChatError("Network error while clearing conversation history.");
    } finally {
      setClearing(false);
    }
  }

  return (
    <div className="h-screen flex bg-ink-50">
      <div className="flex-1 flex flex-col max-w-3xl mx-auto w-full px-4 sm:px-6 min-w-0">
        <div className="py-5 sm:py-6 border-b border-ink-100 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <DocuMindSymbol className="w-5 h-5" id="chat-header-symbol" />
              <h1 className="text-lg font-semibold text-navy-950">DocuMind AI</h1>
            </div>
            <p className="text-sm text-ink-600 mt-0.5">
              Grounded exclusively in your uploaded documents with cited sources.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={clearChat}
                disabled={clearing}
                className="text-xs text-ink-600 hover:text-red-600 transition-colors px-2.5 py-1 rounded-md hover:bg-ink-100 cursor-pointer disabled:opacity-50"
                title="Clear conversation history"
              >
                {clearing ? "Clearing…" : "Clear chat"}
              </button>
            )}
            <span className="text-xs font-medium text-teal-800 bg-teal-50 border border-teal-100 rounded-full px-3 py-1">
              Private & Isolated
            </span>
          </div>
        </div>

        {chatError && (
          <div role="alert" className="mt-3 p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-center justify-between">
            <span>{chatError}</span>
            <button type="button" aria-label="Dismiss error" onClick={() => setChatError("")} className="font-bold ml-2">✕</button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto py-6 space-y-5">
          {loadingHistory ? (
            <p className="text-sm text-ink-600">Loading conversation history…</p>
          ) : historyError ? (
            <div role="alert" className="bg-red-50 border border-red-200 rounded-xl2 p-5 text-center space-y-3">
              <p className="text-sm text-red-700">{historyError}</p>
              <button
                type="button"
                onClick={loadHistory}
                className="text-xs font-semibold bg-navy-900 text-white px-4 py-2 rounded-lg hover:bg-navy-800"
              >
                Retry
              </button>
            </div>
          ) : messages.length === 0 ? (
            <div className="text-center py-12 sm:py-16">
              <div className="mx-auto w-14 h-14 rounded-2xl bg-white shadow-soft border border-ink-100 flex items-center justify-center mb-4">
                <DocuMindSymbol className="w-8 h-8" id="chat-empty-symbol" />
              </div>
              <h2 className="font-semibold text-navy-950 text-base">Ask DocuMind anything</h2>
              <p className="text-ink-600 text-sm mt-1 mb-6 max-w-sm mx-auto">
                Ask questions about terms, dates, amounts, policy numbers, or clauses in your vault.
              </p>
              <div className="flex flex-col items-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    type="button"
                    key={s}
                    onClick={() => send(s)}
                    className="text-sm text-teal-800 bg-teal-50/80 hover:bg-teal-100 border border-teal-100 rounded-full px-4 py-2 transition-colors"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m, i) => <MessageBubble key={m.id || `msg-${i}`} message={m} />)
          )}
          {loading && (
            <div className="flex justify-start">
              <div className="bg-white border border-ink-100 rounded-xl2 px-4 py-3 text-sm shadow-soft flex items-center gap-2.5">
                <DocuMindSymbol className="w-4 h-4 animate-spin text-teal-700" id="chat-loading-symbol" style={{ animationDuration: "3s" }} />
                <span className="text-xs text-ink-600 font-medium">DocuMind is thinking…</span>
                <span className="flex gap-1 items-center" aria-hidden="true">
                  <span className="w-1.5 h-1.5 bg-teal-500 rounded-full animate-bounce" style={{ animationDelay: "0ms" }} />
                  <span className="w-1.5 h-1.5 bg-teal-500 rounded-full animate-bounce" style={{ animationDelay: "150ms" }} />
                  <span className="w-1.5 h-1.5 bg-teal-500 rounded-full animate-bounce" style={{ animationDelay: "300ms" }} />
                </span>
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
          className="py-5 border-t border-ink-100 flex gap-2"
        >
          <input
            aria-label="Ask DocuMind about your documents"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            maxLength={2000}
            placeholder="Ask DocuMind about your documents…"
            className="flex-1 text-sm bg-white border border-ink-200 rounded-lg px-4 py-3 text-navy-950 placeholder:text-ink-600 focus:outline-none focus:ring-2 focus:ring-teal-400 focus:border-teal-500 shadow-xs"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="rounded-lg bg-navy-900 hover:bg-navy-800 disabled:opacity-50 text-white text-sm font-medium px-5 transition-all shadow-soft"
          >
            Ask
          </button>
        </form>
      </div>

      <aside aria-label="Vault Documents" className="w-64 shrink-0 border-l border-ink-100 bg-white px-5 py-6 hidden lg:flex lg:flex-col">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-600">
            Vault Documents
          </h2>
          <span className="text-xs text-teal-800 bg-teal-50 px-2 py-0.5 rounded-full font-medium">
            {vaultDocs.length}
          </span>
        </div>
        {vaultDocs.length === 0 ? (
          <p className="text-sm text-ink-600">No documents in vault yet.</p>
        ) : (
          <ul className="space-y-2 overflow-y-auto flex-1 pr-1">
            {vaultDocs.map((doc) => (
              <li key={doc.id} className="text-sm text-ink-700 truncate">
                {doc.id.startsWith("doc-") ? (
                  <span className="flex items-center gap-2 truncate">
                    <span aria-hidden="true" className="text-teal-800 text-xs">📄</span>
                    <span className="truncate">{doc.title}</span>
                  </span>
                ) : (
                  <Link
                    href={`/documents/${doc.id}`}
                    className="flex items-center gap-2 truncate hover:text-teal-800 transition-colors"
                    title={doc.title}
                  >
                    <span aria-hidden="true" className="text-teal-800 text-xs">📄</span>
                    <span className="truncate">{doc.title}</span>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}

function formatInline(text) {
  if (typeof text !== "string") return text;
  const parts = [];
  const regex = /(\*\*.*?\*\*|`.*?`)/g;
  let lastIdx = 0;
  let match;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parts.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(
        <strong key={match.index} className="font-semibold text-navy-950">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code key={match.index} className="bg-ink-100 text-teal-800 text-xs px-1.5 py-0.5 rounded font-mono">
          {token.slice(1, -1)}
        </code>
      );
    }
    lastIdx = regex.lastIndex;
  }
  if (lastIdx < text.length) {
    parts.push(text.slice(lastIdx));
  }
  return parts.length > 0 ? parts : text;
}

function MarkdownRenderer({ content }) {
  if (!content) return null;
  const lines = content.split("\n");
  const elements = [];
  let currentList = null;

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();

    if (!line) {
      if (currentList) {
        elements.push(currentList);
        currentList = null;
      }
      return;
    }

    if (line.startsWith("- ") || line.startsWith("* ")) {
      const itemText = line.slice(2);
      if (!currentList || currentList.type !== "ul") {
        if (currentList) elements.push(currentList);
        currentList = { type: "ul", items: [] };
      }
      currentList.items.push(
        <li key={`li-${idx}`} className="ml-4 list-disc pl-1 text-sm">
          {formatInline(itemText)}
        </li>
      );
      return;
    }

    const numMatch = line.match(/^(\d+)\.\s+(.*)/);
    if (numMatch) {
      const itemText = numMatch[2];
      if (!currentList || currentList.type !== "ol") {
        if (currentList) elements.push(currentList);
        currentList = { type: "ol", items: [] };
      }
      currentList.items.push(
        <li key={`li-${idx}`} className="ml-4 list-decimal pl-1 text-sm">
          {formatInline(itemText)}
        </li>
      );
      return;
    }

    if (currentList) {
      elements.push(currentList);
      currentList = null;
    }

    if (line.startsWith("### ")) {
      elements.push(
        <h3 key={`h3-${idx}`} className="font-semibold text-navy-950 text-sm mt-2 mb-1">
          {formatInline(line.slice(4))}
        </h3>
      );
      return;
    }
    if (line.startsWith("## ")) {
      elements.push(
        <h2 key={`h2-${idx}`} className="font-semibold text-navy-950 text-base mt-3 mb-1">
          {formatInline(line.slice(3))}
        </h2>
      );
      return;
    }

    elements.push(
      <p key={`p-${idx}`} className="mb-2 last:mb-0 leading-relaxed text-sm">
        {formatInline(line)}
      </p>
    );
  });

  if (currentList) {
    elements.push(currentList);
  }

  return (
    <div className="space-y-1">
      {elements.map((el, i) => {
        if (el?.type === "ul") {
          return <ul key={`list-${i}`} className="my-1.5 space-y-1">{el.items}</ul>;
        }
        if (el?.type === "ol") {
          return <ol key={`list-${i}`} className="my-1.5 space-y-1">{el.items}</ol>;
        }
        return el;
      })}
    </div>
  );
}

function MessageBubble({ message }) {
  const isUser = message.role === "user";
  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div className="max-w-[85%]">
        <div
          className={`rounded-xl2 px-4 py-3 text-sm leading-relaxed ${
            isUser
              ? "bg-navy-900 text-white shadow-soft"
              : message.isError
              ? "bg-red-50 border border-red-200 text-red-800 shadow-soft"
              : "bg-white border border-ink-100 text-navy-950 shadow-soft"
          }`}
        >
          {isUser ? message.content : <MarkdownRenderer content={message.content} />}
        </div>
        {!isUser && message.sources && message.sources.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {message.sources.map((s, idx) => {
              const docTitle = s.docTitle || s.documentTitle || "Document";
              const pageNum = s.page || s.pageNumber || 1;
              return (
                <a
                  key={`${s.documentId}-${pageNum}-${idx}`}
                  href={`/api/documents/${s.documentId}/file#page=${pageNum}`}
                  target="_blank"
                  rel="noreferrer"
                  title={`Open ${docTitle} at page ${pageNum}`}
                  className="text-xs text-ink-700 bg-white hover:bg-teal-50 border border-teal-200 hover:border-teal-400 rounded-full px-3 py-1 shadow-xs flex items-center gap-1.5 transition-colors cursor-pointer group"
                >
                  <span aria-hidden="true" className="text-teal-800">📄</span>
                  <span className="font-medium text-navy-900 group-hover:text-teal-900 truncate max-w-[200px]">
                    {docTitle}
                  </span>
                  <span className="text-ink-600 group-hover:text-teal-800 font-medium">· p.{pageNum} ↗</span>
                </a>
              );
            })}
          </div>
        )}
        {!isUser && message.provider && message.provider !== "none" && (
          <p className="mt-1.5 text-[11px] text-ink-600 px-1 select-none">
            {message.provider === "claude"
              ? "via Claude"
              : message.provider === "gemini"
              ? "via Gemini fallback"
              : `via ${message.provider}`}
          </p>
        )}
      </div>
    </div>
  );
}
