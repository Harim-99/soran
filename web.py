#!/usr/bin/env python3
"""실시간 핫 키워드 대시보드 (AI 비용 없음, 순수 통계).

messages.db에서 최근 N시간 키워드 언급량을 지난 7일 평균과 비교해
급상승(burst) 키워드를 웹으로 보여준다.

    .venv/bin/python web.py --port 8899
    → http://localhost:8899  (60초 자동 갱신, 1h/6h/24h 창 선택)
"""

import argparse
import json
import re
import sqlite3
import time
from collections import Counter
from html import escape as html_escape
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

HERE = Path(__file__).parent
DB = HERE / "messages.db"

# 캐시태그 / 대문자 티커 / 한글 단어 / 영단어
TOKEN_RE = re.compile(r"\$[A-Za-z]{2,10}|[A-Z]{2,8}|[가-힣]{2,10}|[a-zA-Z]{3,15}")

STOP = set(
    """그리고 그래서 근데 그냥 진짜 지금 오늘 내일 어제 저도 저는 우리 이거 그거 저거
    하는 하면 해서 하고 해요 합니다 했는데 있는 없는 같은 같아요 사람 다들 혹시 그럼
    이제 다시 계속 한번 정도 얘기 생각 때문 무슨 어떤 어디 여기 저기 그게 이게 뭔가
    아니 맞아 감사 안녕 형님 님들 여러분 채널 그룹 방장 공지
    the and for you this that with have from are was not but all can what when where
    will your just like about more than then them they been out get one now how new""".split()
)


def tokens(text: str):
    for t in TOKEN_RE.findall(text):
        low = t.lower()
        if low in STOP:
            continue
        yield t if t.startswith("$") else low


def hot_keywords(window_h: int = 6, baseline_d: int = 7, top: int = 30):
    con = sqlite3.connect(DB)
    try:
        con.execute("SELECT 1 FROM messages LIMIT 1")
    except sqlite3.OperationalError:
        return []  # DB가 아직 없거나 비어 있음 (collector 미가동)
    now = time.time()

    recent = Counter()
    for (text,) in con.execute(
        "SELECT text FROM messages WHERE ts >= ?", (now - window_h * 3600,)
    ):
        recent.update(set(tokens(text)))  # 메시지당 1회만 집계 (도배 방지)

    base = Counter()
    for (text,) in con.execute(
        "SELECT text FROM messages WHERE ts >= ? AND ts < ?",
        (now - baseline_d * 86400, now - window_h * 3600),
    ):
        base.update(set(tokens(text)))

    n_windows = max(baseline_d * 24 / window_h - 1, 1)
    out = []
    for kw, cnt in recent.items():
        if cnt < 5:
            continue
        expected = base[kw] / n_windows  # 같은 길이 창의 평균 언급량
        burst = (cnt + 1) / (expected + 1)
        if burst < 2:
            continue
        row = con.execute(
            "SELECT chat, text FROM messages WHERE ts >= ? AND text LIKE ? ORDER BY ts DESC LIMIT 1",
            (now - window_h * 3600, f"%{kw}%"),
        ).fetchone()
        out.append({
            "keyword": kw,
            "count": cnt,
            "burst": round(burst, 1),
            "chat": row[0] if row else "",
            "example": (row[1][:120] if row else ""),
        })
    out.sort(key=lambda x: x["burst"] * x["count"], reverse=True)
    return out[:top]


def tracked_rooms(hours: int = 24):
    """최근 N시간 방별 메시지 수 (트래킹 현황)."""
    con = sqlite3.connect(DB)
    try:
        rows = con.execute(
            "SELECT chat, COUNT(*) c FROM messages WHERE ts >= ? GROUP BY chat ORDER BY c DESC",
            (time.time() - hours * 3600,),
        ).fetchall()
    except sqlite3.OperationalError:
        return []
    return [{"chat": r[0], "count": r[1]} for r in rows]


PAGE = """<!doctype html><html lang="ko"><head><meta charset="utf-8">
<title>TG Hot Keywords</title>
<style>
body{background:#111;color:#ddd;font-family:-apple-system,sans-serif;max-width:1280px;margin:24px auto;padding:0 16px}
h1{font-size:20px} button{background:#222;color:#ddd;border:1px solid #444;padding:6px 14px;margin-right:6px;cursor:pointer;border-radius:6px}
button.on{background:#2d5;color:#111;font-weight:700}
.layout{display:grid;grid-template-columns:280px 1fr;gap:28px;align-items:start}
@media(max-width:900px){.layout{grid-template-columns:1fr}}
aside{background:#161a1f;border:1px solid #262c33;border-radius:12px;padding:14px 16px;position:sticky;top:16px;max-height:calc(100vh - 40px);overflow-y:auto}
aside h2{font-size:13px;color:#888;letter-spacing:.06em;margin-bottom:10px}
aside h2 b{color:#2d5}
.room{display:flex;justify-content:space-between;gap:8px;padding:5px 0;border-bottom:1px solid #1e242b;font-size:12.5px}
.room span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.room i{font-style:normal;color:#666;flex-shrink:0;font-family:Menlo,monospace;font-size:11.5px}
.room.quiet span{color:#555}
table{width:100%;border-collapse:collapse;margin-top:16px;font-size:14px}
th,td{padding:8px 10px;border-bottom:1px solid #2a2a2a;text-align:left;vertical-align:top}
.kw{font-weight:700;color:#5f5} .burst{color:#fa5} .ex{color:#888;font-size:12px}
#meta{color:#666;font-size:12px;margin-top:8px}
</style></head><body>
<h1>텔레그램 핫 키워드 <a href="/report" style="font-size:13px;color:#5af;margin-left:12px">최신 리포트 →</a></h1>
<div class="layout">
<aside>
  <h2>트래킹 중인 방 <b id="roomN"></b></h2>
  <div id="rooms"></div>
</aside>
<section>
<div>
<button data-h="1">1시간</button><button data-h="6" class="on">6시간</button><button data-h="24">24시간</button>
</div>
<table><thead><tr><th>키워드</th><th>언급</th><th>급상승</th><th>최근 예시</th></tr></thead>
<tbody id="rows"></tbody></table>
<div id="meta"></div>
</section>
</div>
<script>
let H=6;
async function load(){
  const r=await fetch('/api/hot?h='+H); const data=await r.json();
  document.getElementById('rows').innerHTML=data.map(d=>
    `<tr><td class="kw">${d.keyword}</td><td>${d.count}</td><td class="burst">x${d.burst}</td>
     <td><div>${d.chat}</div><div class="ex">${d.example.replace(/</g,'&lt;')}</div></td></tr>`).join('')
     || '<tr><td colspan=4>급상승 키워드 없음 (수집량이 쌓여야 baseline이 생깁니다)</td></tr>';
  document.getElementById('meta').textContent='창: 최근 '+H+'시간 vs 지난 7일 평균 · '+new Date().toLocaleTimeString()+' 갱신';
}
async function loadRooms(){
  const r=await fetch('/api/rooms'); const data=await r.json();
  document.getElementById('roomN').textContent=data.length+'개';
  document.getElementById('rooms').innerHTML=data.map(d=>
    `<div class="room${d.count<5?' quiet':''}"><span title="${d.chat}">${d.chat}</span><i>${d.count}</i></div>`).join('')
    || '<div class="room"><span>수집된 방 없음 (collector 확인)</span></div>';
}
document.querySelectorAll('button').forEach(b=>b.onclick=()=>{
  H=+b.dataset.h; document.querySelectorAll('button').forEach(x=>x.classList.remove('on'));
  b.classList.add('on'); load();
});
load(); loadRooms(); setInterval(load, 60000); setInterval(loadRooms, 300000);
</script></body></html>"""


def report_page() -> str:
    """가장 최근 report_*.md를 간단한 HTML로 렌더."""
    files = sorted(HERE.glob("report_*.md"))
    if not files:
        body = "<p>아직 생성된 리포트가 없습니다.</p>"
        name = ""
    else:
        name = files[-1].name
        lines = []
        for line in files[-1].read_text(encoding="utf-8").splitlines():
            esc = html_escape(line)
            if line.startswith("### "):
                lines.append(f"<h3>{esc[4:]}</h3>")
            elif line.startswith("## "):
                lines.append(f"<h2>{esc[3:]}</h2>")
            elif line.startswith("# "):
                lines.append(f"<h1>{esc[2:]}</h1>")
            elif line.startswith("- "):
                lines.append(f"<p class='li'>• {esc[2:]}</p>")
            elif line.strip():
                lines.append(f"<p>{esc}</p>")
        body = "\n".join(lines)
    return f"""<!doctype html><html lang="ko"><head><meta charset="utf-8">
<title>TG Report</title>
<style>
body{{background:#111;color:#ddd;font-family:-apple-system,sans-serif;max-width:800px;margin:24px auto;padding:0 16px;line-height:1.6}}
h1{{font-size:20px;color:#fff}} h2{{font-size:17px;color:#5f5;margin-top:28px;border-bottom:1px solid #2a2a2a;padding-bottom:6px}}
h3{{font-size:15px;color:#fa5;margin-top:20px;margin-bottom:4px}}
p{{margin:6px 0;font-size:14px}} .li{{color:#bbb}} a{{color:#5af}}
.top{{font-size:12px;color:#666}}
</style></head><body>
<div class="top"><a href="/">← 핫 키워드</a> · {name}</div>
{body}
</body></html>"""


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/api/hot":
            h = int(parse_qs(url.query).get("h", ["6"])[0])
            body = json.dumps(hot_keywords(window_h=h), ensure_ascii=False).encode()
            ctype = "application/json; charset=utf-8"
        elif url.path == "/api/rooms":
            body = json.dumps(tracked_rooms(), ensure_ascii=False).encode()
            ctype = "application/json; charset=utf-8"
        elif url.path == "/report":
            body = report_page().encode()
            ctype = "text/html; charset=utf-8"
        else:
            body = PAGE.encode()
            ctype = "text/html; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8899)
    ap.add_argument("--host", default="0.0.0.0")
    args = ap.parse_args()
    print(f"http://{args.host}:{args.port}")
    HTTPServer((args.host, args.port), Handler).serve_forever()
