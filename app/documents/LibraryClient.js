"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import UploadModal from "@/components/UploadModal";
import { CATEGORIES } from "@/lib/categories";

function formatDate(d) {
  return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}
function formatSize(bytes) {
  if (!bytes) return "—";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function LibraryClient({ documents }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [sortBy, setSortBy] = useState("updated");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [pinningId, setPinningId] = useState(null);
  const [errorMsg, setErrorMsg] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = documents.filter((d) => {
      if (!q) return true;
      const titleMatch = d.title.toLowerCase().includes(q);
      const catMatch = d.categoryLabel?.toLowerCase().includes(q);
      const subMatch = d.subcategory?.toLowerCase().includes(q);
      const customMatch = d.customCategory?.toLowerCase().includes(q);
      return titleMatch || catMatch || subMatch || customMatch;
    });
    if (categoryFilter !== "all") {
      list = list.filter((d) => d.category === categoryFilter);
    }
    list = [...list].sort((a, b) => {
      if (sortBy === "updated") return new Date(b.updatedAt) - new Date(a.updatedAt);
      if (sortBy === "name") return a.title.localeCompare(b.title);
      return 0;
    });
    return list;
  }, [documents, query, categoryFilter, sortBy]);

  async function togglePin(doc) {
    if (pinningId) return;
    setPinningId(doc.id);
    setErrorMsg("");
    try {
      const res = await fetch(`/api/documents/${doc.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pinned: !doc.pinned }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || "Failed to update pin status.");
        return;
      }
      router.refresh();
    } catch {
      setErrorMsg("Network error while updating pin status.");
    } finally {
      setPinningId(null);
    }
  }

  return (
    <div className="max-w-5xl mx-auto px-6 sm:px-8 py-10">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-navy-950">Documents</h1>
          <p className="text-sm text-ink-600 mt-0.5">Your organized DocuMind document vault.</p>
        </div>
        <button
          type="button"
          onClick={() => setUploadOpen(true)}
          className="rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-sm font-medium px-4 py-2.5 shadow-soft hover:shadow-glow transition-all"
        >
          + Upload document
        </button>
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        <input
          type="search"
          aria-label="Search vault documents"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search vault documents…"
          className="flex-1 min-w-[200px] text-sm bg-white border border-ink-200 rounded-lg px-3.5 py-2.5 text-navy-950 placeholder:text-ink-600 focus:outline-none focus:ring-2 focus:ring-teal-400"
        />
        <select
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="text-sm bg-white border border-ink-200 rounded-lg px-3 py-2.5 text-navy-950 focus:outline-none focus:ring-2 focus:ring-teal-400"
        >
          <option value="all">All categories</option>
          {CATEGORIES.map((c) => (
            <option key={c.key} value={c.key}>{c.label}</option>
          ))}
        </select>
        <select
          aria-label="Sort documents"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
          className="text-sm bg-white border border-ink-200 rounded-lg px-3 py-2.5 text-navy-950 focus:outline-none focus:ring-2 focus:ring-teal-400"
        >
          <option value="updated">Sort: Recently updated</option>
          <option value="name">Sort: Name</option>
        </select>
      </div>

      {errorMsg && (
        <div role="alert" className="mt-4 p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button type="button" aria-label="Dismiss error" onClick={() => setErrorMsg("")} className="font-bold ml-2">✕</button>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="mt-10 text-center text-ink-600 text-sm border border-dashed border-ink-200 bg-white rounded-xl2 py-16 px-4">
          {documents.length === 0
            ? "No documents in your DocuMind vault yet. Upload your first document to get started."
            : "No documents match your search in this vault."}
        </div>
      ) : (
        <div className="mt-6 bg-white border border-ink-100 rounded-xl2 shadow-soft overflow-x-auto">
          <table className="w-full text-sm min-w-[600px]">
            <thead className="bg-ink-50 text-ink-600 text-xs uppercase tracking-wide">
              <tr>
                <th scope="col" className="text-left px-5 py-3 font-medium">Document</th>
                <th scope="col" className="text-left px-5 py-3 font-medium">Category</th>
                <th scope="col" className="text-left px-5 py-3 font-medium">Updated</th>
                <th scope="col" className="text-left px-5 py-3 font-medium">Size</th>
                <th scope="col" className="text-right px-5 py-3 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((d) => (
                <tr key={d.id} className="border-t border-ink-100 hover:bg-teal-50/30 transition-colors">
                  <td className="px-5 py-3">
                    <Link href={`/documents/${d.id}`} className="font-medium text-navy-950 hover:text-teal-800 transition-colors">
                      {d.pinned && <span aria-hidden="true" className="text-amber-700 mr-1.5 font-bold">★</span>}
                      {d.title}
                    </Link>
                    {d.versionCount > 1 && (
                      <span className="ml-2 text-xs text-teal-800 bg-teal-50 border border-teal-100 rounded-md px-1.5 py-0.5">
                        v{d.versionCount}
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-ink-600">
                    {d.categoryLabel}{d.subcategory ? ` · ${d.subcategory === "Other" ? d.customCategory || "Other" : d.subcategory}` : ""}
                  </td>
                  <td className="px-5 py-3 text-ink-600">{formatDate(d.updatedAt)}</td>
                  <td className="px-5 py-3 text-ink-600">{formatSize(d.fileSize)}</td>
                  <td className="px-5 py-3 text-right">
                    <button
                      type="button"
                      disabled={pinningId === d.id}
                      onClick={() => togglePin(d)}
                      aria-label={d.pinned ? `Unpin document ${d.title}` : `Pin document ${d.title}`}
                      aria-pressed={d.pinned}
                      className={`text-xs px-2.5 py-1 rounded-md transition-colors disabled:opacity-50 ${
                        d.pinned
                          ? "text-amber-800 bg-amber-50 hover:bg-amber-100"
                          : "text-ink-600 hover:text-navy-900 hover:bg-ink-100"
                      }`}
                      title={d.pinned ? "Unpin" : "Pin to dashboard"}
                    >
                      {pinningId === d.id ? "…" : d.pinned ? "Pinned" : "Pin"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {uploadOpen && <UploadModal onClose={() => setUploadOpen(false)} />}
    </div>
  );
}
