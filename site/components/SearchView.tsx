"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

type Entry = {
  slug: string;
  locale: "ko" | "en";
  date: string;
  edition: "morning" | "evening";
  topic: string;
  summary: string;
  keywords: string[];
  heat: number;
};

const T = {
  ko: {
    title: "검색",
    ph: "키워드·티커·주제 검색 (예: $HOOD, 김프, 상장)",
    empty: "검색어를 입력하거나 키워드를 눌러보세요.",
    none: "결과가 없습니다.",
    hits: (n: number) => `${n}건`,
    ed: { morning: "조간", evening: "석간" },
  },
  en: {
    title: "Search",
    ph: "Search keyword, ticker, or topic (e.g. $HOOD, listing)",
    empty: "Type a query or tap a keyword.",
    none: "No results.",
    hits: (n: number) => `${n} results`,
    ed: { morning: "AM", evening: "PM" },
  },
};

export default function SearchView({ locale = "ko" }: { locale?: "ko" | "en" }) {
  const L = T[locale];
  const [all, setAll] = useState<Entry[]>([]);
  const [q, setQ] = useState("");

  useEffect(() => {
    // URL ?q= 초기값
    const p = new URLSearchParams(window.location.search).get("q");
    if (p) setQ(p);
    fetch("/search-index.json")
      .then((r) => r.json())
      .then((d: Entry[]) => setAll(d.filter((e) => e.locale === locale)))
      .catch(() => {});
  }, [locale]);

  const results = useMemo(() => {
    const query = q.trim().toLowerCase();
    if (!query) return [];
    return all
      .filter((e) => {
        const hay = (e.topic + " " + e.summary + " " + e.keywords.join(" ")).toLowerCase();
        return hay.includes(query);
      })
      .slice(0, 60);
  }, [q, all]);

  const base = locale === "en" ? "/en" : "";

  return (
    <main className="container">
      <section className="archive-hero">
        <h1>{L.title}</h1>
      </section>
      <input
        className="search-box"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={L.ph}
        autoFocus
      />
      {q.trim() === "" ? (
        <p className="search-empty">{L.empty}</p>
      ) : results.length === 0 ? (
        <p className="search-empty">{L.none}</p>
      ) : (
        <>
          <p className="search-count">{L.hits(results.length)}</p>
          <div>
            {results.map((e, i) => (
              <Link key={i} href={`${base}/brief/${e.slug}/`} className="search-hit">
                <div className="search-hit-meta">
                  {e.date.replaceAll("-", ".")} · {L.ed[e.edition]}
                </div>
                <div className="search-hit-topic">{e.topic}</div>
                <p className="search-hit-summary">{e.summary}</p>
              </Link>
            ))}
          </div>
        </>
      )}
    </main>
  );
}
