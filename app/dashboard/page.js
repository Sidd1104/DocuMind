import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import AppShell from "@/components/AppShell";
import DashboardClient from "./DashboardClient";
import { categoryLabel } from "@/lib/categories";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const documents = await prisma.document.findMany({
    where: { userId: user.id },
    orderBy: { updatedAt: "desc" },
    include: { versions: { orderBy: { versionNumber: "desc" }, take: 1 } },
  });

  const pinned = documents.filter((d) => d.pinned);

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const ninetyDaysFromNow = new Date(startOfToday.getTime() + 90 * 24 * 60 * 60 * 1000);

  const expiredDocs = documents
    .filter((d) => {
      if (!d.expiryDate) return false;
      return new Date(d.expiryDate) < startOfToday;
    })
    .sort((a, b) => new Date(b.expiryDate) - new Date(a.expiryDate));

  const upcomingExpiry = documents
    .filter((d) => {
      if (!d.expiryDate) return false;
      const expiry = new Date(d.expiryDate);
      return expiry >= startOfToday && expiry <= ninetyDaysFromNow;
    })
    .sort((a, b) => new Date(a.expiryDate) - new Date(b.expiryDate));

  const recent = documents.slice(0, 6);

  const safeUser = { id: user.id, name: user.name, email: user.email };

  const serialize = (d) => ({
    id: d.id,
    title: d.title,
    category: categoryLabel(d.category),
    updatedAt: d.updatedAt.toISOString(),
    expiryDate: d.expiryDate ? d.expiryDate.toISOString() : null,
    pageCount: d.versions[0]?.pageCount ?? 0,
  });

  return (
    <AppShell user={safeUser}>
      <DashboardClient
        userName={user.name}
        pinned={pinned.map(serialize)}
        recent={recent.map(serialize)}
        expiredDocs={expiredDocs.map(serialize)}
        upcomingExpiry={upcomingExpiry.map(serialize)}
        totalDocuments={documents.length}
      />
    </AppShell>
  );
}
