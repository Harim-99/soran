"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

export type ArchiveRow = {
  slug: string;
  date: string;
  edition: "morning" | "evening";
  topics: number;
  news: number;
};

const WD = {
  ko: ["일", "월", "화", "수", "목", "금", "토"],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
};

function weekday(date: string, locale: "ko" | "en"): string {
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) return "";
  return WD[locale][new Date(y, m - 1, d).getDay()];
}

const T = {
  ko: {
    hero: "지난 브리핑",
    sub: "아침·저녁으로 발행한 브리핑 모음",
    filter: "날짜로 거르기 (예: 2026-07)",
    ed: { morning: "조간", evening: "석간" },
    stat: (t: number, n: number) => `주제 ${t}개 · NEW ${n}개`,
    none: "해당 날짜의 브리핑이 없습니다.",
  },
  en: {
    hero: "Archive",
    sub: "Every morning and evening brief",
    filter: "Filter by date (e.g. 2026-07)",
    ed: { morning: "AM", evening: "PM" },
    stat: (t: number, n: number) => `${t} topics · ${n} new`,
    none: "No briefs for that date.",
  },
};

export default function ArchiveList({
  rows,
  locale = "ko",
}: {
  rows: ArchiveRow[];
  locale?: "ko" | "en";
}) {
  const L = T[locale];
  const base = locale === "en" ? "/en" : "";
  const [f, setF] = useState("");

  const shown = useMemo(() => {
    const q = f.trim();
    if (!q) return rows;
    return rows.filter((r) => r.date.includes(q));
  }, [f, rows]);

  return (
    <main className="container">
      <section className="archive-hero">
        <h1>{L.hero}</h1>
        <p>{L.sub}</p>
      </section>
      {rows.length > 6 && (
        <input
          className="search-box archive-filter"
          value={f}
          onChange={(e) => setF(e.target.value)}
          placeholder={L.filter}
        />
      )}
      <div style={{ marginTop: 16 }}>
        {shown.length === 0 ? (
          <p className="search-empty">{L.none}</p>
        ) : (
          shown.map((r) => (
            <Link key={r.slug} href={`${base}/brief/${r.slug}/`} className="archive-item">
              <b>
                {r.date.replaceAll("-", ".")}
                <span className="archive-wd">({weekday(r.date, locale)})</span>
                <span className={`ed-badge ed-${r.edition}`}>{L.ed[r.edition]}</span>
              </b>
              <span>{L.stat(r.topics, r.news)}</span>
            </Link>
          ))
        )}
      </div>
    </main>
  );
}
