#!/usr/bin/env python3
"""공개 텔레그램 채널의 밈코 CA 언급 색인기 (소란 밈코 탭용).

방송 채널(broadcast channel)만 대상으로, 공개 웹 프리뷰(t.me/s/<채널>)를 긁어
메시지별 컨트랙트 주소(CA) 언급을 뽑아 sqlite에 색인한다. 텔레그램 계정·세션을
쓰지 않으므로 digest.py 사이클과 세션 충돌이 없다. LLM 호출도 없다.

핵심 산출물은 "채널별 최초 언급 시각": 어떤 토큰을 어느 채널이 몇 시에 처음 외쳤는가.

    # 최신분 색인
    ./mention_index.py --channel <채널>

    # 과거 전체 백필 (페이지당 20건, 20페이지 = 약 400건)
    ./mention_index.py --channel <채널> --backfill --pages 20

    # 여러 채널
    ./mention_index.py --channel <채널1> --channel <채널2>

    # 최초 언급 리포트 / 사이트용 JSON
    ./mention_index.py --report
    ./mention_index.py --export site/data/mentions.json

주의: 대상은 반드시 공개 방송 채널. 그룹(채팅방)은 귀속이 개인 단위라 제외한다.
"""

import argparse
import html
import json
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
DB_PATH = HERE / "mentions.db"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"

DEFAULT_CHANNELS: list = []  # 공개 저장소에는 채널 목록을 두지 않는다. --channel 로 넘길 것

# EVM 주소는 본문·링크 어디서 나와도 유효 (대소문자 무관)
RE_EVM = re.compile(r"0x[0-9a-fA-F]{40}")
# 솔라나 base58은 대소문자를 구분한다. URL 경로는 소문자화되는 경우가 있어
# 본문 텍스트에서만 뽑는다 (실측: 링크에서 뽑은 주소는 전부 소문자라 죽은 주소)
RE_SOL = re.compile(r"\b[1-9A-HJ-NP-Za-km-z]{32,44}\b")
RE_TICKER = re.compile(r"\$([A-Za-z][A-Za-z0-9]{1,14})\b")

# 티커 오탐 방지: 금액·일반 단어로 자주 쓰이는 것
TICKER_STOP = {
    "usd", "usdt", "usdc", "eth", "btc", "sol", "bnb", "k", "m", "b",
}

DEX_TOKEN = "https://api.dexscreener.com/latest/dex/tokens/{}"
DEX_SEARCH = "https://api.dexscreener.com/latest/dex/search?q={}"


# ---------------------------------------------------------------- 저장소

SCHEMA = """
CREATE TABLE IF NOT EXISTS messages (
    channel   TEXT NOT NULL,
    msg_id    INTEGER NOT NULL,
    ts        TEXT,
    text      TEXT,
    links     TEXT,
    PRIMARY KEY (channel, msg_id)
);
CREATE TABLE IF NOT EXISTS addr_cache (
    addr        TEXT PRIMARY KEY,   -- 조회에 쓴 원본 문자열
    status      TEXT NOT NULL,      -- token | pair | none
    chain       TEXT,
    token_addr  TEXT,
    symbol      TEXT,
    name        TEXT,
    pair_addr   TEXT,
    liq_usd     REAL,
    checked_at  INTEGER
);
CREATE TABLE IF NOT EXISTS mentions (
    channel    TEXT NOT NULL,
    msg_id     INTEGER NOT NULL,
    ts         TEXT,
    chain      TEXT NOT NULL,
    token_addr TEXT NOT NULL,
    symbol     TEXT,
    via        TEXT,               -- ca | link | ticker
    PRIMARY KEY (channel, msg_id, chain, token_addr)
);
CREATE INDEX IF NOT EXISTS idx_mentions_token ON mentions(chain, token_addr, ts);
"""


def db_open():
    con = sqlite3.connect(DB_PATH)
    con.executescript(SCHEMA)
    return con


# ---------------------------------------------------------------- 수집

def fetch(url: str, tries: int = 3) -> str:
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=20) as r:
                return r.read().decode("utf-8", "ignore")
        except urllib.error.HTTPError as e:
            if e.code == 429:
                time.sleep(3 * (i + 1))
                continue
            raise
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2)
    return ""


def parse_page(page_html: str):
    """t.me/s/ 프리뷰 HTML에서 메시지 단위로 분해."""
    out = []
    for block in re.split(r'(?=<div class="tgme_widget_message[ "])', page_html):
        m = re.search(r'data-post="([^"]+)/(\d+)"', block)
        if not m:
            continue
        tm = re.search(r'datetime="([^"]+)"', block)
        body = re.search(
            r'<div class="tgme_widget_message_text[^"]*"[^>]*>(.*?)</div>', block, re.S
        )
        text = ""
        if body:
            text = re.sub(r"<br\s*/?>", "\n", body.group(1))
            text = re.sub(r"<[^>]+>", "", text)
            text = html.unescape(text).strip()
        links = [html.unescape(u) for u in re.findall(r'href="([^"]+)"', block)]
        links = [u for u in links if "t.me" not in u]
        out.append(
            {
                "channel": m.group(1),
                "msg_id": int(m.group(2)),
                "ts": tm.group(1) if tm else None,
                "text": text,
                "links": links,
            }
        )
    return out


def scrape(con, channel: str, pages: int, backfill: bool, verbose=True):
    """최신 페이지부터 과거로 페이징. backfill이 아니면 이미 아는 구간에 닿으면 멈춘다."""
    known = {
        r[0]
        for r in con.execute("SELECT msg_id FROM messages WHERE channel=?", (channel,))
    }
    before = None
    new = 0
    for page in range(pages):
        url = f"https://t.me/s/{channel}"
        if before:
            url += f"?before={before}"
        try:
            msgs = parse_page(fetch(url))
        except Exception as e:
            print(f"  [{channel}] 페이지 실패: {e}", file=sys.stderr)
            break
        if not msgs:
            break
        ids = [m["msg_id"] for m in msgs]
        fresh = [m for m in msgs if m["msg_id"] not in known]
        con.executemany(
            "INSERT OR REPLACE INTO messages(channel,msg_id,ts,text,links) VALUES(?,?,?,?,?)",
            [
                (m["channel"], m["msg_id"], m["ts"], m["text"], json.dumps(m["links"]))
                for m in msgs
            ],
        )
        con.commit()
        new += len(fresh)
        if verbose:
            print(
                f"  [{channel}] p{page + 1} id {min(ids)}~{max(ids)} 신규 {len(fresh)}/{len(msgs)}",
                file=sys.stderr,
            )
        if not backfill and not fresh:
            break
        before = min(ids)
        time.sleep(0.5)
    return new


# ---------------------------------------------------------------- 해석

def resolve(con, addr: str, sleep=0.3):
    """주소 하나를 Dexscreener로 해석. 토큰 조회 성공만 채택하고, 실패하면
    pair 주소일 수 있으니 search로 원 토큰을 복구한다. 결과는 캐시."""
    row = con.execute("SELECT * FROM addr_cache WHERE addr=?", (addr,)).fetchone()
    if row:
        cols = [c[0] for c in con.execute("SELECT * FROM addr_cache LIMIT 0").description]
        return dict(zip(cols, row))

    def save(status, p=None, via=None):
        rec = {
            "addr": addr,
            "status": status,
            "chain": p["chainId"] if p else None,
            "token_addr": p["baseToken"]["address"] if p else None,
            "symbol": p["baseToken"]["symbol"] if p else None,
            "name": p["baseToken"].get("name") if p else None,
            "pair_addr": p["pairAddress"] if p else None,
            "liq_usd": (p.get("liquidity") or {}).get("usd") if p else None,
            "checked_at": int(time.time()),
        }
        con.execute(
            "INSERT OR REPLACE INTO addr_cache VALUES(:addr,:status,:chain,:token_addr,"
            ":symbol,:name,:pair_addr,:liq_usd,:checked_at)",
            rec,
        )
        con.commit()
        return rec

    def best(pairs):
        return max(pairs, key=lambda x: (x.get("liquidity") or {}).get("usd") or 0)

    def api(url):
        try:
            return json.loads(fetch(url))
        except Exception:
            return {}

    d = api(DEX_TOKEN.format(addr))
    time.sleep(sleep)
    pairs = d.get("pairs") or []
    if pairs:
        return save("token", best(pairs))

    d = api(DEX_SEARCH.format(addr))
    time.sleep(sleep)
    pairs = d.get("pairs") or []
    # search는 유사 심볼까지 긁어오므로, 주소가 실제로 일치하는 것만 인정
    lo = addr.lower()
    hit = [
        p
        for p in pairs
        if p.get("pairAddress", "").lower() == lo
        or p["baseToken"]["address"].lower() == lo
    ]
    if hit:
        return save("pair", best(hit))
    return save("none")


def candidates(text: str, links: list):
    """메시지에서 주소 후보 추출. EVM은 본문+링크, 솔라나는 본문만."""
    blob = text + " " + " ".join(links)
    out = []
    for a in dict.fromkeys(RE_EVM.findall(blob)):
        out.append((a, "ca" if a in text else "link"))
    for a in dict.fromkeys(RE_SOL.findall(text)):
        if a.startswith("0x") or a.isdigit():
            continue
        # 전부 소문자인 base58은 URL에서 흘러온 죽은 주소일 가능성이 높다
        if a.islower():
            continue
        out.append((a, "ca"))
    return out


def index(con, channels, sleep=0.3):
    """messages 테이블을 훑어 mentions 채우기. 이미 처리한 메시지는 건너뛴다."""
    added = 0
    q = """SELECT m.channel, m.msg_id, m.ts, m.text, m.links FROM messages m
           WHERE m.channel IN (%s)
             AND NOT EXISTS (SELECT 1 FROM mentions x
                             WHERE x.channel=m.channel AND x.msg_id=m.msg_id)
           ORDER BY m.msg_id""" % ",".join("?" * len(channels))
    rows = con.execute(q, channels).fetchall()
    print(f"해석 대상 메시지 {len(rows)}건", file=sys.stderr)
    for ch, mid, ts, text, links in rows:
        for addr, via in candidates(text or "", json.loads(links or "[]")):
            r = resolve(con, addr, sleep=sleep)
            if r["status"] == "none" or not r["token_addr"]:
                continue
            con.execute(
                "INSERT OR IGNORE INTO mentions VALUES(?,?,?,?,?,?,?)",
                (ch, mid, ts, r["chain"], r["token_addr"], r["symbol"], via),
            )
            added += 1
        con.commit()
    return added


def link_tickers(con, channels):
    """CA 없이 티커만 나온 메시지를, 같은 채널에서 이미 확인된 심볼 매핑으로 연결.

    채널 안에 전례가 없는 티커는 건드리지 않는다 (동명 토큰 오탐 방지)."""
    added = 0
    for ch in channels:
        # 이 채널에서 CA로 확인된 심볼 매핑 (심볼당 유동성 최대 토큰 하나)
        smap = {}
        q = """SELECT m.symbol, m.chain, m.token_addr, MAX(c.liq_usd)
               FROM mentions m JOIN addr_cache c ON c.token_addr=m.token_addr
               WHERE m.channel=? AND m.via IN ('ca','link') AND m.symbol IS NOT NULL
               GROUP BY UPPER(m.symbol)"""
        for sym, chain, addr, _ in con.execute(q, (ch,)):
            smap[sym.upper()] = (chain, addr, sym)
        if not smap:
            continue
        rows = con.execute(
            "SELECT msg_id, ts, text FROM messages WHERE channel=? ORDER BY msg_id", (ch,)
        ).fetchall()
        for mid, ts, text in rows:
            for t in dict.fromkeys(RE_TICKER.findall(text or "")):
                if t.lower() in TICKER_STOP:
                    continue
                hit = smap.get(t.upper())
                if not hit:
                    continue
                chain, addr, sym = hit
                cur = con.execute(
                    "INSERT OR IGNORE INTO mentions VALUES(?,?,?,?,?,?,'ticker')",
                    (ch, mid, ts, chain, addr, sym),
                )
                added += cur.rowcount
        con.commit()
    return added


# ---------------------------------------------------------------- 출력

def first_mentions(con, channels=None):
    """토큰별·채널별 최초 언급. 핑 하나가 여기 한 행에 대응한다."""
    where = ""
    args = []
    if channels:
        where = "WHERE channel IN (%s)" % ",".join("?" * len(channels))
        args = list(channels)
    q = f"""SELECT chain, token_addr, symbol, channel, MIN(ts) AS first_ts,
                   MIN(msg_id) AS first_msg, COUNT(*) AS n,
                   MIN(CASE WHEN via IN ('ca','link') THEN ts END) AS first_ca_ts
            FROM mentions {where}
            GROUP BY chain, token_addr, channel
            ORDER BY first_ts DESC"""
    cols = ["chain", "token_addr", "symbol", "channel", "first_ts", "first_msg", "n", "first_ca_ts"]
    return [dict(zip(cols, r)) for r in con.execute(q, args)]


def report(con, channels):
    rows = first_mentions(con, channels)
    print(f"\n최초 언급 {len(rows)}건\n")
    print(f"{'최초 언급(UTC)':<18} {'체인':<10} {'심볼':<12} {'횟수':>4}  {'채널':<20} 링크")
    for r in rows:
        ts = (r["first_ts"] or "")[:16].replace("T", " ")
        link = f"https://t.me/{r['channel']}/{r['first_msg']}"
        print(
            f"{ts:<18} {r['chain'] or '':<10} {(r['symbol'] or '?'):<12} {r['n']:>4}  "
            f"{r['channel']:<20} {link}"
        )


def export(con, channels, path: Path):
    rows = first_mentions(con, channels)
    meta = {}
    for r in rows:
        c = con.execute(
            "SELECT chain,token_addr,symbol,name,pair_addr,liq_usd FROM addr_cache "
            "WHERE token_addr=? AND status='token' LIMIT 1",
            (r["token_addr"],),
        ).fetchone()
        if c:
            meta[r["token_addr"]] = {
                "chain": c[0], "address": c[1], "symbol": c[2],
                "name": c[3], "pair": c[4], "liq_usd": c[5],
            }
        r["permalink"] = f"https://t.me/{r['channel']}/{r['first_msg']}"
    out = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "channels": channels,
        "tokens": meta,
        "first_mentions": rows,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"저장: {path} (토큰 {len(meta)} / 최초언급 {len(rows)})", file=sys.stderr)


# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--channel", action="append", default=None, help="공개 채널 username (반복 가능)")
    ap.add_argument("--pages", type=int, default=3, help="긁을 페이지 수 (페이지당 20건)")
    ap.add_argument("--backfill", action="store_true", help="아는 구간에 닿아도 계속 과거로")
    ap.add_argument("--no-scrape", action="store_true", help="수집 건너뛰고 색인·출력만")
    ap.add_argument("--sleep", type=float, default=0.3, help="Dexscreener 호출 간격(초)")
    ap.add_argument("--report", action="store_true")
    ap.add_argument("--export", type=str, default=None)
    a = ap.parse_args()

    channels = a.channel or DEFAULT_CHANNELS
    if not channels and not a.no_scrape:
        sys.exit("--channel <공개 채널 username> 을 하나 이상 넘기세요")
    con = db_open()

    if not a.no_scrape:
        print(f"수집: {', '.join(channels)} (최대 {a.pages}p)", file=sys.stderr)
        for ch in channels:
            n = scrape(con, ch, a.pages, a.backfill)
            print(f"  [{ch}] 신규 메시지 {n}건", file=sys.stderr)

    n = index(con, channels, sleep=a.sleep)
    t = link_tickers(con, channels)
    print(f"언급 색인: CA {n}건 + 티커연결 {t}건", file=sys.stderr)

    if a.export:
        export(con, channels, Path(a.export))
    if a.report or not a.export:
        report(con, channels)


if __name__ == "__main__":
    main()
