// 빌드 전 실행: data/briefs*, briefs-en의 모든 주제를 검색 인덱스로 뽑아
// public/search-index.json에 저장. /search 페이지가 클라이언트에서 이걸 읽어 필터링한다.
import fs from "fs";
import path from "path";

const root = process.cwd();

function editionOf(b) {
  if (b.edition) return b.edition;
  const hh = parseInt(b.generated_at?.split(" ")[1]?.split(":")[0] ?? "9", 10);
  return hh < 12 ? "morning" : "evening";
}

function collect(locale) {
  const dir = path.join(root, "data", locale === "en" ? "briefs-en" : "briefs");
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const slug = f.replace(/\.json$/, "");
    let b;
    try {
      b = JSON.parse(fs.readFileSync(path.join(dir, f), "utf-8"));
    } catch {
      continue;
    }
    const edition = editionOf(b);
    for (const t of [...(b.topics ?? []), ...(b.minor ?? [])]) {
      out.push({
        slug,
        locale,
        date: b.date ?? slug.slice(0, 10),
        edition,
        topic: t.topic,
        summary: t.summary,
        keywords: t.keywords ?? [],
        heat: t.heat ?? 1,
      });
    }
  }
  return out;
}

const index = [...collect("ko"), ...collect("en")];
const pub = path.join(root, "public");
fs.mkdirSync(pub, { recursive: true });
fs.writeFileSync(path.join(pub, "search-index.json"), JSON.stringify(index));
console.log(`search-index.json: ${index.length} entries`);
