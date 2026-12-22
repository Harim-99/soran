import type { Metadata } from "next";
import ArchiveList, { type ArchiveRow } from "@/components/ArchiveList";
import { allBriefs, getBrief } from "@/lib/briefs";

export const metadata: Metadata = {
  title: "Archive · SORAN",
  description: "Past SORAN briefs, published every morning and evening (KST).",
};

export default function ArchiveEn() {
  const rows: ArchiveRow[] = allBriefs("en").map((m) => {
    const b = getBrief(m.slug, "en");
    const all = [...b.topics, ...b.minor];
    return {
      slug: m.slug,
      date: m.date,
      edition: m.edition,
      topics: all.length,
      news: all.filter((t) => t.is_new).length,
    };
  });
  return <ArchiveList rows={rows} locale="en" />;
}
