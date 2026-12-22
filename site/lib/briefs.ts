import fs from "fs";
import path from "path";

export type Locale = "ko" | "en";
export type Edition = "morning" | "evening";

export type Topic = {
  topic: string;
  summary: string;
  detail?: string;
  angle: string;
  keywords: string[];
  links?: string[];
  heat: number;
  chat_count: number;
  is_new: boolean;
};

export type Brief = {
  date: string;
  generated_at: string;
  window_hours: number;
  edition?: Edition;
  topics: Topic[];
  minor: Topic[];
};

export type BriefMeta = {
  slug: string; // 파일명(확장자 제외). 예: 2026-07-20-pm
  date: string; // 2026-07-20
  edition: Edition;
  generatedAt: string;
};

const dirFor = (locale: Locale) =>
  path.join(process.cwd(), "data", locale === "en" ? "briefs-en" : "briefs");

function editionOf(b: { generated_at?: string; edition?: Edition }): Edition {
  if (b.edition) return b.edition;
  const hh = parseInt(b.generated_at?.split(" ")[1]?.split(":")[0] ?? "9", 10);
  return hh < 12 ? "morning" : "evening";
}

/** 모든 브리핑 메타를 최신순으로. 파일마다 열어 generated_at으로 정렬한다. */
export function allBriefs(locale: Locale = "ko"): BriefMeta[] {
  const dir = dirFor(locale);
  if (!fs.existsSync(dir)) return [];
  const metas = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const slug = f.replace(/\.json$/, "");
      try {
        const b = JSON.parse(fs.readFileSync(path.join(dir, f), "utf-8"));
        return { slug, date: b.date ?? slug.slice(0, 10), edition: editionOf(b), generatedAt: b.generated_at ?? "" };
      } catch {
        return null;
      }
    })
    .filter((m): m is BriefMeta => m !== null);
  return metas.sort((a, b) => (a.generatedAt < b.generatedAt ? 1 : a.generatedAt > b.generatedAt ? -1 : a.slug < b.slug ? 1 : -1));
}

export function allSlugs(locale: Locale = "ko"): string[] {
  return allBriefs(locale).map((m) => m.slug);
}

export function getBrief(slug: string, locale: Locale = "ko"): Brief {
  const b = JSON.parse(fs.readFileSync(path.join(dirFor(locale), `${slug}.json`), "utf-8"));
  b.edition = editionOf(b);
  return b;
}

export function latestBrief(locale: Locale = "ko"): Brief | null {
  const s = allSlugs(locale);
  return s.length ? getBrief(s[0], locale) : null;
}
