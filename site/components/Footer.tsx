"use client";

import { usePathname } from "next/navigation";
import { SITE } from "@/site.config";

/** 로케일 인식 푸터: /en 경로면 영문 디스클레이머·브랜드 표기 */
export default function Footer() {
  const en = (usePathname() || "").startsWith("/en");
  return (
    <footer className="footer">
      <div className="container">
        <p>{en ? SITE.disclaimerEn : SITE.disclaimer}</p>
        <p style={{ marginTop: 8 }}>
          © {new Date().getFullYear()} {en ? SITE.nameEn : SITE.name} ·{" "}
          <a
            href="https://x.com/99_harim"
            target="_blank"
            rel="noopener noreferrer"
            className="footer-x"
          >
            🐦 @99_harim
          </a>
        </p>
      </div>
    </footer>
  );
}
