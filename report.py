#!/usr/bin/env python3
"""messages.db(collector.py가 쌓은 것)로 기회 스캔 리포트를 생성.

collector.py가 매일 아침 자동 호출하고, 수동 실행도 가능:
    .venv/bin/python report.py --hours 24
"""

import argparse
import asyncio
import sqlite3
import sys
import time
from datetime import datetime
from pathlib import Path

from anthropic import AsyncAnthropic

from digest import (BACKEND, CONCURRENCY, MAP_MODEL, append_history,
                    chat_allowed, estimate_cost, load_chat_filters,
                    make_batches, map_batch, merge_topics, reduce,
                    save_topics_full)

HERE = Path(__file__).parent
DB = HERE / "messages.db"


def load_chats(hours: int):
    con = sqlite3.connect(DB)
    cutoff = time.time() - hours * 3600
    rows = con.execute(
        "SELECT chat, text FROM messages WHERE ts >= ? ORDER BY chat, ts", (cutoff,)
    ).fetchall()
    inc, exc = load_chat_filters()
    chats: dict[str, list[str]] = {}
    for chat, text in rows:
        if not chat_allowed(chat, inc, exc):
            continue
        chats.setdefault(chat, []).append(text)
    return list(chats.items())


async def build_report(hours: int = 24, dry_run: bool = False) -> str:
    client = AsyncAnthropic() if BACKEND == "api" else None
    chats = load_chats(hours)
    if not chats:
        raise RuntimeError("DB에 메시지가 없습니다 (collector.py 실행 중인지 확인)")
    total = sum(len(l) for _, l in chats)
    print(f"[report] 방 {len(chats)}개, 메시지 {total}개", file=sys.stderr)

    batches = make_batches(chats)
    if dry_run:
        if BACKEND == "cli":
            print(f"[dry-run] CLI 모드: 배치 {len(batches)}개, 달러 비용 없음(구독 사용량 차감)", file=sys.stderr)
        else:
            await estimate_cost(client, batches)
        return ""

    sem = asyncio.Semaphore(CONCURRENCY)
    results = await asyncio.gather(
        *(map_batch(client, b, sem, i) for i, b in enumerate(batches))
    )
    topics = [t for r in results for t in r]
    print(f"[report] 주제 {len(topics)}개 병합 중", file=sys.stderr)
    topics = await merge_topics(client, topics)
    report = await reduce(client, topics, hours)
    append_history(topics)
    save_topics_full(topics)

    out = HERE / f"report_{datetime.now().strftime('%Y%m%d_%H%M')}.md"
    out.write_text(report, encoding="utf-8")
    print(f"[report] 저장: {out}", file=sys.stderr)
    return report


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--hours", type=int, default=24)
    ap.add_argument("--dry-run", action="store_true", help="토큰 실측·비용 추정만")
    args = ap.parse_args()
    result = asyncio.run(build_report(args.hours, args.dry_run))
    if result:
        print(result)
