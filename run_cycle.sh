#!/usr/bin/env bash
# 소란 발행 사이클: 수집 → 리포트(텔레그램 전송) → 사이트 발행(한/영) → Cloudflare 배포
#
# 서버 crontab (아침 7:30, 저녁 7:30):
#   30 7,19 * * * /path/to/soran/run_cycle.sh >> /path/to/soran/cycle.log 2>&1
#
# 필요 환경(.env): TG_API_ID, TG_API_HASH, ANTHROPIC_API_KEY(또는 LLM_BACKEND=cli),
#                  CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID
#
# 구조: 배치 온리. 상시 수집 데몬 없이 사이클마다 히스토리를 한 번에 긁는다 (2026-07-19 확정).
#   collector.py는 폐지 상태로 두고 켜지 말 것 (같은 세션이라 켜면 충돌).
#   --hours 12 = 12시간 간격과 동일 창 (겹침 없음). 사이클 하나가 죽으면 그 창은 유실되니
#   실패 시 다음 실행 전에 수동으로 ./run_cycle.sh 한 번 돌려 메꿀 것.

set -euo pipefail
cd "$(dirname "$0")"

# 크론 환경은 PATH가 /usr/bin:/bin 뿐이라 claude(cli 백엔드)·npm·npx를 못 찾는다.
# 서버에서는 셋 다 nvm 노드 안에 있음 (~/.nvm/versions/node/*/bin). 최신 버전 하나를 동적으로 잡는다.
# (2026-07-20: 첫 크론 실행이 PATH 문제로 죽었음)
NVM_BIN_DIR=$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -1)
export PATH="${NVM_BIN_DIR:+$NVM_BIN_DIR:}$HOME/.local/bin:/usr/local/bin:$PATH"

# 중복 실행 방지
exec 9>".cycle.lock"
flock -n 9 || { echo "[skip] 이전 사이클이 아직 실행 중"; exit 0; }

# .env를 이 셸(과 wrangler 하위 프로세스)에도 주입
set -a; source ./.env; set +a

echo "===== $(date '+%F %T') 사이클 시작 ====="

echo "[1/3] 수집 + 리포트 생성 + 텔레그램 전송"
.venv/bin/python digest.py --hours 12 --send

echo "[2/3] 사이트 데이터 발행 (한/영)"
.venv/bin/python publish.py --hours 12

echo "[3/3] 빌드 + Cloudflare Pages 배포"
cd site
npm run build
npx -y wrangler@3 pages deploy out --project-name sorannews --commit-dirty=true

echo "===== $(date '+%F %T') 사이클 완료 ====="
