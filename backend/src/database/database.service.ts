import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';

/**
 * 스키마는 파이썬 프로토타입(mention_index.py)과 호환된다.
 * 기존 mentions.db를 그대로 DATABASE_PATH로 지정하면 이어서 쓸 수 있다.
 */
@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  db: Database.Database;

  constructor(private readonly config: ConfigService) {}

  onModuleInit() {
    const dbPath = this.config.get<string>('databasePath');
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('busy_timeout = 5000');
    this.init();
  }

  onModuleDestroy() {
    this.db?.close();
  }

  private init() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS channels (
        username    TEXT PRIMARY KEY,
        title       TEXT,
        tier        TEXT DEFAULT 'unknown',   -- call | kr_influencer | global_influencer | newsbot | project
        members     INTEGER,
        enabled     INTEGER DEFAULT 1,
        last_msg_id INTEGER,
        last_seen_at INTEGER,
        avatar_url  TEXT
      );

      CREATE TABLE IF NOT EXISTS messages (
        channel TEXT NOT NULL,
        msg_id  INTEGER NOT NULL,
        ts      TEXT,
        text    TEXT,
        links   TEXT,
        PRIMARY KEY (channel, msg_id)
      );
      CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(ts);

      CREATE TABLE IF NOT EXISTS addr_cache (
        addr       TEXT PRIMARY KEY,
        status     TEXT NOT NULL,            -- token | pair | none
        chain      TEXT,
        token_addr TEXT,
        symbol     TEXT,
        name       TEXT,
        pair_addr  TEXT,
        liq_usd    REAL,
        checked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_addr_token ON addr_cache(token_addr);

      CREATE TABLE IF NOT EXISTS mentions (
        channel    TEXT NOT NULL,
        msg_id     INTEGER NOT NULL,
        ts         TEXT,
        chain      TEXT NOT NULL,
        token_addr TEXT NOT NULL,
        symbol     TEXT,
        via        TEXT,                     -- ca | link | ticker
        PRIMARY KEY (channel, msg_id, chain, token_addr)
      );
      CREATE INDEX IF NOT EXISTS idx_mentions_token ON mentions(chain, token_addr, ts);
      CREATE INDEX IF NOT EXISTS idx_mentions_ts ON mentions(ts);

      CREATE TABLE IF NOT EXISTS candles (
        chain      TEXT NOT NULL,
        pair_addr  TEXT NOT NULL,
        tf         TEXT NOT NULL,            -- 1m | 5m | 15m | 1h | 4h | 1d
        ts         INTEGER NOT NULL,         -- unix sec, 봉 시작
        o REAL, h REAL, l REAL, c REAL, v REAL,
        PRIMARY KEY (chain, pair_addr, tf, ts)
      );
    `);

    // 마이그레이션: 채널 프리뷰의 최신 게시물 시각 (프리뷰가 멈춘 채널 감지용)
    const cols = this.db.prepare('PRAGMA table_info(channels)').all() as any[];
    if (!cols.some((c) => c.name === 'last_msg_ts')) {
      this.db.exec('ALTER TABLE channels ADD COLUMN last_msg_ts TEXT');
    }
    // 프리뷰가 막힌 채널 (비공개 전환·이름 변경 시 t.me가 302를 준다)
    if (!cols.some((c) => c.name === 'preview_error')) {
      this.db.exec('ALTER TABLE channels ADD COLUMN preview_error TEXT');
    }
  }
}
