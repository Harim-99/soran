import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { TokensService } from '../tokens/tokens.service';
import { addressCandidates, tickerCandidates } from './extract';
import type { PreviewMessage } from '../scraper/telegram-preview';

export interface NewMention {
  channel: string;
  msgId: number;
  ts: string;
  chain: string;
  tokenAddr: string;
  symbol: string;
  via: 'ca' | 'link' | 'ticker';
  permalink: string;
}

@Injectable()
export class MentionsService {
  private readonly log = new Logger(MentionsService.name);

  constructor(
    private readonly dbs: DatabaseService,
    private readonly tokens: TokensService,
  ) {}

  private get db() {
    return this.dbs.db;
  }

  /** 메시지 하나를 색인. 새로 생긴 언급만 돌려준다 (웹소켓 푸시용). */
  async indexMessage(m: PreviewMessage): Promise<NewMention[]> {
    const fresh: NewMention[] = [];
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO mentions (channel,msg_id,ts,chain,token_addr,symbol,via)
       VALUES (?,?,?,?,?,?,?)`,
    );

    for (const { addr, via } of addressCandidates(m.text, m.links)) {
      const r = await this.tokens.resolve(addr);
      if (r.status === 'none' || !r.token_addr) continue;
      const res = ins.run(m.channel, m.msgId, m.ts, r.chain, r.token_addr, r.symbol, via);
      if (res.changes) {
        fresh.push(this.toNew(m, r.chain, r.token_addr, r.symbol, via));
      }
    }

    // 같은 채널에서 CA로 확인된 심볼만 티커로 연결한다. 전례 없는 티커는 건드리지 않는다
    for (const t of tickerCandidates(m.text)) {
      const hit = this.symbolMap(m.channel).get(t);
      if (!hit) continue;
      const res = ins.run(m.channel, m.msgId, m.ts, hit.chain, hit.token_addr, hit.symbol, 'ticker');
      if (res.changes) {
        fresh.push(this.toNew(m, hit.chain, hit.token_addr, hit.symbol, 'ticker'));
      }
    }
    return fresh;
  }

  private toNew(m: PreviewMessage, chain: string, tokenAddr: string, symbol: string, via: any): NewMention {
    return {
      channel: m.channel,
      msgId: m.msgId,
      ts: m.ts,
      chain,
      tokenAddr,
      symbol,
      via,
      permalink: `https://t.me/${m.channel}/${m.msgId}`,
    };
  }

  /** 채널별 심볼 매핑 (CA로 확인된 것만). 짧게 캐시해 폴링 중 재계산을 줄인다. */
  private symCache = new Map<string, { at: number; map: Map<string, any> }>();
  private symbolMap(channel: string) {
    const hit = this.symCache.get(channel);
    if (hit && Date.now() - hit.at < 60_000) return hit.map;
    const rows = this.db
      .prepare(
        `SELECT UPPER(m.symbol) AS sym, m.chain, m.token_addr, m.symbol
         FROM mentions m
         WHERE m.channel = ? AND m.via IN ('ca','link') AND m.symbol IS NOT NULL
         GROUP BY UPPER(m.symbol)`,
      )
      .all(channel) as any[];
    const map = new Map(rows.map((r) => [r.sym, r]));
    this.symCache.set(channel, { at: Date.now(), map });
    return map;
  }

  /**
   * 이미 저장된 메시지 중 아직 색인되지 않은 것을 처리 (백필·복구용).
   * 실시간 경로는 indexMessage를 직접 쓴다.
   */
  async indexPending(limit = 500): Promise<number> {
    const rows = this.db
      .prepare(
        `SELECT channel, msg_id, ts, text, links FROM messages m
         WHERE NOT EXISTS (SELECT 1 FROM mentions x WHERE x.channel=m.channel AND x.msg_id=m.msg_id)
         ORDER BY msg_id DESC LIMIT ?`,
      )
      .all(limit) as any[];
    let n = 0;
    for (const r of rows) {
      const got = await this.indexMessage({
        channel: r.channel,
        msgId: r.msg_id,
        ts: r.ts,
        text: r.text ?? '',
        links: JSON.parse(r.links ?? '[]'),
      });
      n += got.length;
    }
    return n;
  }

  /**
   * 티커 연결 재적용. 새 CA가 확인되면 그 이전 메시지의 티커 단독 언급까지
   * 소급해서 연결된다 (실측: MUCHWOW는 CA보다 14.2시간 먼저 티커로 불렸음).
   */
  relinkTickers(channel: string): number {
    const map = this.symbolMap(channel);
    if (!map.size) return 0;
    const rows = this.db
      .prepare('SELECT msg_id, ts, text FROM messages WHERE channel = ?')
      .all(channel) as any[];
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO mentions (channel,msg_id,ts,chain,token_addr,symbol,via)
       VALUES (?,?,?,?,?,?,'ticker')`,
    );
    let n = 0;
    const tx = this.db.transaction(() => {
      for (const r of rows) {
        for (const t of tickerCandidates(r.text ?? '')) {
          const hit = map.get(t);
          if (!hit) continue;
          n += ins.run(channel, r.msg_id, r.ts, hit.chain, hit.token_addr, hit.symbol).changes;
        }
      }
    });
    tx();
    return n;
  }

  // ------------------------------------------------------------ 조회

  /** 토큰별·채널별 최초 언급. 차트 위의 핑 하나가 여기 한 행이다. */
  firstMentions(opts: { chain?: string; channel?: string; hours?: number; limit?: number } = {}) {
    const w: string[] = [];
    const a: any[] = [];
    if (opts.chain) { w.push('chain = ?'); a.push(opts.chain); }
    if (opts.channel) { w.push('channel = ?'); a.push(opts.channel); }
    if (opts.hours) { w.push(`ts >= datetime('now', ?)`); a.push(`-${opts.hours} hours`); }
    const where = w.length ? `WHERE ${w.join(' AND ')}` : '';
    a.push(opts.limit ?? 200);
    return this.db
      .prepare(
        `SELECT m.chain, m.token_addr AS tokenAddr, m.symbol, m.channel,
                MIN(m.ts) AS firstTs, MIN(m.msg_id) AS firstMsgId, COUNT(*) AS mentions,
                MIN(CASE WHEN m.via IN ('ca','link') THEN m.ts END) AS firstCaTs,
                c.tier, c.title AS channelTitle, c.avatar_url AS avatar
         FROM mentions m LEFT JOIN channels c ON c.username = m.channel
         ${where}
         GROUP BY m.chain, m.token_addr, m.channel
         ORDER BY firstTs DESC LIMIT ?`,
      )
      .all(...a)
      .map((r: any) => ({ ...r, permalink: `https://t.me/${r.channel}/${r.firstMsgId}` }));
  }

  /** 토큰 하나의 핑 목록: 채널별 최초 언급을 시간순으로. 1등이 맨 앞. */
  pings(chain: string, tokenAddr: string) {
    const rows = this.db
      .prepare(
        `SELECT m.channel, MIN(m.ts) AS ts, MIN(m.msg_id) AS msgId, COUNT(*) AS mentions,
                MIN(m.via) AS via, c.title, c.tier, c.avatar_url AS avatar, c.members
         FROM mentions m LEFT JOIN channels c ON c.username = m.channel
         WHERE m.chain = ? AND LOWER(m.token_addr) = LOWER(?)
         GROUP BY m.channel ORDER BY ts ASC`,
      )
      .all(chain, tokenAddr) as any[];
    const t0 = rows[0]?.ts ? Date.parse(rows[0].ts) : null;
    return rows.map((r, i) => ({
      ...r,
      rank: i + 1,
      leadSec: t0 ? Math.round((Date.parse(r.ts) - t0) / 1000) : null,
      permalink: `https://t.me/${r.channel}/${r.msgId}`,
      text: this.db
        .prepare('SELECT text FROM messages WHERE channel=? AND msg_id=?')
        .get(r.channel, r.msgId)?.['text'],
    }));
  }

  /** 최근 언급 흐름 (피드) */
  recent(limit = 50) {
    return this.db
      .prepare(
        `SELECT m.*, c.title, c.tier, c.avatar_url AS avatar
         FROM mentions m LEFT JOIN channels c ON c.username = m.channel
         ORDER BY m.ts DESC LIMIT ?`,
      )
      .all(limit)
      .map((r: any) => ({ ...r, permalink: `https://t.me/${r.channel}/${r.msg_id}` }));
  }

  /**
   * 채널 선행성 리더보드.
   * 뉴스봇은 기계적으로 거의 항상 먼저라 알파가 아니다. 뉴스봇 최초 언급을 기준선으로 두고,
   * 그보다 앞선 채널만 진짜 선행으로 센다.
   */
  leaderboard(hours = 168) {
    // 기간으로 언급을 자르면 창 밖에서 먼저 외친 채널이 사라져 2등이 1등으로 둔갑한다.
    // 언급은 전 기간을 다 읽고, "최초 언급이 창 안에 드는 토큰"만 남긴다
    const rows = this.db
      .prepare(
        `SELECT m.chain, m.token_addr, m.channel, MIN(m.ts) AS ts, c.tier
         FROM mentions m LEFT JOIN channels c ON c.username = m.channel
         GROUP BY m.chain, m.token_addr, m.channel`,
      )
      .all() as any[];

    const cutoff = Date.now() - hours * 3600_000;
    const byToken = new Map<string, any[]>();
    for (const r of rows) {
      const k = `${r.chain}:${r.token_addr}`;
      if (!byToken.has(k)) byToken.set(k, []);
      byToken.get(k).push(r);
    }
    for (const [k, list] of byToken) {
      const first = Math.min(...list.map((r) => Date.parse(r.ts)));
      if (first < cutoff) byToken.delete(k);
    }

    const stat = new Map<string, any>();
    const touch = (ch: string, tier: string) => {
      if (!stat.has(ch)) {
        stat.set(ch, { channel: ch, tier, tokens: 0, contested: 0, firsts: 0, beatNewsbot: 0, leads: [] });
      }
      return stat.get(ch);
    };

    for (const [, list] of byToken) {
      list.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
      // 한 채널만 언급한 토큰은 자동으로 1등이라 순위에 의미가 없다.
      // 두 채널 이상이 붙은 토큰에서만 선착순을 센다
      const isContested = list.length > 1;
      const baseline = list.find((r) => r.tier === 'newsbot');
      const t0 = Date.parse(list[0].ts);

      list.forEach((r, i) => {
        const s = touch(r.channel, r.tier);
        s.tokens++;
        if (!isContested) return;
        s.contested++;
        if (i === 0) s.firsts++;
        if (baseline && r.channel !== baseline.channel && Date.parse(r.ts) < Date.parse(baseline.ts)) {
          s.beatNewsbot++;
        }
        s.leads.push(Math.round((Date.parse(r.ts) - t0) / 1000));
      });
    }

    const median = (xs: number[]) => {
      if (!xs.length) return null;
      const s = [...xs].sort((a, b) => a - b);
      return s[Math.floor(s.length / 2)];
    };
    return [...stat.values()]
      .map((s) => ({
        channel: s.channel,
        tier: s.tier,
        tokens: s.tokens,
        contested: s.contested,
        firsts: s.firsts,
        winRate: s.contested ? Math.round((s.firsts / s.contested) * 100) : null,
        beatNewsbot: s.beatNewsbot,
        medianLagSec: median(s.leads),
      }))
      .sort(
        (a, b) =>
          b.firsts - a.firsts ||
          (b.winRate ?? -1) - (a.winRate ?? -1) ||
          (a.medianLagSec ?? 1e9) - (b.medianLagSec ?? 1e9),
      );
  }

  stats() {
    const one = (q: string) => Object.values(this.db.prepare(q).get() ?? {})[0];
    return {
      channels: one('SELECT COUNT(*) FROM channels WHERE enabled=1'),
      messages: one('SELECT COUNT(*) FROM messages'),
      mentions: one('SELECT COUNT(*) FROM mentions'),
      tokens: one('SELECT COUNT(DISTINCT chain || token_addr) FROM mentions'),
      lastMessageTs: one('SELECT MAX(ts) FROM messages'),
    };
  }
}
