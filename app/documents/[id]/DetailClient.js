"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import UploadModal from "@/components/UploadModal";
import { CATEGORIES, categoryLabel } from "@/lib/categories";

function formatDate(d) {
  return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}
function formatSize(bytes) {
  if (!bytes) return "—";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function DetailClient({ doc }) {
  const router = useRouter();
  const [updateOpen, setUpdateOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [title, setTitle] = useState(doc.title);
  const [editingCategory, setEditingCategory] = useState(false);
  const [category, setCategory] = useState(doc.category);
  const [subcategory, setSubcategory] = useState(doc.subcategory || "");
  const [customCategory, setCustomCategory] = useState(doc.customCategory || "");
  const [expiryDate, setExpiryDate] = useState(doc.expiryDate ? doc.expiryDate.slice(0, 10) : "");

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type: "success" | "error", text: string }

  useEffect(() => {
    setTitle(doc.title);
    setCategory(doc.category);
    setSubcategory(doc.subcategory || "");
    setCustomCategory(doc.customCategory || "");
    setExpiryDate(doc.expiryDate ? doc.expiryDate.slice(0, 10) : "");
  }, [doc]);

  const selectedCategory = CATEGORIES.find((c) => c.key === category);

  async function patchDocument(payload, successText) {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/documents/${doc.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ type: "error", text: data.error || "Failed to update document." });
        return false;
      }
      if (successText) setFeedback({ type: "success", text: successText });
      router.refresh();
      return true;
    } catch {
      setFeedback({ type: "error", text: "Network error while updating document." });
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveTitle(e) {
    if (e) e.preventDefault();
    if (!title.trim()) {
      setFeedback({ type: "error", text: "Document title cannot be empty." });
      return;
    }
    const ok = await patchDocument({ title: title.trim() }, "Document title updated.");
    if (ok) setEditingTitle(false);
  }

  function cancelTitle() {
    setTitle(doc.title);
    setEditingTitle(false);
  }

  async function saveCategory() {
    if (subcategory === "Other" && !customCategory.trim()) {
      setFeedback({ type: "error", text: "Please enter a custom category name." });
      return;
    }
    const ok = await patchDocument(
      {
        category,
        subcategory: subcategory || null,
        customCategory: subcategory === "Other" ? customCategory.trim() || null : null,
      },
      "Category updated."
    );
    if (ok) setEditingCategory(false);
  }

  function cancelCategory() {
    setCategory(doc.category);
    setSubcategory(doc.subcategory || "");
    setCustomCategory(doc.customCategory || "");
    setEditingCategory(false);
  }

  async function saveExpiry() {
    await patchDocument({ expiryDate: expiryDate || null }, "Expiry date saved.");
  }

  async function togglePin() {
    await patchDocument(
      { pinned: !doc.pinned },
      !doc.pinned ? "Document pinned to dashboard." : "Document unpinned."
    );
  }

  async function reindexDoc() {
    setReindexing(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/documents/${doc.id}/reindex`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setFeedback({ type: "success", text: data.message || "Document successfully re-indexed." });
        router.refresh();
      } else {
        setFeedback({ type: "error", text: data.error || "Re-indexing failed." });
      }
    } catch {
      setFeedback({ type: "error", text: "Network error during re-indexing." });
    } finally {
      setReindexing(false);
    }
  }

  async function deleteDoc() {
    if (deleting) return;
    if (!confirm("Delete this document and all its versions from your DocuMind vault? This cannot be undone.")) return;
    setDeleting(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/documents/${doc.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ type: "error", text: data.error || "Failed to delete document." });
        setDeleting(false);
        return;
      }
      router.push("/documents");
      router.refresh();
    } catch {
      setFeedback({ type: "error", text: "Network error while deleting document." });
      setDeleting(false);
    }
  }

  return (
    <div className="max-w-3xl mx-auto px-6 sm:px-8 py-10">
      <Link href="/documents" className="text-sm text-ink-600 hover:text-navy-900 transition-colors flex items-center gap-1.5">
        <span aria-hidden="true">←</span> Back to documents
      </Link>

      <div className="mt-3 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex-1 min-w-0">
          {editingTitle ? (
            <form onSubmit={saveTitle} className="flex flex-wrap items-center gap-2">
              <input
                required
                aria-label="Document title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="text-xl font-semibold text-navy-950 border border-ink-200 rounded-lg px-2.5 py-1 focus:outline-none focus:ring-2 focus:ring-teal-400 w-full max-w-md"
                maxLength={150}
              />
              <button
                type="submit"
                disabled={saving}
                className="text-xs bg-navy-900 text-white rounded-lg px-3 py-1.5 font-medium hover:bg-navy-800 disabled:opacity-50"
              >
                {saving ? "Saving…" : "Save"}
              </button>
              <button
                type="button"
                onClick={cancelTitle}
                className="text-xs border border-ink-200 rounded-lg px-2 py-1.5 text-ink-600 hover:bg-ink-50"
              >
                Cancel
              </button>
            </form>
          ) : (
            <div className="flex items-center gap-2 group">
              <h1 className="text-2xl font-semibold text-navy-950 break-words">{title}</h1>
              <button
                type="button"
                onClick={() => setEditingTitle(true)}
                aria-label="Rename document"
                className="text-xs text-ink-600 hover:text-teal-800 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity shrink-0"
                title="Rename document"
              >
                ✎ Rename
              </button>
            </div>
          )}
          <p className="text-ink-600 text-sm mt-1">
            {categoryLabel(doc.category)}
            {doc.subcategory
              ? ` · ${doc.subcategory === "Other" ? doc.customCategory || "Other" : doc.subcategory}`
              : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          <button
            type="button"
            onClick={reindexDoc}
            disabled={reindexing || saving || deleting}
            className="text-sm border border-ink-200 bg-white text-ink-700 hover:text-navy-950 rounded-lg px-3.5 py-2 hover:bg-ink-50 transition-colors shadow-xs flex items-center gap-1.5 disabled:opacity-50"
            title="Re-extract text and re-index passages"
          >
            <span aria-hidden="true" className={reindexing ? "animate-spin" : ""}>🔄</span>
            {reindexing ? "Re-indexing…" : "Re-index"}
          </button>
          <button
            type="button"
            onClick={togglePin}
            disabled={saving || deleting}
            aria-label={doc.pinned ? `Unpin document ${title}` : `Pin document ${title}`}
            aria-pressed={doc.pinned}
            className={`text-sm border rounded-lg px-3.5 py-2 transition-colors disabled:opacity-50 ${
              doc.pinned
                ? "border-amber-300 bg-amber-50 text-amber-800"
                : "border-ink-200 bg-white text-ink-700 hover:bg-ink-50"
            }`}
          >
            {doc.pinned ? "★ Pinned" : "☆ Pin"}
          </button>
          <a
            href={`/api/documents/${doc.id}/file`}
            target="_blank"
            rel="noreferrer"
            className="text-sm border border-ink-200 bg-white text-navy-950 rounded-lg px-3.5 py-2 hover:bg-ink-50 transition-colors shadow-xs"
          >
            Open PDF
          </a>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          className={`mt-4 p-3 rounded-lg text-xs font-medium flex items-center justify-between border ${
            feedback.type === "error"
              ? "bg-red-50 border-red-200 text-red-700"
              : "bg-teal-50 border-teal-200 text-teal-900"
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={() => setFeedback(null)}
            className="font-bold ml-2"
          >
            ✕
          </button>
        </div>
      )}

      <div className="mt-8 bg-white border border-ink-100 rounded-xl2 shadow-soft p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="text-sm font-medium text-ink-700">Category</span>
          {editingCategory ? (
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Document category"
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                  setSubcategory("");
                  setCustomCategory("");
                }}
                className="text-sm border border-ink-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-teal-400"
              >
                {CATEGORIES.map((c) => (
                  <option key={c.key} value={c.key}>{c.label}</option>
                ))}
              </select>

              {selectedCategory && (
                <select
                  aria-label="Document subcategory"
                  value={subcategory}
                  onChange={(e) => setSubcategory(e.target.value)}
                  className="text-sm border border-ink-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-teal-400"
                >
                  <option value="">Select subcategory…</option>
                  {selectedCategory.subcategories.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              )}

              {subcategory === "Other" && (
                <input
                  aria-label="Custom category name"
                  value={customCategory}
                  onChange={(e) => setCustomCategory(e.target.value)}
                  maxLength={80}
                  className="text-sm border border-ink-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-teal-400"
                  placeholder="Custom name…"
                />
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={saveCategory}
                  className="text-sm text-teal-800 font-semibold hover:underline disabled:opacity-50"
                >
                  {saving ? "Saving…" : "Save"}
                </button>
                <button type="button" onClick={cancelCategory} className="text-sm text-ink-600 hover:text-ink-800">
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => setEditingCategory(true)} className="text-sm text-teal-800 font-medium hover:underline text-left">
              {categoryLabel(doc.category)}
              {doc.subcategory
                ? ` · ${doc.subcategory === "Other" ? doc.customCategory || "Other" : doc.subcategory}`
                : ""}{" "}
              — edit
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label htmlFor="detail-expiry-date" className="text-sm font-medium text-ink-700">Expiry date</label>
          <div className="flex items-center gap-2">
            <input
              id="detail-expiry-date"
              type="date"
              value={expiryDate}
              onChange={(e) => setExpiryDate(e.target.value)}
              className="text-sm border border-ink-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-teal-400"
            />
            <button
              type="button"
              disabled={saving}
              onClick={saveExpiry}
              className="text-sm text-teal-800 font-semibold hover:underline disabled:opacity-50"
            >
              Save
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm font-medium text-ink-700">Current file</span>
          <span className="text-sm text-ink-600">
            {doc.versions[0]?.originalName} · {formatSize(doc.versions[0]?.fileSize)} · {doc.versions[0]?.pageCount}{" "}
            {doc.versions[0]?.pageCount === 1 ? "page" : "pages"}
          </span>
        </div>
      </div>

      <div className="mt-6 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-ink-700">Version history</h2>
        <button
          type="button"
          onClick={() => setUpdateOpen(true)}
          className="text-sm border border-ink-200 bg-white text-navy-950 rounded-lg px-3.5 py-2 hover:bg-ink-50 transition-colors shadow-xs"
        >
          Upload new version
        </button>
      </div>
      <div className="mt-3 bg-white border border-ink-100 rounded-xl2 shadow-soft divide-y divide-ink-100 overflow-hidden">
        {doc.versions.map((v, i) => (
          <a
            key={v.id}
            href={`/api/documents/${doc.id}/file?version=${v.versionNumber}`}
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-between px-5 py-3.5 text-sm hover:bg-teal-50/40 transition-colors group block gap-3"
            title={`View Version ${v.versionNumber} PDF`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-medium text-navy-950 group-hover:text-teal-800 transition-colors shrink-0">
                Version {v.versionNumber}
              </span>
              {i === 0 && (
                <span className="text-xs text-teal-800 bg-teal-50 border border-teal-200 rounded-full px-2 py-0.5 font-medium shrink-0">
                  Current
                </span>
              )}
              <span className="text-ink-600 group-hover:text-ink-800 truncate">
                {v.originalName}
              </span>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-ink-600 text-xs">{formatDate(v.uploadedAt)}</span>
              <span className="text-xs text-teal-800 opacity-0 group-hover:opacity-100 group-focus:opacity-100 transition-opacity font-medium">
                View PDF ↗
              </span>
            </div>
          </a>
        ))}
      </div>

      <div className="mt-10 border-t border-ink-100 pt-6">
        <button
          type="button"
          disabled={deleting}
          onClick={deleteDoc}
          className="text-sm text-red-600 hover:text-red-700 hover:underline disabled:opacity-50"
        >
          {deleting ? "Deleting document…" : "Delete document from vault"}
        </button>
      </div>

      {updateOpen && <UploadModal documentId={doc.id} onClose={() => setUpdateOpen(false)} />}
    </div>
  );
}
