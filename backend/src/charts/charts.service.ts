import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { TokensService } from '../tokens/tokens.service';
import { fetchJson, sleep } from '../common/http';

/**
 * 캔들 공급기.
 *
 * 1차 소스는 GeckoTerminal 무료 OHLCV (1회 1000봉, before_timestamp로 과거 페이징).
 * 레이트리밋이 빡세서 sqlite candles 테이블에 캐시하고 증분만 받아온다.
 *
 * 사각지대: Dexscreener는 로빈후드 체인까지 커버하지만 GeckoTerminal에는 없다.
 * 실측 표본에서 로빈후드가 25%라 적지 않은 비중이고, 이 체인은 RPC 스왑 로그로
 * 직접 캔들을 만들어야 한다 (미구현, 지금은 미지원 응답).
 */
const GT = 'https://api.geckoterminal.com/api/v2';

/** Dexscreener chainId 기준의 GeckoTerminal 네트워크 id */
const GT_NETWORK: Record<string, string> = {
  ethereum: 'eth', bsc: 'bsc', solana: 'solana', base: 'base', arbitrum: 'arbitrum',
  polygon: 'polygon_pos', avalanche: 'avax', optimism: 'optimism', sui: 'sui-network',
  ton: 'ton', blast: 'blast', linea: 'linea', scroll: 'scroll', mantle: 'mantle',
  zksync: 'zksync', sei: 'sei-network', seiv2: 'sei-network', mode: 'mode', opbnb: 'opbnb',
  pulsechain: 'pulsechain', core: 'core', cronos: 'cro', celo: 'celo', fantom: 'ftm',
  kava: 'kava', ronin: 'ronin', starknet: 'starknet-alpha', zora: 'zora-network',
  xlayer: 'x-layer', bitlayer: 'bitlayer', merlinchain: 'merlin-chain',
};

const TF: Record<string, { path: string; aggregate: number; sec: number }> = {
  '1m':  { path: 'minute', aggregate: 1,  sec: 60 },
  '5m':  { path: 'minute', aggregate: 5,  sec: 300 },
  '15m': { path: 'minute', aggregate: 15, sec: 900 },
  '1h':  { path: 'hour',   aggregate: 1,  sec: 3600 },
  '4h':  { path: 'hour',   aggregate: 4,  sec: 14400 },
  '1d':  { path: 'day',    aggregate: 1,  sec: 86400 },
};

export interface Candle { ts: number; o: number; h: number; l: number; c: number; v: number }

/**
 * GeckoTerminal 무료 한도는 분당 30회 수준이다. 초과하면 429가 오는데, 이걸 그냥
 * '데이터 없음'으로 처리하면 빈 차트를 조용히 내보내게 된다. 토큰 버킷으로 조절하고
 * 실패는 실패라고 응답에 적는다.
 */
class RateLimiter {
  private stamps: number[] = [];
  constructor(private readonly max: number, private readonly windowMs: number) {}
  async take() {
    while (true) {
      const now = Date.now();
      this.stamps = this.stamps.filter((t) => now - t < this.windowMs);
      if (this.stamps.length < this.max) {
        this.stamps.push(now);
        return;
      }
      await sleep(this.windowMs - (now - this.stamps[0]) + 50);
    }
  }
}

@Injectable()
export class ChartsService {
  private readonly log = new Logger(ChartsService.name);
  private readonly gtLimit = new RateLimiter(25, 60_000);

  constructor(
    private readonly dbs: DatabaseService,
    private readonly tokens: TokensService,
  ) {}

  supported(chain: string) {
    return Boolean(GT_NETWORK[chain]);
  }

  /**
   * 토큰의 캔들. 캐시에 최신 봉이 있으면 그대로 주고, 없으면 GT에서 받아 캐시에 넣는다.
   */
  async candles(
    chain: string,
    tokenAddr: string,
    tf = '5m',
    limit = 500,
    coverFromSec?: number,
  ): Promise<{
    chain: string; pair: string | null; tf: string; candles: Candle[]; source: string; note?: string;
  }> {
    const spec = TF[tf];
    if (!spec) throw new Error(`지원하지 않는 봉: ${tf}`);

    const meta: any = this.tokens.meta(chain, tokenAddr);
    const pair = meta?.pair ?? (await this.tokens.refresh(chain, tokenAddr))?.pairAddress ?? null;
    if (!pair) return { chain, pair: null, tf, candles: [], source: 'none', note: '풀을 못 찾음' };

    const net = GT_NETWORK[chain];
    if (!net) {
      return {
        chain, pair, tf, candles: this.fromCache(chain, pair, tf, limit), source: 'cache',
        note: `GeckoTerminal에 ${chain} 체인이 없음. RPC 스왑 로그 기반 캔들 필요`,
      };
    }

    const newest = this.dbs.db
      .prepare('SELECT MAX(ts) AS t FROM candles WHERE chain=? AND LOWER(pair_addr)=LOWER(?) AND tf=?')
      .get(chain, pair, tf) as any;
    const stale = !newest?.t || Date.now() / 1000 - newest.t > spec.sec;

    if (stale) {
      const url = `${GT}/networks/${net}/pools/${pair}/ohlcv/${spec.path}?aggregate=${spec.aggregate}&limit=1000`;
      await this.gtLimit.take();
      const d = await fetchJson<any>(url);
      if (d?.status?.error_code === 429 || d === null) {
        const cached = this.fromCache(chain, pair, tf, limit);
        return {
          chain, pair, tf, candles: cached, source: 'cache',
          note: 'GeckoTerminal 레이트리밋. 캐시된 봉만 응답',
        };
      }
      const list: number[][] = d?.data?.attributes?.ohlcv_list ?? [];
      this.store(chain, pair, tf, list);

      // GT는 1회 1000봉이 상한이다. 가장 오래된 핑이 그 범위 밖이면 핑을 그릴 수 없으므로
      // before_timestamp로 과거를 이어 받아 최초 언급 시점까지 덮는다
      let oldest = list.length ? list[list.length - 1][0] : null;
      for (let page = 0; page < 5 && coverFromSec && oldest && oldest > coverFromSec; page++) {
        await this.gtLimit.take();
        const more = await fetchJson<any>(`${url}&before_timestamp=${oldest}`);
        const rows: number[][] = more?.data?.attributes?.ohlcv_list ?? [];
        if (!rows.length) break;
        this.store(chain, pair, tf, rows);
        const next = rows[rows.length - 1][0];
        if (next >= oldest) break;
        oldest = next;
      }
    }

    return {
      chain, pair, tf,
      candles: this.fromCache(chain, pair, tf, limit, coverFromSec),
      source: stale ? 'geckoterminal' : 'cache',
    };
  }

  private store(chain: string, pair: string, tf: string, rows: number[][]) {
    if (!rows?.length) return;
    const ins = this.dbs.db.prepare(
      `INSERT OR REPLACE INTO candles (chain,pair_addr,tf,ts,o,h,l,c,v) VALUES (?,?,?,?,?,?,?,?,?)`,
    );
    const tx = this.dbs.db.transaction((list: number[][]) => {
      for (const r of list) ins.run(chain, pair, tf, r[0], r[1], r[2], r[3], r[4], r[5]);
    });
    tx(rows);
  }

  private fromCache(chain: string, pair: string, tf: string, limit: number, fromSec?: number): Candle[] {
    // 핑을 덮어야 하므로, limit만으로 최신 구간을 자르면 오래된 핑이 차트 밖으로 밀린다
    const rows = fromSec
      ? this.dbs.db
          .prepare(
            `SELECT ts,o,h,l,c,v FROM candles WHERE chain=? AND LOWER(pair_addr)=LOWER(?) AND tf=? AND ts >= ?
             ORDER BY ts ASC`,
          )
          .all(chain, pair, tf, fromSec)
      : this.dbs.db
          .prepare(
            `SELECT ts,o,h,l,c,v FROM candles WHERE chain=? AND LOWER(pair_addr)=LOWER(?) AND tf=?
             ORDER BY ts DESC LIMIT ?`,
          )
          .all(chain, pair, tf, limit)
          .reverse();
    return rows as Candle[];
  }

  /** 봉 간격에 맞춰 핑을 캔들에 스냅. 프런트가 x좌표를 바로 쓰게 한다. */
  snapPings(pings: any[], tf: string) {
    const sec = TF[tf]?.sec ?? 300;
    return pings.map((p) => ({
      ...p,
      bucketTs: Math.floor(Date.parse(p.ts) / 1000 / sec) * sec,
    }));
  }
}
