import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database/database.service';
import { fetchJson, sleep } from '../common/http';

const DEX_TOKEN = 'https://api.dexscreener.com/latest/dex/tokens/';
const DEX_SEARCH = 'https://api.dexscreener.com/latest/dex/search?q=';

export interface ResolvedAddr {
  addr: string;
  status: 'token' | 'pair' | 'none';
  chain?: string;
  token_addr?: string;
  symbol?: string;
  name?: string;
  pair_addr?: string;
  liq_usd?: number;
  checked_at?: number;
}

/**
 * 주소 해석기. Dexscreener 토큰 조회에 성공하는 주소만 토큰으로 인정한다.
 * 이 규칙 하나가 오탐 필터 역할을 한다 (pair 주소·트잭해시·무관한 base58은 전부 탈락).
 * 토큰 조회에 실패하면 pair 주소일 수 있으니 search로 원 토큰을 복구한다.
 */
@Injectable()
export class TokensService {
  private readonly log = new Logger(TokensService.name);
  private stamps: number[] = [];
  private inflight = 0;

  constructor(
    private readonly dbs: DatabaseService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Dexscreener 호출 조절. 직렬 큐로 두면 실패 한 건의 타임아웃이 전체를 막는다
   * (실측: 해석 속도가 분당 1건까지 떨어졌다). 분당 상한 + 동시 실행 수로 바꾼다.
   */
  private async throttled<T>(fn: () => Promise<T>): Promise<T> {
    const perMin = 240;
    const maxInflight = 5;
    while (true) {
      const now = Date.now();
      this.stamps = this.stamps.filter((t) => now - t < 60_000);
      if (this.stamps.length < perMin && this.inflight < maxInflight) break;
      await sleep(120);
    }
    this.stamps.push(Date.now());
    this.inflight++;
    try {
      return await fn();
    } finally {
      this.inflight--;
    }
  }

  getCached(addr: string): ResolvedAddr | undefined {
    return this.dbs.db.prepare('SELECT * FROM addr_cache WHERE addr = ?').get(addr) as ResolvedAddr;
  }

  async resolve(addr: string): Promise<ResolvedAddr> {
    const hit = this.getCached(addr);
    if (hit) return hit;

    const best = (pairs: any[]) =>
      pairs.reduce((a, b) => ((a?.liquidity?.usd ?? 0) >= (b?.liquidity?.usd ?? 0) ? a : b));

    const save = (status: ResolvedAddr['status'], p?: any): ResolvedAddr => {
      const rec: ResolvedAddr = {
        addr,
        status,
        chain: p?.chainId ?? null,
        token_addr: p?.baseToken?.address ?? null,
        symbol: p?.baseToken?.symbol ?? null,
        name: p?.baseToken?.name ?? null,
        pair_addr: p?.pairAddress ?? null,
        liq_usd: p?.liquidity?.usd ?? null,
        checked_at: Math.floor(Date.now() / 1000),
      };
      this.dbs.db
        .prepare(
          `INSERT OR REPLACE INTO addr_cache
           (addr,status,chain,token_addr,symbol,name,pair_addr,liq_usd,checked_at)
           VALUES (@addr,@status,@chain,@token_addr,@symbol,@name,@pair_addr,@liq_usd,@checked_at)`,
        )
        .run(rec);
      return rec;
    };

    const byToken = await this.throttled(() => fetchJson<any>(DEX_TOKEN + addr));
    if (byToken?.pairs?.length) return save('token', best(byToken.pairs));

    const bySearch = await this.throttled(() => fetchJson<any>(DEX_SEARCH + addr));
    const lo = addr.toLowerCase();
    const hitPairs = (bySearch?.pairs ?? []).filter(
      (p: any) =>
        p?.pairAddress?.toLowerCase() === lo || p?.baseToken?.address?.toLowerCase() === lo,
    );
    if (hitPairs.length) return save('pair', best(hitPairs));

    return save('none');
  }

  /** 토큰 메타 (차트·카드용). 캐시에 pair가 있으면 그대로 쓴다. */
  meta(chain: string, tokenAddr: string) {
    return this.dbs.db
      .prepare(
        `SELECT chain, token_addr AS address, symbol, name, pair_addr AS pair, liq_usd
         FROM addr_cache WHERE chain = ? AND LOWER(token_addr) = LOWER(?)
         ORDER BY (status = 'token') DESC, liq_usd DESC LIMIT 1`,
      )
      .get(chain, tokenAddr);
  }

  /** 캐시가 오래된 토큰의 유동성·가격 갱신 */
  async refresh(chain: string, tokenAddr: string) {
    const d = await this.throttled(() => fetchJson<any>(DEX_TOKEN + tokenAddr));
    const pairs = (d?.pairs ?? []).filter((p: any) => p.chainId === chain);
    if (!pairs.length) return null;
    const p = pairs.reduce((a: any, b: any) =>
      (a?.liquidity?.usd ?? 0) >= (b?.liquidity?.usd ?? 0) ? a : b,
    );
    this.dbs.db
      .prepare('UPDATE addr_cache SET liq_usd = ?, pair_addr = ?, checked_at = ? WHERE LOWER(token_addr) = LOWER(?)')
      .run(p.liquidity?.usd ?? null, p.pairAddress, Math.floor(Date.now() / 1000), tokenAddr);
    return p;
  }
}
