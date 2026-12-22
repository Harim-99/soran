/**
 * 공개 채널 웹 프리뷰(t.me/s/<채널>) 파서.
 *
 * 텔레그램 계정·세션을 쓰지 않으므로 digest.py 사이클과 충돌하지 않는다.
 * 방송 채널만 프리뷰가 열리고, 그룹(채팅방)은 열리지 않는다. 대상 한정이 구조적으로 보장된다.
 */
export interface PreviewMessage {
  channel: string;
  msgId: number;
  ts: string | null;
  text: string;
  links: string[];
}

function stripTags(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    // 텔레그램은 $를 &#036; 처럼 숫자 엔티티로 내보낸다. 안 풀면 $TICKER 추출이 통째로 실패한다
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .trim();
}

export function parsePreview(html: string): PreviewMessage[] {
  const out: PreviewMessage[] = [];
  const blocks = html.split(/(?=<div class="tgme_widget_message[ "])/);
  for (const b of blocks) {
    const post = /data-post="([^"]+)\/(\d+)"/.exec(b);
    if (!post) continue;
    const time = /datetime="([^"]+)"/.exec(b);
    const body = /<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(b);
    const links = [...b.matchAll(/href="([^"]+)"/g)]
      .map((m) => m[1].replace(/&amp;/g, '&'))
      .filter((u) => !u.includes('t.me'));
    out.push({
      channel: post[1],
      msgId: parseInt(post[2], 10),
      ts: time ? time[1] : null,
      text: body ? stripTags(body[1]) : '',
      links: [...new Set(links)],
    });
  }
  return out;
}

export function previewUrl(channel: string, before?: number): string {
  const base = `https://t.me/s/${encodeURIComponent(channel)}`;
  return before ? `${base}?before=${before}` : base;
}

/** 채널 아바타는 프리뷰 헤더에 있다. 핑 아이콘으로 그대로 쓴다. */
export function parseChannelMeta(html: string): { title?: string; avatar?: string; members?: number } {
  const title = /<div class="tgme_channel_info_header_title"[^>]*><span[^>]*>([^<]+)</.exec(html);
  const avatar = /<i class="tgme_page_photo_image[^"]*"[^>]*>\s*<img src="([^"]+)"/.exec(html)
    ?? /<img class="tgme_page_photo_image" src="([^"]+)"/.exec(html);
  const members = /([\d\s,]+)\s*(?:subscribers|members|구독자)/i.exec(html);
  return {
    title: title ? stripTags(title[1]) : undefined,
    avatar: avatar ? avatar[1] : undefined,
    members: members ? parseInt(members[1].replace(/[^\d]/g, ''), 10) : undefined,
  };
}
