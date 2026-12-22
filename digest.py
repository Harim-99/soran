#!/usr/bin/env python3
"""텔레그램 전체 대화방 최근 메시지를 수집해 Claude로 토픽 클러스터링 리포트를 만든다.

사용법:
    export TG_API_ID=... TG_API_HASH=... ANTHROPIC_API_KEY=...
    python digest.py --hours 24            # 리포트를 파일로 저장
    python digest.py --hours 6 --send      # '저장한 메시지'로도 전송

최초 실행 시 전화번호/인증코드 입력으로 로그인하며, 이후에는 tg_topics.session 재사용.
"""

import argparse
import asyncio
import json
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import List

from anthropic import AsyncAnthropic
from pydantic import BaseModel
from telethon import TelegramClient

from _env import load_env

load_env()  # 폴더의 .env를 환경변수로 (export된 값이 우선)

HERE = Path(__file__).parent
SESSION = str(HERE / "tg_topics")

API_ID = int(os.environ.get("TG_API_ID", "0"))
API_HASH = os.environ.get("TG_API_HASH", "")

# 맵 단계 비용을 줄이고 싶으면 MAP_MODEL만 claude-haiku-4-5 로 교체 (품질/비용 트레이드오프)
MAP_MODEL = os.environ.get("DIGEST_MAP_MODEL", "claude-opus-4-8")
REDUCE_MODEL = os.environ.get("DIGEST_REDUCE_MODEL", "claude-opus-4-8")
# 공개 모드: 방 이름을 모델에 아예 전달하지 않고(방 개수만), 리포트에도 노출 금지
PUBLIC_MODE = os.environ.get("DIGEST_PUBLIC", "0") == "1"

# LLM 백엔드: "api"(기본, Anthropic API 크레딧) 또는 "cli"(Claude Code 구독 사용량)
# cli 모드는 서버에 claude CLI 설치 + 로그인 필요. 개인용 자동화까지만 쓸 것.
BACKEND = os.environ.get("LLM_BACKEND", "api")
CLI_MAP_MODEL = os.environ.get("CLI_MAP_MODEL", "haiku")      # 플랜에 없으면 "sonnet"
CLI_REDUCE_MODEL = os.environ.get("CLI_REDUCE_MODEL", "opus")  # Pro 플랜이면 "sonnet"

BATCH_CHAR_LIMIT = 100_000   # 맵 요청 하나에 넣는 원문 상한 (~4만 토큰)
# 방당 메시지 상한. 0 = 무제한(기본): 소란의 목적상 창 안의 대화는 전부 가져온다.
# 비용을 조여야 할 때만 env로 설정 (예: MAX_MSGS_PER_CHAT=300).
MAX_MSGS_PER_CHAT = int(os.environ.get("MAX_MSGS_PER_CHAT", "0")) or None
MAX_MSG_LEN = 500            # 메시지 하나당 자르는 길이
MIN_MSG_LEN = 5              # 이보다 짧으면 잡음으로 버림
CONCURRENCY = 4


class Topic(BaseModel):
    topic: str
    summary: str
    detail: str = ""           # 클릭 시 펼쳐지는 심화 설명 (3~6문장)
    keywords: List[str]        # 검색 가능한 티커·프로토콜·용어
    links: List[str] = []      # 로그에서 발견된 근거 URL (최대 3개)
    angle: str                 # 기회 관점 한 줄 (없으면 빈 문자열)
    chats: List[str]
    heat: int                  # 활발도 1~5


class TopicList(BaseModel):
    topics: List[Topic]


MAP_PROMPT = """아래는 크립토 퀀트 트레이더인 내가 들어가 있는 텔레그램 여러 방의 최근 메시지 로그다
(### 방이름 아래에 메시지 나열). 목적은 뉴스 요약이 아니라 '기회 탐색'이다.
내가 모든 방을 직접 볼 수 없으니, 지금 판에서 새로 돌기 시작한 키워드와 살펴볼 가치가 있는
움직임을 '내용 주제' 단위로 추출해라. 방 이름 나열이 아니라 주제 단위다.

특히 우선해서 잡을 것:
- 신규 상장/상장 루머, 에어드랍·포인트 파밍, 신규 체인·프로토콜·밈코인 내러티브
- 디페그, 김프/역프, 펀딩비 이상, 이벤트 차익 같은 가격 이상 신호
- 규제·거래소 이슈, 대형 지갑 움직임, 특정 종목(주식 포함) 급부상
- 여러 방에서 동시에 튀어나오기 시작한 키워드 (이게 가장 중요)

묶는 단위 (중요):
- 주제는 '내러티브' 단위로 굵직하게. 같은 체인·같은 생태계·같은 사건에서 파생된 얘기는
  하나의 주제로 묶고, 개별 코인들은 keywords에 티커로 나열해라.
- 개별 코인 하나당 주제 하나를 만들지 마라 (예: 같은 체인 밈코인 5개면 주제 1개 + 티커 5개).
- 배치 하나에서 주제는 많아야 6~8개. 그보다 많으면 덜 중요한 걸 버리거나 병합해라.

규칙:
- topic·summary·angle은 전부 한국어로 써라 (티커·프로토콜명 같은 고유명사만 원문 유지).
  em대시(—)는 쓰지 말고 쉼표나 콜론으로. 코인·체인 이름은 통용 한글 표기를 써라
  (Solana=솔라나, Ethereum=이더리움, Binance=바이낸스). 확신 없으면 영문 그대로 둬라.
- 번역투·불필요한 음차 금지: escalation은 '긴장 고조', breakout은 '돌파', surge는 '급등'처럼
  자연스러운 우리말로. 단, 판에서 통용되는 용어(내러티브, 랠리, 펌핑, 러그, 에어드랍)는 허용.
  한국 트레이더가 단톡방에서 쓰는 말투라고 생각하고 써라.
- 인사/잡담/이모지 도배/광고·홍보 스팸은 버려라.
- "(동일 메시지 N회 반복)" 표시가 붙었거나, 여러 채널이 비슷한 시점에 같은 프로젝트를
  홍보 어조(이벤트 참여 링크, 레퍼럴 코드, "지금 가입", 협찬/AD 표기)로 올린 것은
  유료 광고 캠페인일 가능성이 높다. 이런 건 주제로 잡지 말거나, 잡더라도 heat를 낮추고
  angle에 "협찬성 노출 의심"을 명시해라. 자발적 토론(찬반, 질문, 손익 인증)이 동반될 때만
  진짜 관심으로 취급해라.
- 전형적 스캠 유포 패턴을 '기회'로 잡지 마라: 공식 마켓플레이스가 아닌 낯선 결제·민트
  링크(pay.xxx 류 단축·결제 도메인), "민팅 후 바로 N배에 리스팅 가능" 같은 확정 수익 화법,
  "물량 얼마 안 남음"·"아직 안 자는 사람들" 류 긴급 재촉이 결합된 메시지는 지갑 드레이너일
  가능성이 높다. 버리는 게 기본이고, 여러 방에 동시 유포되어 주목할 만하면 수익 기회가 아니라
  "스캠 의심 피치가 여러 방에 뿌려지는 중"이라는 경고 주제로만 잡아라.
- summary에는 실제로 오간 얘기를 2~3문장으로 압축해라 (티커, 프로토콜명, 수치, 찬반 논조).
  단, 기사체 단정문이 아니라 중계체로: 검증 안 된 구체 수치·사건에는 "~라는 주장"을 붙여
  방에서 나온 말임이 드러나게 해라. 귀속 표현은 문장마다 반복하지 말고 1~2번이면 충분하다.
  "목격담이 이어졌다", "관측이 많았다" 같은 보고서투 표현은 금지. 자연스러운 구어체 평서로.
- keywords에는 검색 가능한 티커·프로토콜·용어를 넣어라 (예: "$HOOD", "hyperliquid", "SK하이닉스 ADR").
- links에는 로그에 포함된 URL 중 그 주제의 근거가 되는 것만 최대 2개 (뉴스·트윗·공지·대시보드).
  t.me 링크, 레퍼럴·이벤트 참여 링크는 절대 넣지 마라. 없으면 빈 배열.
- angle에는 트레이더 관점에서 왜 지금 볼 가치가 있는지 한 줄. 단순 뉴스면 빈 문자열.
- chats에는 그 주제가 언급된 방 이름, heat는 언급량과 열기 기준 1~5."""

REDUCE_PROMPT = """아래는 텔레그램 방들을 배치별로 요약해 뽑은 주제 목록(JSON)과,
직전 실행에서 잡혔던 주제 목록이다. 목적은 기회 탐색이다: "요즘 이 키워드가 뜨네, 살펴볼까"를
빠르게 판단할 수 있는 한국어 마크다운 브리핑을 써라.

병합 규칙: 같은 주제끼리 합치고, 직전 실행 목록과 비교해서
- 직전에 없던 주제는 제목 앞에 [NEW]
- 직전에도 있었고 열기가 커진 주제는 (상승)
을 붙여라. 정렬은 [NEW]+활발한 것 우선.

문체: 전부 자연스러운 한국어. 번역투·불필요한 음차 금지 (escalation→긴장 고조,
breakout→돌파). 판에서 통용되는 용어(내러티브, 랠리, 러그 등)는 허용.

중계체 (중요, 기사처럼 쓰지 마라): 이 브리핑은 보도가 아니라 커뮤 중계다.
- 커뮤발 내용을 확인된 사실처럼 단정하지 마라. 검증 안 된 구체 수치·사건에는 "~라는 주장",
  널리 보도된 사실만 "(보도)"로 단정 허용.
- 단, 헤지 도배 금지: 귀속 표현은 주제당 1~2번. 첫 문장에서 "방들 분위기는 ~"로 프레임을
  잡았으면 이후는 평서문으로 이어가라. "~목격담", "~관측이 많았다" 보고서투 반복 금지.
- 전망은 우리 분석이 아니라 관측으로: "부각된다" 대신 "방들이 그쪽으로 기울어 있다".

형식:
# 텔레그램 기회 스캔 ({date} 기준, 최근 {hours}시간)

## 지금 뜨는 것
### 1. [NEW] 주제명 (활발도 N/5)
무슨 얘기가 오가는지 3~5줄 (티커·수치·논조 유지)
볼 가치: 트레이더 관점 한 줄
키워드: ... / 관련 방: ...

## 계속 도는 것
(직전에도 있던 주제, 각 2~3줄)

## 기타
(소소한 주제 한 줄씩)

em대시(—)는 쓰지 마라. 뉴스 나열이 아니라 "살펴볼 가치" 중심으로 써라."""


HISTORY = HERE / "topics_history.jsonl"


def _read_list(path: Path) -> List[str]:
    if not path.exists():
        return []
    return [l.strip().lower() for l in path.read_text(encoding="utf-8").splitlines()
            if l.strip() and not l.startswith("#")]


def load_private() -> List[str]:
    """private.txt: 수집 자체에서 제외할 방 (DB·핫키워드·리포트 모두 제외)."""
    return _read_list(HERE / "private.txt")


def load_chat_filters():
    """include.txt가 있으면 그 방만, exclude.txt·private.txt에 있는 방은 항상 제외 (부분일치)."""
    exc = _read_list(HERE / "exclude.txt") + load_private()
    return _read_list(HERE / "include.txt"), exc


def chat_allowed(name: str, inc: List[str], exc: List[str]) -> bool:
    low = (name or "").lower()
    if any(e in low for e in exc):
        return False
    if inc:
        return any(i in low for i in inc)
    return True


def load_prev_topics() -> list:
    """직전 실행에서 잡힌 주제 목록 (신규 여부 판단용)."""
    if not HISTORY.exists():
        return []
    lines = HISTORY.read_text(encoding="utf-8").strip().splitlines()
    if not lines:
        return []
    return json.loads(lines[-1])["topics"]


def save_topics_full(topics: List[Topic]):
    """맵 결과 전체를 보존 (퍼블릭 사이트 publish.py가 재활용, LLM 재호출 없이)."""
    d = HERE / "topics_full"
    d.mkdir(exist_ok=True)
    p = d / f"topics_{datetime.now().strftime('%Y%m%d_%H%M')}.json"
    p.write_text(json.dumps([t.model_dump() for t in topics], ensure_ascii=False, indent=1),
                 encoding="utf-8")


def append_history(topics: List[Topic]):
    entry = {
        "ts": datetime.now().isoformat(timespec="minutes"),
        "topics": [
            {"topic": t.topic, "keywords": t.keywords, "heat": t.heat} for t in topics
        ],
    }
    with HISTORY.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")


# NFT 민트 차익 스캠 사전 필터: "지금 민팅해서 바로 비싸게 팔아!" 피치는 오래된 드레이너 수법.
# 링크 + 민트 언급 + 즉시 차익 화법이 한 메시지에 다 있으면 LLM에 보여주지 않고 버린다.
_URL_RE = re.compile(r"https?://", re.I)
_MINT_RE = re.compile(r"민팅|민트|\bmint", re.I)
_FLIP_RE = re.compile(
    r"리스팅 가능|바로.{0,8}(리스팅|팔|넘기)|(솔|sol|eth|이더)에.{0,6}리스팅|물량.{0,6}(얼마 안|안 남)", re.I
)


def _mint_flip_scam(text: str) -> bool:
    return bool(_URL_RE.search(text) and _MINT_RE.search(text) and _FLIP_RE.search(text))


async def collect(tg: TelegramClient, hours: int):
    """모든 그룹·채널에서 cutoff 이후 메시지를 (방이름, [메시지...]) 목록으로 수집."""
    cutoff = datetime.now(timezone.utc) - timedelta(hours=hours)
    inc, exc = load_chat_filters()
    chats = []
    scam_dropped = 0
    async for dialog in tg.iter_dialogs():
        if not (dialog.is_group or dialog.is_channel):
            continue
        if not chat_allowed(dialog.name or "", inc, exc):
            continue
        lines = []
        try:
            async for msg in tg.iter_messages(dialog.entity, limit=MAX_MSGS_PER_CHAT):
                if msg.date < cutoff:
                    break
                text = (msg.text or "").strip()
                if len(text) < MIN_MSG_LEN:
                    continue
                if _mint_flip_scam(text):
                    scam_dropped += 1
                    continue
                lines.append(text.replace("\n", " ")[:MAX_MSG_LEN])
        except Exception as e:
            print(f"  [skip] {dialog.name}: {e}", file=sys.stderr)
            continue
        if lines:
            lines.reverse()  # 시간순
            chats.append((dialog.name or "unnamed", lines))
            print(f"  {dialog.name}: {len(lines)}개", file=sys.stderr)
    if scam_dropped:
        print(f"  [필터] 민트 차익 스캠 의심 메시지 {scam_dropped}개 버림", file=sys.stderr)
    return chats


MAP_MSG_LEN = 300  # 맵 입력용 메시지 길이 컷 (저장은 500자, LLM에는 300자면 충분)


def slim_chats(chats):
    """맵 입력 다이어트: 300자 컷 + 방을 넘나드는 복붙·포워드 중복 제거.

    60자 이상 동일 텍스트가 여러 번 나오면 첫 번째만 남기고 반복 횟수를 주석으로.
    (여러 방 동시 등장 자체가 신호라서 횟수는 보존한다)
    """
    from collections import Counter
    counts = Counter()
    for _, lines in chats:
        for l in lines:
            if len(l) >= 60:
                counts[l] += 1
    seen = set()
    out = []
    for name, lines in chats:
        kept = []
        for l in lines:
            if len(l) >= 60 and counts[l] > 1:
                if l in seen:
                    continue
                seen.add(l)
                kept.append(f"{l[:MAP_MSG_LEN]} (동일 메시지 {counts[l]}회 반복)")
            else:
                kept.append(l[:MAP_MSG_LEN])
        if kept:
            out.append((name, kept))
    return out


def make_batches(chats) -> List[str]:
    """방별 블록을 BATCH_CHAR_LIMIT 이하 배치들로 묶는다.

    한 방이 상한을 넘어도 자르지 않는다: "(이어짐 n/m)" 블록으로 쪼개 전부 보낸다.
    (소란의 목적상 활발한 방일수록 유실하면 안 되는 데이터라서)
    """
    chats = slim_chats(chats)

    def room_blocks(name: str, lines: List[str]) -> List[str]:
        budget = BATCH_CHAR_LIMIT - len(name) - 40  # 헤더·이어짐 표기 여유
        parts, part, psize = [], [], 0
        for l in lines:
            row = f"- {l}"
            if part and psize + len(row) + 1 > budget:
                parts.append(part)
                part, psize = [], 0
            part.append(row)
            psize += len(row) + 1
        if part:
            parts.append(part)
        tag = lambda i: "" if len(parts) == 1 else f" (이어짐 {i + 1}/{len(parts)})"
        return [f"### {name}{tag(i)}\n" + "\n".join(p) for i, p in enumerate(parts)]

    batches, cur, size = [], [], 0
    for name, lines in chats:
        for block in room_blocks(name, lines):
            if cur and size + len(block) > BATCH_CHAR_LIMIT:
                batches.append("\n\n".join(cur))
                cur, size = [], 0
            cur.append(block)
            size += len(block)
    if cur:
        batches.append("\n\n".join(cur))
    return batches


# $/1M 토큰 (input, output)
PRICES = {
    "claude-opus-4-8": (5.0, 25.0),
    "claude-haiku-4-5": (1.0, 5.0),
    "claude-sonnet-5": (3.0, 15.0),
}


async def estimate_cost(client: AsyncAnthropic, batches: List[str]):
    """count_tokens(무료)로 맵 입력을 실측하고 예상 비용을 출력."""
    counts = await asyncio.gather(*(
        client.messages.count_tokens(
            model=MAP_MODEL,
            messages=[{"role": "user", "content": MAP_PROMPT + "\n\n" + b}],
        )
        for b in batches
    ))
    map_in = sum(c.input_tokens for c in counts)
    map_out = len(batches) * 3_000       # 배치당 주제 JSON 추정
    red_in, red_out = 20_000, 10_000     # 리듀스 입력/출력 추정 (thinking 포함)

    mi, mo = PRICES.get(MAP_MODEL, (5.0, 25.0))
    ri, ro = PRICES.get(REDUCE_MODEL, (5.0, 25.0))
    map_cost = map_in / 1e6 * mi + map_out / 1e6 * mo
    red_cost = red_in / 1e6 * ri + red_out / 1e6 * ro

    print(f"\n[dry-run] 맵 입력 실측: {map_in:,} 토큰 ({len(batches)}개 배치, {MAP_MODEL})")
    print(f"  맵 단계   ≈ ${map_cost:.2f}")
    print(f"  리듀스    ≈ ${red_cost:.2f} ({REDUCE_MODEL}, 추정치)")
    print(f"  합계 회당 ≈ ${map_cost + red_cost:.2f}")
    if MAP_MODEL != "claude-haiku-4-5":
        h_cost = map_in / 1e6 * 1.0 + map_out / 1e6 * 5.0
        print(f"  (참고) 맵을 Haiku로 바꾸면 맵 단계 ≈ ${h_cost:.2f}")


JSON_SPEC = """

출력은 아래 스키마의 JSON 객체 '하나만'. 설명·인사·코드펜스 없이 JSON으로 시작해서 JSON으로 끝내라:
{"topics":[{"topic":"...","summary":"...","keywords":["..."],"links":["..."],"angle":"...","chats":["..."],"heat":1}]}"""


async def _cli_llm(prompt: str, model: str) -> str:
    """claude CLI 헤드리스 호출 (프롬프트는 stdin으로, 인자 길이 제한 회피)."""
    proc = await asyncio.create_subprocess_exec(
        "claude", "-p", "--model", model,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    out, err = await proc.communicate(prompt.encode())
    if proc.returncode != 0:
        raise RuntimeError(f"claude CLI 실패(rc={proc.returncode}): {err.decode()[:300]}")
    return out.decode()


def _parse_topiclist(text: str) -> List[Topic]:
    """CLI 응답에서 JSON만 추출해 검증 (코드펜스·잡설 방어)."""
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise ValueError(f"JSON 없음: {text[:120]}")
    return TopicList.model_validate_json(text[start : end + 1]).topics


async def map_batch(client: AsyncAnthropic, batch: str, sem: asyncio.Semaphore, idx: int):
    async with sem:
        try:
            if BACKEND == "cli":
                text = await _cli_llm(MAP_PROMPT + JSON_SPEC + "\n\n" + batch, CLI_MAP_MODEL)
                topics = _parse_topiclist(text)
            else:
                # effort는 Haiku 4.5가 지원하지 않음 (Opus/Sonnet 계열만)
                extra = {} if MAP_MODEL.startswith("claude-haiku") else {"output_config": {"effort": "low"}}
                resp = await client.messages.parse(
                    model=MAP_MODEL,
                    max_tokens=16000,  # 8000이면 장황한 모델이 JSON 도중 잘려서 파싱 실패
                    messages=[{"role": "user", "content": MAP_PROMPT + "\n\n" + batch}],
                    output_format=TopicList,
                    **extra,
                )
                topics = resp.parsed_output.topics
        except Exception as e:
            # 배치 하나 실패가 전체 실행(이미 과금된 다른 배치 포함)을 죽이지 않게
            print(f"  배치 {idx + 1} 실패, 건너뜀: {type(e).__name__}: {e}", file=sys.stderr)
            return []
        print(f"  배치 {idx + 1} 완료: 주제 {len(topics)}개", file=sys.stderr)
        return topics


MERGE_PROMPT = """다음은 텔레그램 로그를 배치별로 나눠 추출한 주제 목록(JSON)이다. 너는 최종 편집자다.
이 목록이 그대로 독자에게 나가니, 병합과 윤문을 모두 책임져라.

윤문 규칙 (모든 topic·summary·angle에 적용):
- 어색한 번역투·불필요한 음차를 전부 자연스러운 한국어로 다듬어라
  (예: "군사 에스컬레이션"→"군사 충돌 격화", "내러티브 브레이크아웃"→"내러티브 돌파").
- 한국 트레이더가 단톡방에서 쓰는 자연스러운 말투. 고유명사·티커만 원문 유지.
- em대시(—) 금지, 코인·체인 이름은 통용 한글 표기 (솔라나, 이더리움, 바이낸스).

중계체 규칙 (기사처럼 들리면 안 된다, 모든 summary·angle에 적용):
- 우리는 사실을 보도하는 매체가 아니라 커뮤에서 도는 얘기를 중계하는 쪽이다.
  커뮤발 내용을 우리가 확인한 사실처럼 단정하지 마라.
- 단, 헤지 도배 금지 (중요): 귀속 표현("~라는 얘기", "~라는 주장", "분위기")은
  주제당 1~2번이면 충분하다. 첫 문장에서 "방들 분위기는 ~다"로 프레임을 한 번 잡으면,
  이후 문장은 평서문으로 이어가도 전체가 커뮤 관측으로 읽힌다.
  "~목격담이 이어졌다", "~관측이 많았다" 같은 보고서투를 문장마다 반복하지 마라.
- "~라는 주장" 격리는 검증 안 된 '구체 수치·사건'에만 붙여라
  (예: "투자자 63%가 손실 중이라는 주장"). 분위기·흐름 묘사는 그냥 써라.
  언론에 널리 보도된 사실만 "(보도)"를 붙여 단정해도 된다.
- 전망·해석을 우리 분석처럼 쓰지 마라 ("시나리오가 부각된다" 금지). 방들의 기울기로 써라.
- 예시. 나쁨(헤지 도배): "63%가 손실 중이라는 주장이 돌면서 공포 분위기였다. 신규 코인이
  트렌딩에 오르고 있다는 목격담이 이어졌다. 반복되는 패턴이 보인다는 관측이 많았다."
  좋음(프레임 한 번 + 평서): "투자자 63%가 손실 중이라는 주장이 돌 만큼 방 분위기는 공포에
  가깝다. 그 와중에도 $UTOPIA, $FONZ 같은 신규 코인이 계속 트렌딩에 오르고, 바닥에서 새
  물량이 들어온다. 손실 인증과 신규 진입이 같은 방에서 동시에 반복되는 그림이다."
- 스캠 의심 내용(낯선 결제·민트 링크, "바로 N배 리스팅" 확정 수익 화법, 긴급 재촉)이
  summary에 수익 기회처럼 남아 있으면, "전형적 스캠 유포로 의심되는 피치가 돌고 있다"는
  경고 프레임으로 고치거나 그 대목을 삭제해라. 중계라는 이유로 스캠 피치를 확성하지 마라.

병합 규칙:
- 같은 사건·같은 생태계·같은 내러티브는 무조건 하나로 합쳐라. 특히 같은 체인의 밈코인들이
  개별 주제로 흩어져 있으면 상위 주제 하나로 묶고 개별 티커는 keywords로 내려라.
- 병합 후 전체 주제는 8~14개. summary는 병합된 정보를 종합해 2~3문장으로 다시 써라.
- heat는 병합 후 전체에서 상대 평가로 다시 매겨라 (5는 한두 개만).
- chats는 합집합, keywords는 대표적인 것 위주로 정리. links는 병합 대상들의 링크 중
  대표 2~3개만 유지 (t.me·레퍼럴 링크는 버려라).
- 전부 한국어 (고유명사·티커만 원문), em대시(—) 금지, 코인·체인 이름은 통용 한글 표기.
- 번역투·불필요한 음차 금지 (escalation→긴장 고조 식으로 자연스러운 우리말).
  한국 트레이더가 단톡방에서 쓰는 말투로."""


async def merge_topics(client, topics: List[Topic]) -> List[Topic]:
    """배치별 맵 결과를 병합 + 전 문장 윤문 (리듀스 모델 = 최종 편집자).

    주제 수와 무관하게 항상 실행: 발행되는 모든 문장이 이 관문을 거친다.
    실패 시 원본을 그대로 반환해서 파이프라인이 죽지 않게 한다."""
    if not topics:
        return topics
    payload = json.dumps([t.model_dump() for t in topics], ensure_ascii=False)
    try:
        if BACKEND == "cli":
            text = await _cli_llm(MERGE_PROMPT + JSON_SPEC + "\n\n" + payload, CLI_REDUCE_MODEL)
            merged = _parse_topiclist(text)
        else:
            resp = await client.messages.parse(
                model=REDUCE_MODEL,
                max_tokens=16000,
                messages=[{"role": "user", "content": MERGE_PROMPT + "\n\n" + payload}],
                output_format=TopicList,
            )
            merged = resp.parsed_output.topics
        if merged:
            print(f"  병합·윤문: {len(topics)}개 → {len(merged)}개", file=sys.stderr)
            return merged
    except Exception as e:
        print(f"  [warn] 주제 병합 실패, 원본 사용: {type(e).__name__}: {e}", file=sys.stderr)
    return topics


PUBLIC_NOTE = """
공개용 리포트다. 방(커뮤니티) 이름은 입력에 없으며, 리포트에도 절대 쓰지 마라.
'관련 방' 대신 '커뮤니티 N곳에서 언급' 형태로만 표기해라. 특정 방을 유추할 수 있는
표현(방 이름 일부, 운영자 닉네임 등)도 금지. 마지막 줄에 "본 리포트는 투자 조언이 아닙니다."를 넣어라."""


async def reduce(client: AsyncAnthropic, topics: List[Topic], hours: int) -> str:
    items = [t.model_dump() for t in topics]
    if PUBLIC_MODE:
        for d in items:
            d["chat_count"] = len(d.pop("chats", []))  # 방 이름은 모델에 아예 안 보냄
    payload = json.dumps(items, ensure_ascii=False)
    prev = json.dumps(load_prev_topics(), ensure_ascii=False)
    prompt = REDUCE_PROMPT.format(date=datetime.now().strftime("%Y-%m-%d %H:%M"), hours=hours)
    if PUBLIC_MODE:
        prompt += PUBLIC_NOTE
    body = f"{prompt}\n\n[이번 실행 주제 목록]\n{payload}\n\n[직전 실행 주제 목록]\n{prev}"
    if BACKEND == "cli":
        return (await _cli_llm(body, CLI_REDUCE_MODEL)).strip()
    async with client.messages.stream(
        model=REDUCE_MODEL,
        max_tokens=32000,
        thinking={"type": "adaptive"},
        messages=[{"role": "user", "content": body}],
    ) as stream:
        msg = await stream.get_final_message()
    return "".join(b.text for b in msg.content if b.type == "text")


async def send_to_saved(tg: TelegramClient, report: str):
    """리포트를 '저장한 메시지'로 전송 (4000자 단위 분할)."""
    for i in range(0, len(report), 4000):
        await tg.send_message("me", report[i : i + 4000])


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--hours", type=int, default=24)
    ap.add_argument("--send", action="store_true", help="결과를 텔레그램 저장한 메시지로 전송")
    ap.add_argument("--dry-run", action="store_true", help="수집+토큰 실측만 하고 비용 추정 출력 (요약 안 함)")
    args = ap.parse_args()

    if not API_ID or not API_HASH:
        sys.exit("TG_API_ID / TG_API_HASH 환경변수를 설정하세요 (https://my.telegram.org)")
    if BACKEND == "api" and not os.environ.get("ANTHROPIC_API_KEY"):
        sys.exit("ANTHROPIC_API_KEY 환경변수를 설정하세요 (또는 LLM_BACKEND=cli)")

    anthropic = AsyncAnthropic() if BACKEND == "api" else None

    async with TelegramClient(SESSION, API_ID, API_HASH) as tg:
        print(f"[1/3] 최근 {args.hours}시간 메시지 수집 중...", file=sys.stderr)
        chats = await collect(tg, args.hours)
        if not chats:
            sys.exit("수집된 메시지가 없습니다.")
        total = sum(len(l) for _, l in chats)
        print(f"  방 {len(chats)}개, 메시지 {total}개", file=sys.stderr)

        batches = make_batches(chats)

        if args.dry_run:
            if BACKEND == "cli":
                total_chars = sum(len(b) for b in batches)
                print(f"\n[dry-run] CLI 모드: 배치 {len(batches)}개, 총 {total_chars:,}자.", file=sys.stderr)
                print("달러 비용 없음, Claude 구독 사용량에서 차감됩니다.", file=sys.stderr)
            else:
                await estimate_cost(anthropic, batches)
            return

        map_label = CLI_MAP_MODEL if BACKEND == "cli" else MAP_MODEL
        print(f"[2/3] 배치 {len(batches)}개 요약 중 ({BACKEND}:{map_label})...", file=sys.stderr)
        sem = asyncio.Semaphore(CONCURRENCY)
        results = await asyncio.gather(
            *(map_batch(anthropic, b, sem, i) for i, b in enumerate(batches))
        )
        topics = [t for r in results for t in r]

        print(f"[3/3] 주제 {len(topics)}개 병합·리포트 작성 중 ({REDUCE_MODEL})...", file=sys.stderr)
        topics = await merge_topics(anthropic, topics)
        report = await reduce(anthropic, topics, args.hours)
        append_history(topics)
        save_topics_full(topics)

        out = HERE / f"report_{datetime.now().strftime('%Y%m%d_%H%M')}.md"
        out.write_text(report, encoding="utf-8")
        print(f"\n저장: {out}", file=sys.stderr)
        print(report)

        if args.send:
            await send_to_saved(tg, report)
            print("텔레그램 저장한 메시지로 전송 완료", file=sys.stderr)


if __name__ == "__main__":
    asyncio.run(main())
