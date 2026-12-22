import BriefView from "@/components/BriefView";
import { allSlugs, getBrief } from "@/lib/briefs";

export function generateStaticParams() {
  return allSlugs().map((slug) => ({ slug }));
}

export default async function BriefPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <BriefView brief={getBrief(slug)} />;
}
