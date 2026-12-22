/**
 * rooms.md(list_rooms.py 산출물)에서 "채널" 행만 골라 채널 레지스트리를 시드한다.
 * 그룹(채팅방)은 귀속이 개인 단위라 대상에서 제외한다.
 *
 *   npx ts-node src/scripts/seed-channels.ts ../rooms.md
 */
import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';

type Tier = 'call' | 'kr_influencer' | 'global_influencer' | 'newsbot' | 'project' | 'unknown';

/** 이름만 보고 찍는 초안. 리더보드 기준선(뉴스봇)만 정확하면 나머지는 나중에 고쳐도 된다 */
function guessTier(title: string, username: string): Tier {
  const s = `${title} ${username}`.toLowerCase();
  if (/(news|feed|listing|alert|tracker|bot|scanner)/.test(s)) return 'newsbot';
  if (/(announce|announcement|공지|official|ann\b)/.test(s)) return 'project';
  if (/(call|gem|degen|ape|alpha|signal)/.test(s)) return 'call';
  if (/[가-힣]/.test(title)) return 'kr_influencer';
  return 'global_influencer';
}

const mdPath = process.argv[2] ?? path.join(__dirname, '../../../rooms.md');
const dbPath = process.env.DATABASE_PATH ?? './data/mentions.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);
db.exec(`CREATE TABLE IF NOT EXISTS channels (
  username TEXT PRIMARY KEY, title TEXT, tier TEXT DEFAULT 'unknown', members INTEGER,
  enabled INTEGER DEFAULT 1, last_msg_id INTEGER, last_seen_at INTEGER, avatar_url TEXT)`);

const up = db.prepare(
  `INSERT INTO channels (username,title,tier,members,enabled) VALUES (?,?,?,?,1)
   ON CONFLICT(username) DO UPDATE SET title=excluded.title, members=excluded.members`,
);

let n = 0;
let skipped = 0;
for (const line of fs.readFileSync(mdPath, 'utf-8').split('\n')) {
  if (!line.startsWith('|') || line.startsWith('|---') || line.includes('방 이름')) continue;
  const c = line.split('|').map((x) => x.trim());
  if (c.length < 5) continue;
  const [, title, kind, members, link] = c;
  if (kind !== '채널') { skipped++; continue; }          // 그룹 제외
  const u = /t\.me\/([A-Za-z0-9_]+)/.exec(link ?? '');
  if (!u) { skipped++; continue; }                        // 비공개(링크 없음) 제외
  up.run(u[1], title, guessTier(title, u[1]), parseInt(members, 10) || null);
  n++;
}

const byTier = db.prepare('SELECT tier, COUNT(*) n FROM channels GROUP BY tier ORDER BY n DESC').all();
console.log(`시드 ${n}개 채널 (제외 ${skipped}: 그룹·비공개)`);
for (const t of byTier as any[]) console.log(`  ${t.tier}: ${t.n}`);
