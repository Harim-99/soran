#!/usr/bin/env python3
"""topics_full/의 최신 맵 결과를 퍼블릭 사이트 데이터로 변환.

- 방 이름 제거(개수만), heat 낮은 주제는 minor로 분리
- 직전 브리핑과 키워드 비교로 is_new 판정
- site/data/briefs/YYYY-MM-DD.json 생성 (LLM 호출 없음, 비용 0)

    .venv/bin/python publish.py            # 최신 topics_full 사용
    .venv/bin/python publish.py --date 2026-07-15   # 날짜 지정(파일명용)
"""

import argparse
import json
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).parent
TOPICS_DIR = HERE / "topics_full"
BRIEFS_DIR = HERE / "site" / "data" / "briefs"
BRIEFS_EN_DIR = HERE / "site" / "data" / "briefs-en"

MIN_HEAT_MAIN = 4   # 이 이상이면 메인 카드
MIN_HEAT_KEEP = 2   # 미만이면 아예 버림 (쉴링·소음 컷)

# 참조 링크 화이트리스트: 여기 속한 도메인만 사이트에 노출 (쉴링·피싱 링크 차단)
TRUSTED_DOMAINS = {
    # 소셜·커뮤니티
    "x.com", "twitter.com", "medium.com", "mirror.xyz", "substack.com", "github.com",
    # 뉴스
    "coindesk.com", "cointelegraph.com", "theblock.co", "blockworks.co", "decrypt.co",
    "bloomberg.com", "reuters.com", "wsj.com", "ft.com", "cnbc.com",
    "news.naver.com", "n.news.naver.com", "hankyung.com", "mk.co.kr", "sedaily.com",
    "coinness.com", "bloomingbit.io",
    # 데이터·공식
    "dexscreener.com", "dextools.io", "coingecko.com", "coinmarketcap.com",
    "defillama.com", "dune.com", "etherscan.io", "solscan.io",
    "binance.com", "upbit.com", "bithumb.com", "coinbase.com",
    "polymarket.com", "hyperliquid.xyz", "app.hyperliquid.xyz",
}


def trusted_link(url: str) -> bool:
    m = re.match(r"https?://([^/]+)", url)
    if not m:
        return False
    hostname = m.group(1).lower().split(":")[0]
    return any(hostname == d or hostname.endswith("." + d) for d in TRUSTED_DOMAINS)


# 맵 모델이 반복하는 한글 표기 오류 교정 사전 (발견될 때마다 추가)
TYPO_FIX = {
    "소라나": "솔라나",
    "이서리움": "이더리움",
    "바이넨스": "바이낸스",
}


def fix_typos(text: str) -> str:
    for wrong, right in TYPO_FIX.items():
        text = text.replace(wrong, right)
    return text


def latest_topics_file() -> Path:
    files = sorted(TOPICS_DIR.glob("topics_*.json"))
    if not files:
        sys.exit("topics_full/ 에 맵 결과가 없습니다. report.py 또는 digest.py를 먼저 실행하세요.")
    return files[-1]


def prev_keywords(self_slug: str) -> set:
    """직전 브리핑의 키워드 집합 (is_new 판정용). 자기 자신(재발행)은 제외하고
    가장 최근에 저장된 다른 브리핑과 비교한다. generated_at 기준 최신 파일 선택."""
    cands = []
    for f in BRIEFS_DIR.glob("*.json"):
        if f.stem == self_slug:
            continue
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
            cands.append((d.get("generated_at", ""), d))
        except Exception:
            continue
    if not cands:
        return set()
    cands.sort(key=lambda x: x[0])
    prev = cands[-1][1]
    kws = set()
    for t in prev.get("topics", []) + prev.get("minor", []):
        kws.update(k.lower() for k in t.get("keywords", []))
    return kws


def _llm(prompt: str) -> str:
    """claude CLI가 있으면 CLI(구독), 없으면 Anthropic API(Haiku)로 텍스트 생성."""
    import shutil
    if shutil.which("claude"):
        r = subprocess.run(
            ["claude", "-p", "--model", "haiku"],
            input=prompt.encode(), capture_output=True, timeout=300,
        )
        return r.stdout.decode()
    import anthropic
    resp = anthropic.Anthropic().messages.create(
        model="claude-haiku-4-5",
        max_tokens=8000,
        messages=[{"role": "user", "content": prompt}],
    )
    return "".join(b.text for b in resp.content if b.type == "text")


def koreanize_titles(items: list):
    """한글이 전혀 없는 영문 제목을 claude CLI로 한국어화 (맵 모델이 규칙을 어긴 경우 안전망)."""
    bad = [t for t in items if not re.search(r"[가-힣]", t["topic"])]
    if not bad:
        return
    prompt = (
        "다음 뉴스 헤드라인들을 자연스러운 한국어로 바꿔라. 티커·프로토콜·인명 같은 "
        "고유명사는 원문 유지, em대시(—) 금지. 번역투·음차 금지: escalation을 "
        "'에스컬레이션'이 아니라 '긴장 고조'로 옮기는 식으로, 한국 트레이더가 쓰는 "
        "자연스러운 표현을 써라. 다른 말 없이 JSON 문자열 배열로만 답하라:\n"
        + json.dumps([t["topic"] for t in bad], ensure_ascii=False)
    )
    try:
        out = _llm(prompt)
        arr = json.loads(out[out.find("[") : out.rfind("]") + 1])
        if len(arr) == len(bad):
            for t, new in zip(bad, arr):
                print(f"  제목 한국어화: {t['topic'][:40]} → {new[:40]}")
                t["topic"] = str(new)
    except Exception as e:
        print(f"  [warn] 제목 한국어화 실패, 원문 유지: {e}", file=sys.stderr)


def translate_en(brief: dict):
    """브리핑 전체를 영어로 번역한 사본 생성 (claude CLI). 실패 시 None."""
    items = brief["topics"] + brief["minor"]
    if not items:
        return None
    payload = [
        {"topic": t["topic"], "summary": t["summary"], "angle": t["angle"], "keywords": t.get("keywords", [])}
        for t in items
    ]
    prompt = (
        "Translate these Korean crypto/stock market briefing items into natural, concise English "
        "written for crypto traders. Keep tickers, protocol names, and proper nouns as-is. "
        "Also translate each item's keywords into the English terms traders actually use "
        "(비트코인→Bitcoin, 공포탐욕지수→Fear & Greed, SK하이닉스→SK Hynix, 삼성전자→Samsung Electronics, "
        "김프→kimchi premium; $TICKER and already-English keywords stay unchanged). "
        "No em dashes. Return ONLY a JSON array of objects with keys topic, summary, angle, keywords, "
        "in the same order and of the same length:\n"
        + json.dumps(payload, ensure_ascii=False)
    )
    out = _llm(prompt)
    arr = json.loads(out[out.find("[") : out.rfind("]") + 1])
    if len(arr) != len(items):
        return None
    en = json.loads(json.dumps(brief))  # deep copy
    for t, tr in zip(en["topics"] + en["minor"], arr):
        t["topic"] = str(tr.get("topic", t["topic"]))
        t["summary"] = str(tr.get("summary", t["summary"]))
        t["angle"] = str(tr.get("angle", t["angle"]))
        kws = tr.get("keywords")
        if isinstance(kws, list) and kws:
            t["keywords"] = [str(k) for k in kws]
    return en


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default=datetime.now().strftime("%Y-%m-%d"))
    ap.add_argument("--hours", type=int, default=24, help="이 브리핑이 커버한 수집 구간")
    args = ap.parse_args()

    src = latest_topics_file()
    raw = json.loads(src.read_text(encoding="utf-8"))

    # 아침/저녁 에디션을 파일명으로 분리 (덮어쓰기 방지, 아카이브에 둘 다 남김)
    now = datetime.now()
    edition = "morning" if now.hour < 12 else "evening"
    slug = f"{args.date}-{'am' if edition == 'morning' else 'pm'}"
    prev_kws = prev_keywords(slug)

    def convert(t: dict) -> dict:
        kws = [k for k in t.get("keywords", []) if k.strip()]
        # 신뢰 도메인만 노출 (t.me·쉴링·피싱 링크는 여기서 걸러짐)
        links = [l for l in t.get("links", []) if trusted_link(l)][:3]
        return {
            "topic": fix_typos(t["topic"]),
            "summary": fix_typos(t["summary"]),
            "detail": fix_typos(t.get("detail", "")),
            "angle": fix_typos(t.get("angle", "")),
            "keywords": kws,
            "links": links,
            "heat": t.get("heat", 1),
            "chat_count": len(t.get("chats", [])),  # 방 이름은 여기서 소멸
            "is_new": not prev_kws or not any(k.lower() in prev_kws for k in kws),
        }

    items = [convert(t) for t in raw if t.get("heat", 1) >= MIN_HEAT_KEEP]
    koreanize_titles(items)
    items.sort(key=lambda x: (-x["heat"], not x["is_new"]))
    brief = {
        "date": args.date,
        "generated_at": now.strftime("%Y-%m-%d %H:%M"),
        "window_hours": args.hours,
        "edition": edition,
        "topics": [t for t in items if t["heat"] >= MIN_HEAT_MAIN],
        "minor": [t for t in items if t["heat"] < MIN_HEAT_MAIN],
    }

    BRIEFS_DIR.mkdir(parents=True, exist_ok=True)
    out = BRIEFS_DIR / f"{slug}.json"
    out.write_text(json.dumps(brief, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"생성: {out}  ({edition})")
    print(f"  메인 {len(brief['topics'])}개 / 기타 {len(brief['minor'])}개 (원본 {len(raw)}개, {src.name})")

    try:
        en = translate_en(brief)
    except Exception as e:
        en = None
        print(f"  [warn] 영어판 번역 실패: {e}", file=sys.stderr)
    if en:
        BRIEFS_EN_DIR.mkdir(parents=True, exist_ok=True)
        (BRIEFS_EN_DIR / f"{slug}.json").write_text(
            json.dumps(en, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"  영어판 생성: briefs-en/{slug}.json")

    print("다음: cd site && npm run build → Cloudflare Pages 배포")


if __name__ == "__main__":
    main()
