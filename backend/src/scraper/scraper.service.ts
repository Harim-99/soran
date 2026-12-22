import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { DatabaseService } from '../database/database.service';
import { ChannelsService } from '../channels/channels.service';
import { MentionsService, NewMention } from '../mentions/mentions.service';
import { EventsGateway } from '../events/events.gateway';
import { fetchText, fetchTextMany, transportState } from '../common/http';
import { parsePreview, previewUrl, PreviewMessage } from './telegram-preview';

/**
 * 공개 채널 폴링기.
 *
 * 폴링 지연은 데이터를 오염시키지 않는다. 텔레그램이 게시물의 진짜 타임스탬프를 주므로
 * "누가 먼저 언급했나"는 폴링 주기와 무관하게 정확하다. 주기는 화면 갱신 속도만 좌우한다.
 *
 * 순회는 배치로 돈다. 전 채널이 같은 호스트라 한 연결을 재사용하는 편이
 * 채널마다 요청을 새로 여는 것보다 훨씬 싸다 (실측: 개별 요청 방식은 217채널에서 DNS 고갈).
 */
@Injectable()
export class ScraperService implements OnModuleInit {
  private readonly log = new Logger(ScraperService.name);
  private running = false;
  private lastSweep: any = null;

  constructor(
    private readonly config: ConfigService,
    private readonly dbs: DatabaseService,
    private readonly channels: ChannelsService,
    private readonly mentions: MentionsService,
    private readonly events: EventsGateway,
  ) {}

  onModuleInit() {
    const n = this.channels.list(true).length;
    this.log.log(`감시 채널 ${n}개, 주기 ${this.config.get('scrape.intervalSec')}초`);
  }

  status() {
    return {
      running: this.running,
      intervalSec: this.config.get('scrape.intervalSec'),
      channels: this.channels.list(true).length,
      lastSweep: this.lastSweep,
      transport: transportState(),
    };
  }

  @Interval('sweep', 30_000)
  async scheduled() {
    const every = this.config.get<number>('scrape.intervalSec') * 1000;
    if (this.lastSweep && Date.now() - this.lastSweep.at < every) return;
    await this.sweep();
  }

  /** 전 채널 1회 순회. 최신 페이지만 배치로 받아 새 메시지만 색인한다. */
  async sweep() {
    if (this.running) return this.lastSweep;
    this.running = true;
    const t0 = Date.now();
    let newMessages = 0;
    let failed = 0;
    const allNew: NewMention[] = [];

    try {
      const list = this.channels.list(true);
      const pages = await fetchTextMany(list.map((c) => previewUrl(c.username)));

      for (let i = 0; i < list.length; i++) {
        const html = pages[i];
        if (!html) {
          failed++;
          continue;
        }
        try {
          const r = await this.ingest(list[i].username, parsePreview(html));
          newMessages += r.newMessages;
          allNew.push(...r.newMentions);
        } catch (e) {
          failed++;
          this.log.warn(`${list[i].username} 색인 실패: ${e.message}${e.cause?.code ? ` (${e.cause.code})` : ''}`);
        }
      }
    } finally {
      this.running = false;
    }

    this.lastSweep = {
      at: Date.now(),
      channels: this.channels.list(true).length,
      failed,
      newMessages,
      newMentions: allNew.length,
      ms: Date.now() - t0,
    };
    if (allNew.length) {
      this.log.log(`새 언급 ${allNew.length}건: ${allNew.map((m) => `${m.symbol}@${m.channel}`).join(', ')}`);
    }
    this.events.emitSweep(this.lastSweep);
    return this.lastSweep;
  }

  /**
   * 페이지 하나치 메시지를 저장하고 새 것만 색인한다.
   * 오래된 메시지부터 처리해 최초 언급 순서를 보존한다.
   */
  private async ingest(username: string, msgs: PreviewMessage[]) {
    const newMentions: NewMention[] = [];
    if (!msgs.length) return { newMessages: 0, newMentions };

    const known = new Set<number>(
      this.dbs.db
        .prepare('SELECT msg_id FROM messages WHERE channel = ?')
        .all(username)
        .map((r: any) => r.msg_id),
    );
    const insert = this.dbs.db.prepare(
      'INSERT OR REPLACE INTO messages (channel,msg_id,ts,text,links) VALUES (?,?,?,?,?)',
    );
    const tx = this.dbs.db.transaction((rows: PreviewMessage[]) => {
      for (const m of rows) insert.run(m.channel, m.msgId, m.ts, m.text, JSON.stringify(m.links));
    });
    tx(msgs);

    const fresh = msgs.filter((m) => !known.has(m.msgId)).sort((a, b) => a.msgId - b.msgId);
    for (const m of fresh) {
      for (const n of await this.mentions.indexMessage(m)) {
        newMentions.push(n);
        this.events.emitMention(n);
      }
    }

    // 새 CA가 확인됐으면 그 채널의 과거 티커 단독 언급을 소급 연결
    if (newMentions.some((m) => m.via === 'ca' || m.via === 'link')) {
      this.mentions.relinkTickers(username);
    }

    const maxId = Math.max(...msgs.map((m) => m.msgId));
    const maxTs = msgs.reduce((a, m) => (m.ts && (!a || m.ts > a) ? m.ts : a), null as string | null);
    this.channels.markSeen(username, maxId, maxTs);

    return { newMessages: fresh.length, newMentions };
  }

  /** 채널 하나를 과거로 페이징하며 백필 */
  async backfill(username: string, pages = 20) {
    let before: number | undefined;
    let newMessages = 0;
    const newMentions: NewMention[] = [];

    for (let p = 0; p < pages; p++) {
      let html: string;
      try {
        html = await fetchText(previewUrl(username, before));
      } catch (e) {
        // 비공개 전환·이름 변경이면 t.me가 302를 준다. 500 대신 사유를 기록하고 끝낸다
        this.channels.markPreviewError(username, e.message);
        return { newMessages, newMentions: newMentions.length, error: `프리뷰 없음: ${e.message}` };
      }
      const msgs = parsePreview(html);
      if (!msgs.length) break;
      this.channels.markPreviewError(username, null);
      const r = await this.ingest(username, msgs);
      newMessages += r.newMessages;
      newMentions.push(...r.newMentions);
      const min = Math.min(...msgs.map((m) => m.msgId));
      if (before !== undefined && min >= before) break;
      before = min;
    }
    return { newMessages, newMentions: newMentions.length };
  }
}
