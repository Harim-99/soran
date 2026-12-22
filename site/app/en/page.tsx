import type { Metadata } from "next";
import BriefView from "@/components/BriefView";
import { latestBrief } from "@/lib/briefs";
import { SITE } from "@/site.config";

export const metadata: Metadata = {
  title: SITE.titleEn,
  description: SITE.descriptionEn,
  openGraph: {
    title: SITE.titleEn,
    description: SITE.descriptionEn,
    locale: "en_US",
    images: [{ url: "/og.png", width: 1200, height: 630 }],
  },
  twitter: { title: SITE.titleEn, description: SITE.descriptionEn },
};

export default function HomeEn() {
  const brief = latestBrief("en");
  if (!brief) {
    return (
      <main className="container">
        <section className="archive-hero">
          <h1>No English edition yet</h1>
          <p>The English brief is published alongside the next Korean edition.</p>
        </section>
      </main>
    );
  }
  return <BriefView brief={brief} locale="en" />;
}
