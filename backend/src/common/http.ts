import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Logger } from '@nestjs/common';

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const log = new Logger('http');

/**
 * 전송 계층.
 *
 * 기본은 네이티브 fetch지만, 호스트에 따라 undici 연결만 막히는 경우가 있다
 * (실측 2026-09-11: 같은 머신에서 t.me는 node fetch가 ETIMEDOUT, curl은 200.
 *  GeckoTerminal·Dexscreener는 node fetch 정상). 그래서 오리진별로 한 번 실패하면
 * curl로 갈아타고 그 선택을 기억한다. 매 요청마다 타임아웃을 기다리지 않기 위함이다.
 *
 * FETCH_TRANSPORT=curl 로 전부 강제할 수도 있다.
 */
type Transport = 'native' | 'curl';
const preferred = new Map<string, Transport>();

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function curlGet(url: string, timeoutSec = 10): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      'curl',
      ['-sS', '-A', UA, '-H', 'accept: text/html,application/json', '--compressed',
       '--max-time', String(timeoutSec), '-w', '\n%{http_code}', url],
      { maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(err);
        const cut = stdout.lastIndexOf('\n');
        resolve({ status: parseInt(stdout.slice(cut + 1), 10) || 0, body: stdout.slice(0, cut) });
      },
    );
  });
}

async function nativeGet(url: string): Promise<{ status: number; body: string }> {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'text/html,application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  return { status: res.status, body: await res.text() };
}

async function once(url: string): Promise<{ status: number; body: string }> {
  const origin = originOf(url);
  const forced = process.env.FETCH_TRANSPORT as Transport | undefined;
  const mode = forced ?? preferred.get(origin) ?? 'native';

  if (mode === 'curl') return curlGet(url);

  try {
    return await nativeGet(url);
  } catch (e) {
    // 연결 자체가 막힌 경우에만 갈아탄다. HTTP 상태 오류는 그대로 올린다
    const code = (e as any)?.cause?.code;
    if (!code || !['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
      throw e;
    }
    log.warn(`${origin}: node fetch ${code}, curl로 전환`);
    preferred.set(origin, 'curl');
    return curlGet(url);
  }
}

export async function fetchText(url: string, tries = 2): Promise<string> {
  let last: any;
  for (let i = 0; i < tries; i++) {
    try {
      const { status, body } = await once(url);
      if (status === 429) {
        await sleep(3000 * (i + 1));
        continue;
      }
      if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
      return body;
    } catch (e) {
      last = e;
      if (i === tries - 1) break;
      await sleep(800 * 2 ** i + Math.random() * 500);
    }
  }
  throw last ?? new Error('요청 실패');
}

export async function fetchJson<T = any>(url: string, tries = 2): Promise<T | null> {
  try {
    return JSON.parse(await fetchText(url, tries)) as T;
  } catch {
    return null;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 동시성 제한 실행기. 결과 순서는 입력 순서를 따른다. */
export async function pooled<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async (_, w) => {
    await sleep(w * 120); // 동시 시작을 흩뿌려 커넥션 폭주를 막는다
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * 여러 URL을 한 번에. 같은 호스트면 curl 한 프로세스가 커넥션을 재사용하므로
 * TLS 핸드셰이크와 DNS 조회가 URL 수만큼 반복되지 않는다.
 *
 * 실측 2026-09-11: 채널마다 curl을 띄우니 217개에서 DNS가 고갈돼
 * "Resolving timed out after 1708s"가 났다. 배치가 이 문제의 해법이다.
 */
export async function fetchTextMany(urls: string[], chunk = 25): Promise<(string | null)[]> {
  if (!urls.length) return [];
  const origin = originOf(urls[0]);
  const forced = process.env.FETCH_TRANSPORT as Transport | undefined;
  const mode = forced ?? preferred.get(origin) ?? 'native';

  if (mode !== 'curl') {
    // 네이티브가 살아 있으면 기존 경로. 한 건이라도 연결이 막히면 curl로 승격된다
    return pooled(urls, 5, async (u) => {
      try {
        return await fetchText(u, 2);
      } catch {
        return null;
      }
    });
  }

  const out: (string | null)[] = new Array(urls.length).fill(null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'soran-fetch-'));
  try {
    for (let start = 0; start < urls.length; start += chunk) {
      const slice = urls.slice(start, start + chunk);
      const args = ['-sS', '-A', UA, '-H', 'accept: text/html', '--compressed', '--max-time', '30'];
      slice.forEach((u, i) => args.push('-o', path.join(dir, `${start + i}.html`), u));
      await new Promise<void>((resolve) => {
        // 일부 URL이 실패해도 나머지는 파일로 떨어지므로 에러를 삼키고 결과로 판단한다
        execFile('curl', args, { maxBuffer: 64 * 1024 * 1024 }, () => resolve());
      });
      slice.forEach((_, i) => {
        const f = path.join(dir, `${start + i}.html`);
        try {
          const body = fs.readFileSync(f, 'utf-8');
          if (body.length > 200) out[start + i] = body;
        } catch {
          /* 실패한 URL은 null로 남긴다 */
        }
      });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

/** 진단용: 오리진별로 어떤 전송을 쓰고 있는지 */
export function transportState() {
  return { forced: process.env.FETCH_TRANSPORT ?? null, byOrigin: Object.fromEntries(preferred) };
}
