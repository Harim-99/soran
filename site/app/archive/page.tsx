import ArchiveList, { type ArchiveRow } from "@/components/ArchiveList";
import { allBriefs, getBrief } from "@/lib/briefs";

export default function Archive() {
  const rows: ArchiveRow[] = allBriefs().map((m) => {
    const b = getBrief(m.slug);
    const all = [...b.topics, ...b.minor];
    return {
      slug: m.slug,
      date: m.date,
      edition: m.edition,
      topics: all.length,
      news: all.filter((t) => t.is_new).length,
    };
  });
  return <ArchiveList rows={rows} locale="ko" />;
}
