import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { fetchText } from '../common/http';
import { parseChannelMeta, previewUrl } from '../scraper/telegram-preview';

export type Tier = 'call' | 'kr_influencer' | 'global_influencer' | 'newsbot' | 'project' | 'unknown';

export interface Channel {
  username: string;
  title?: string;
  tier: Tier;
  members?: number;
  enabled: number;
  last_msg_id?: number;
  last_seen_at?: number;
  avatar_url?: string;
}

@Injectable()
export class ChannelsService {
  private readonly log = new Logger(ChannelsService.name);

  constructor(private readonly dbs: DatabaseService) {}

  private get db() {
    return this.dbs.db;
  }

  list(onlyEnabled = false): Channel[] {
    const q = onlyEnabled
      ? 'SELECT * FROM channels WHERE enabled = 1 ORDER BY tier, username'
      : 'SELECT * FROM channels ORDER BY tier, username';
    return this.db.prepare(q).all() as Channel[];
  }

  get(username: string): Channel {
    return this.db.prepare('SELECT * FROM channels WHERE username = ?').get(username) as Channel;
  }

  upsert(c: Partial<Channel> & { username: string }) {
    this.db
      .prepare(
        `INSERT INTO channels (username,title,tier,members,enabled,avatar_url)
         VALUES (@username,@title,@tier,@members,@enabled,@avatar_url)
         ON CONFLICT(username) DO UPDATE SET
           title = COALESCE(excluded.title, channels.title),
           tier = COALESCE(excluded.tier, channels.tier),
           members = COALESCE(excluded.members, channels.members),
           enabled = COALESCE(excluded.enabled, channels.enabled),
           avatar_url = COALESCE(excluded.avatar_url, channels.avatar_url)`,
      )
      .run({
        username: c.username,
        title: c.title ?? null,
        tier: c.tier ?? 'unknown',
        members: c.members ?? null,
        enabled: c.enabled ?? 1,
        avatar_url: c.avatar_url ?? null,
      });
    return this.get(c.username);
  }

  setEnabled(username: string, enabled: boolean) {
    this.db.prepare('UPDATE channels SET enabled = ? WHERE username = ?').run(enabled ? 1 : 0, username);
    return this.get(username);
  }

  markSeen(username: string, lastMsgId: number, lastMsgTs?: string) {
    this.db
      .prepare(
        `UPDATE channels SET last_msg_id = ?, last_seen_at = ?,
         last_msg_ts = COALESCE(?, last_msg_ts) WHERE username = ?`,
      )
      .run(lastMsgId, Math.floor(Date.now() / 1000), lastMsgTs ?? null, username);
  }

  /**
   * 프리뷰가 멈춘 채널 (게시물은 계속 올라오는데 웹 프리뷰가 갱신되지 않는 경우가 있다).
   * 조용한 채널과 구분해야 "왜 핑이 안 뜨지"를 오해하지 않는다.
   */
  stale(days = 7): Channel[] {
    const cut = new Date(Date.now() - days * 86400_000).toISOString();
    return this.db
      .prepare('SELECT * FROM channels WHERE enabled = 1 AND (last_msg_ts IS NULL OR last_msg_ts < ?) ORDER BY last_msg_ts')
      .all(cut) as Channel[];
  }

  markPreviewError(username: string, err: string | null) {
    this.db.prepare('UPDATE channels SET preview_error = ? WHERE username = ?').run(err, username);
  }

  /** 프리뷰 헤더에서 제목·아바타·구독자 수를 채운다. 핑 아이콘이 여기서 나온다. */
  async hydrate(username: string) {
    try {
      const meta = parseChannelMeta(await fetchText(previewUrl(username)));
      if (!meta.title && !meta.avatar) return null;
      return this.upsert({ username, title: meta.title, avatar_url: meta.avatar, members: meta.members });
    } catch (e) {
      this.log.warn(`${username} 메타 수집 실패: ${e.message}`);
      return null;
    }
  }
}
