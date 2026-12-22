import Link from "next/link";
import type { Brief, Locale, Topic } from "@/lib/briefs";

const LABELS = {
  ko: {
    top: "핫 이슈",
    also: "그 외 흐름",
    how: "작동 방식",
    mission: "소란은 한국 텔레그램 커뮤니티에 지금 어떤 이야기가 도는지 간략하게 전해드립니다.",
    live: "실시간 인기 키워드",
    soon: "곧 공개",
    livedesc: "15분마다 집계됩니다.",
    fake: ["$HOOD", "김프", "$PONS", "SK하이닉스", "에어드랍", "$YOLO", "펀딩비"],
    steps: [
      ["수집", "수백 개의 한국 크립토·주식 텔레그램 커뮤니티를 하루 두 번 훑습니다."],
      ["분석", "AI가 수만 개의 메시지에서 주제를 추출하고, 흩어진 얘기를 병합하고, 광고와 쉴링을 걸러냅니다."],
      ["발행", "매일 아침·저녁 7시 30분, 한국어와 영어로 발행합니다."],
    ],
  },
  en: {
    top: "what's hot",
    also: "elsewhere",
    how: "how it works",
    mission: "SORAN is a quick digest of what Korean Telegram communities are talking about right now.",
    live: "LIVE TRENDING",
    soon: "coming soon",
    livedesc: "Updated every 15 minutes.",
    fake: ["$HOOD", "kimchi prem", "$PONS", "SK Hynix", "airdrop", "$YOLO", "funding"],
    steps: [
      ["Collect", "Hundreds of Korean crypto and stock trading Telegram communities, swept twice a day."],
      ["Analyze", "AI extracts topics from tens of thousands of messages, merges fragments, and filters out ads and shills."],
      ["Publish", "Twice daily at 7:30 AM and PM KST, in Korean and English."],
    ],
  },
};

function Heat({ heat, en }: { heat: number; en?: boolean }) {
  const h = Math.max(1, Math.min(heat, 5));
  return (
    <span className={`heat h${h}`} title={en ? `Heat ${h}/5` : `활발도 ${h}/5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <i key={i} className={i <= h ? "on" : ""} />
      ))}
    </span>
  );
}

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.slice(0, 30);
  }
}

function RefLinks({ t }: { t: Topic }) {
  const links = (t.links ?? []).filter((l) => l.startsWith("http")).slice(0, 3);
  if (!links.length) return null;
  return (
    <>
      {links.map((l) => (
        <a key={l} href={l} target="_blank" rel="noopener noreferrer" className="ref">
          ↗ {host(l)}
        </a>
      ))}
    </>
  );
}

const HANGUL = /[가-힣]/;

function Foot({ t, en }: { t: Topic; en?: boolean }) {
  const base = en ? "/en" : "";
  // 영어판에선 번역 안 된 한글 키워드는 숨긴다 ($티커·영문만 노출)
  const kws = (en ? t.keywords.filter((k) => !HANGUL.test(k)) : t.keywords).slice(0, 5);
  return (
    <div className="story-foot">
      {kws.map((k) => (
        <Link
          key={k}
          href={`${base}/search/?q=${encodeURIComponent(k)}`}
          className={`kw${k.startsWith("$") ? " cash" : ""}`}
        >
          {k}
        </Link>
      ))}
      <RefLinks t={t} />
    </div>
  );
}

function Story({ t, rank, en }: { t: Topic; rank: number; en?: boolean }) {
  return (
    <article className="story">
      <div className="story-num">{String(rank).padStart(2, "0")}</div>
      <div>
        <div className="story-tags">
          <Heat heat={t.heat} en={en} />
        </div>
        <h2>{t.topic}</h2>
        <p className="story-summary">{t.summary}</p>
        {t.angle && <p className="story-angle">{t.angle}</p>}
        <Foot t={t} en={en} />
      </div>
    </article>
  );
}

function Lead({ t, en }: { t: Topic; en?: boolean }) {
  return (
    <article className="lead">
      <div className="story-tags">
        <span className="lead-label">TOP STORY</span>
        <Heat heat={t.heat} en={en} />
      </div>
      <h1 className="lead-title">{t.topic}</h1>
      <p className="lead-summary">{t.summary}</p>
      {t.angle && <p className="story-angle">{t.angle}</p>}
      <Foot t={t} en={en} />
    </article>
  );
}

export default function BriefView({
  brief,
  locale = "ko",
}: {
  brief: Brief;
  locale?: Locale;
}) {
  const L = LABELS[locale];
  const hour = parseInt(brief.generated_at.split(" ")[1]?.split(":")[0] ?? "9", 10);
  const edition = hour < 12 ? "MORNING EDITION" : "EVENING EDITION";
  const [leadStory, ...restStories] = brief.topics;

  return (
    <>
      {/* 넓은 화면: 오른쪽 리모컨 (왼쪽 MARKETS와 대칭). 좁으면 하단 섹션으로 대체 */}
      <aside className="how-side" aria-label={L.how}>
        <div className="live-teaser">
          <div className="live-head">
            <p className="ms-title">{L.live}</p>
            <span className="live-soon">{L.soon}</span>
          </div>
          <div className="live-stage">
            <div className="live-blur" aria-hidden>
              {L.fake.map((k, i) => (
                <span key={i} className={`live-kw${k.startsWith("$") ? " cash" : ""}`}>
                  {k}
                </span>
              ))}
            </div>
            <div className="live-frost" />
          </div>
          <p className="live-desc">{L.livedesc}</p>
        </div>
        <p className="ms-title">HOW IT WORKS</p>
        {L.steps.map(([title, desc], i) => (
          <div key={title} className="how-side-step">
            <span className="how-num">{String(i + 1).padStart(2, "0")}</span>
            <b>{title}</b>
            <p>{desc}</p>
          </div>
        ))}
      </aside>
      <main className="container">
        <div className="issue-bar">
          <span>
            <b>{brief.date.replaceAll("-", ".")}</b> · <span className="edition">{edition}</span>
          </span>
        </div>
        <p className="motto">{L.mission}</p>

        {leadStory && <Lead t={leadStory} en={locale === "en"} />}

        {restStories.length > 0 && (
          <>
            <h3 className="section-title">
              TOP SIGNALS <small>/ {L.top}</small>
            </h3>
            <div>
              {restStories.map((t, i) => (
                <Story key={t.topic} t={t} rank={i + 2} en={locale === "en"} />
              ))}
            </div>
          </>
        )}

        {brief.minor.length > 0 && (
          <>
            <h3 className="section-title">
              ALSO MOVING <small>/ {L.also}</small>
            </h3>
            <div className="minor-grid">
              {brief.minor.map((t) => (
                <div key={t.topic} className="minor-item">
                  <p className="minor-title">
                    <b>{t.topic}</b>
                  </p>
                  <p className="minor-summary">
                    {t.summary} <RefLinks t={t} />
                  </p>
                </div>
              ))}
            </div>
          </>
        )}

        {/* 좁은 화면 전용 (넓은 화면에선 오른쪽 리모컨이 대신함) */}
        <div className="how-bottom">
          <h3 className="section-title">
            HOW IT WORKS <small>/ {L.how}</small>
          </h3>
          <div className="how-grid">
            {L.steps.map(([title, desc], i) => (
              <div key={title} className="how-step">
                <span className="how-num">{String(i + 1).padStart(2, "0")}</span>
                <b>{title}</b>
                <p>{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </main>
    </>
  );
}
