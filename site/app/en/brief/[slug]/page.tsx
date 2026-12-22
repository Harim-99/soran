import type { Metadata } from "next";
import BriefView from "@/components/BriefView";
import { allSlugs, getBrief } from "@/lib/briefs";
import { SITE } from "@/site.config";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  return {
    title: `${slug} Brief · SORAN`,
    description: SITE.descriptionEn,
  };
}

export function generateStaticParams() {
  return allSlugs("en").map((slug) => ({ slug }));
}

export default async function BriefPageEn({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <BriefView brief={getBrief(slug, "en")} locale="en" />;
}
