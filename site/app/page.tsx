import BriefView from "@/components/BriefView";
import { latestBrief } from "@/lib/briefs";

export default function Home() {
  const brief = latestBrief();
  if (!brief) {
    return (
      <main className="container">
        <section className="hero">
          <h1>아직 브리핑이 없습니다</h1>
          <p className="sub">publish.py로 첫 브리핑을 생성하세요.</p>
        </section>
      </main>
    );
  }
  return <BriefView brief={brief} />;
}
