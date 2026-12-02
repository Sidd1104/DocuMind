"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import AuthShell from "@/components/AuthShell";

export default function SignupPage() {
  const router = useRouter();
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [isExistingEmail, setIsExistingEmail] = useState(false);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e) {
    e.preventDefault();
    setError("");
    setIsExistingEmail(false);

    if (form.password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const isExisting = res.status === 409 || data.error?.toLowerCase().includes("already exists");
        setIsExistingEmail(Boolean(isExisting));
        setError(data.error || "Something went wrong.");
        return;
      }
      router.push("/dashboard");
      router.refresh();
    } catch {
      setError("Network error. Please check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell
      title="Create your DocuMind vault"
      subtitle="Your documents stay private to your account, always."
      footer={
        <>
          Already have a DocuMind account?{" "}
          <Link href="/login" className="text-teal-800 font-medium hover:underline">
            Log in
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <label htmlFor="signup-name" className="block text-sm font-medium text-ink-700 mb-1">Full name</label>
          <input
            id="signup-name"
            required
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            className="w-full rounded-lg border border-ink-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400 focus:border-teal-500"
            placeholder="Siddhant Sharma"
          />
        </div>
        <div>
          <label htmlFor="signup-email" className="block text-sm font-medium text-ink-700 mb-1">Email</label>
          <input
            id="signup-email"
            required
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            className="w-full rounded-lg border border-ink-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400 focus:border-teal-500"
            placeholder="you@example.com"
          />
        </div>
        <div>
          <label htmlFor="signup-password" className="block text-sm font-medium text-ink-700 mb-1">Password</label>
          <input
            id="signup-password"
            required
            type="password"
            minLength={8}
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            className="w-full rounded-lg border border-ink-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400 focus:border-teal-500"
            placeholder="At least 8 characters"
          />
        </div>
        {error && (
          <div className="text-sm text-red-600 bg-red-50 p-2.5 rounded-lg border border-red-200 space-y-1">
            <p>{error}</p>
            {isExistingEmail && (
              <p>
                <Link href="/login" className="font-semibold text-teal-800 hover:text-teal-950 underline text-xs">
                  Log in instead →
                </Link>
              </p>
            )}
          </div>
        )}
        <button
          disabled={loading}
          className="w-full rounded-lg bg-navy-900 hover:bg-navy-800 disabled:opacity-60 text-white text-sm font-medium py-2.5 transition-colors shadow-soft"
        >
          {loading ? "Creating your vault…" : "Create DocuMind account"}
        </button>
      </form>
    </AuthShell>
  );
}
