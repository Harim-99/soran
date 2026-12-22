# 소란 밈코 백엔드

공개 텔레그램 **방송 채널**만 폴링해서 밈코 컨트랙트 주소(CA) 언급을 실시간 색인하는
NestJS 서버. 소란 사이트의 밈코 탭이 쓴다.

핵심 산출물은 "어느 채널이 이 토큰을 몇 시에 처음 외쳤나"이고, 이걸 차트 위에 핑으로 찍는다.

## 왜 이 구조인가

- **텔레그램 세션을 안 쓴다.** 공개 채널 웹 프리뷰(`t.me/s/<채널>`)만 긁으므로
  `digest.py` 사이클과 세션이 충돌하지 않고 계정 리스크도 없다.
  프리뷰는 방송 채널만 열리므로 "채널 한정"이 구조적으로 보장된다.
- **폴링 지연이 데이터를 오염시키지 않는다.** 텔레그램이 게시물의 진짜 타임스탬프를 주므로
  최초 언급 순서는 폴링 주기와 무관하게 정확하다. 주기는 화면 갱신 속도만 좌우한다.
- **LLM을 안 쓴다.** 정규식과 Dexscreener 조회뿐이라 사이클 비용이 0이다.

실측(2026-09-11): 15채널 연속 무지연 요청에 429 없음, 평균 1.7s/req, `cache-control: no-store`.
217채널 직렬 6.2분, 동시성 5면 1분대 전수 순회.

## 실행

```bash
npm install
cp .env.example .env
npm run build

# 방 목록 표(rooms.md)에서 채널만 골라 레지스트리 시드 (그룹·비공개는 자동 제외)
# 방 목록은 개인 계정 정보라 저장소에 없다. 형식: | 방 이름 | 채널/그룹 | 인원 | t.me 링크 |
npx ts-node src/scripts/seed-channels.ts ../rooms.md
# 또는 POST /channels 로 하나씩 추가

npm run start:prod       # 또는 개발 중엔 npm run start:dev
```

파이썬 프로토타입(`../mention_index.py`)과 스키마가 같다. 기존 `mentions.db`를
`DATABASE_PATH`로 가리키면 그대로 이어서 쓴다.

## API

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/stats` | 색인 현황 |
| GET | `/channels` | 감시 채널 목록 |
| POST | `/channels` | 채널 추가 `{username, tier}` |
| PATCH | `/channels/:username` | 티어 변경·on/off |
| GET | `/mentions/first` | 토큰별·채널별 최초 언급 (밈코 탭 목록) |
| GET | `/mentions/recent` | 최근 언급 피드 |
| GET | `/tokens/:chain/:address/pings` | 토큰 하나의 채널별 최초 언급 |
| GET | `/charts/:chain/:address?tf=5m` | **캔들 + 핑 (밈코 탭 메인)** |
| GET | `/leaderboard?hours=168` | 채널 선행성 리더보드 |
| GET | `/scraper/status` | 폴링 상태 |
| POST | `/scraper/sweep` | 즉시 1회 순회 |
| POST | `/scraper/backfill/:username?pages=20` | 채널 과거 백필 |

Swagger는 `/docs`, 웹소켓은 `/live` 네임스페이스(`mention`·`sweep` 이벤트).

## 티어와 리더보드

뉴스봇(상장·공지를 자동으로 올리는 채널)은 기계적으로 거의 항상 먼저라 그대로 두면
리더보드를 독식하고 알파가 0이 된다. 지우지 않고 **기준선**으로 쓴다. 뉴스봇 최초 언급보다
앞선 채널만 진짜 선행으로 세고, 이게 `beatNewsbot` 지표다.

티어는 `call` · `kr_influencer` · `global_influencer` · `newsbot` · `project`.
시드 스크립트가 채널명으로 초안을 찍으므로 뉴스봇 분류만 훑어서 고치면 된다.

## 배포

서버에 올려 pm2(`soran-memecoin`)로 돌린다. 원격에서 `npm run build`가 먼저 필요하다.

기본 바인딩은 `127.0.0.1`이다. 공개 사이트(CF Pages)에서 부르려면 Cloudflare Tunnel로
읽기 전용으로만 노출할 것. 서버 IP를 직접 드러내지 않는다.

## 전송 계층

기본은 네이티브 fetch지만, 호스트별로 undici 연결만 막히는 경우가 있다
(실측: 같은 머신 같은 시각에 t.me가 node fetch는 ETIMEDOUT, curl은 200.
GeckoTerminal·Dexscreener는 정상. 간헐적이다). 그래서 오리진별로 한 번 실패하면
curl로 갈아타고 그 선택을 기억한다. `FETCH_TRANSPORT=curl` 로 전부 강제할 수도 있다.
현재 전송 상태는 `GET /scraper/status` 의 `transport` 에 나온다.

순회는 배치로 돈다. 채널마다 요청을 새로 열면 217개에서 DNS가 고갈된다
(실측: "Resolving timed out after 1708s", 순회가 10분 넘게 안 끝남).
같은 호스트 URL을 한 번에 넘겨 커넥션을 재사용하면 **217채널 25.6초, 실패 0건**이다.

## 알려진 한계

- **로빈후드 체인 캔들 없음.** Dexscreener는 로빈후드를 커버하지만 GeckoTerminal에는 없다.
  실측 표본에서 로빈후드가 25%라 적지 않다. RPC 스왑 로그로 캔들을 만들어야 한다
  (미구현).
- **티커 단독 콜**은 같은 채널에서 CA로 확인된 심볼만 연결한다. 전례 없는 티커는 잡지 않는다.
  실측: MUCHWOW는 CA보다 14.2시간 먼저 티커로 불렸다.
- 그룹(채팅방)은 대상이 아니다. 디젠 그룹챗이 콜채널보다 빠른 경우를 놓친다.
