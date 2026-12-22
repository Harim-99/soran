/** 메시지에서 컨트랙트 주소·티커 후보를 뽑는다. */

// EVM은 대소문자 무관이라 본문·링크 어디서 나와도 유효
const RE_EVM = /0x[0-9a-fA-F]{40}/g;
// 솔라나 base58은 대소문자를 구분한다. URL 경로는 소문자화되는 경우가 있어 본문에서만 뽑고,
// 전부 소문자인 후보는 URL에서 흘러온 죽은 주소로 보고 버린다 (실측 확인)
// 솔라나 민트는 사실상 43~44자다. 32자까지 받으면 잡문자열이 쏟아지고
// 그 후보 하나가 Dexscreener 호출 두 번(토큰 조회 + search)을 태운다
const RE_SOL = /\b[1-9A-HJ-NP-Za-km-z]{43,44}\b/g;
const RE_TICKER = /\$([A-Za-z][A-Za-z0-9]{1,14})\b/g;

/** 금액·메이저 티커로 자주 쓰여 밈코 심볼로 오인되는 것 */
export const TICKER_STOP = new Set([
  'usd', 'usdt', 'usdc', 'eth', 'btc', 'sol', 'bnb', 'k', 'm', 'b', 'x',
]);

export type AddrVia = 'ca' | 'link';

export function addressCandidates(text: string, links: string[]): { addr: string; via: AddrVia }[] {
  const blob = `${text} ${links.join(' ')}`;
  const seen = new Set<string>();
  const out: { addr: string; via: AddrVia }[] = [];

  for (const m of blob.matchAll(RE_EVM)) {
    const a = m[0];
    if (seen.has(a.toLowerCase())) continue;
    seen.add(a.toLowerCase());
    out.push({ addr: a, via: text.includes(a) ? 'ca' : 'link' });
  }
  for (const m of text.matchAll(RE_SOL)) {
    const a = m[0];
    if (a.startsWith('0x') || /^\d+$/.test(a)) continue;
    if (a === a.toLowerCase()) continue; // 소문자화된 죽은 주소
    if (seen.has(a)) continue;
    seen.add(a);
    out.push({ addr: a, via: 'ca' });
  }
  return out;
}

export function tickerCandidates(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(RE_TICKER)) {
    const t = m[1];
    if (TICKER_STOP.has(t.toLowerCase())) continue;
    out.add(t.toUpperCase());
  }
  return [...out];
}
