import type { Metadata } from "next";
import Link from "next/link";
import MarketSidebar from "@/components/MarketSidebar";
import Nav from "@/components/Nav";
import Footer from "@/components/Footer";
import { SITE } from "@/site.config";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://soran.news"),
  title: SITE.title,
  description: SITE.description,
  openGraph: {
    title: SITE.title,
    description: SITE.description,
    siteName: SITE.name,
    type: "website",
    locale: "ko_KR",
    images: [{ url: "/og.png", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE.title,
    description: SITE.description,
    images: ["/og.png"],
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <head>
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css"
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@300;400;600;700&display=swap"
        />
        {/* 첫 페인트 전에 저장된 테마 적용 (FOUC 방지). ?theme= 쿼리로 강제도 가능 */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var q=new URLSearchParams(location.search).get("theme");var t=q||localStorage.getItem("theme");if(t==="light")document.documentElement.dataset.theme="light";}catch(e){}`,
          }}
        />
      </head>
      <body>
        <header className="header">
          <div className="container header-inner">
            <Link href="/" className="brand" aria-label="소란 홈">
              <span className="dot" />
              {SITE.name} <span className="brand-en">{SITE.nameEn}</span>
              {SITE.beta && <sup className="brand-beta">BETA</sup>}
            </Link>
            <Nav />
          </div>
        </header>
        <MarketSidebar />
        {children}
        <Footer />
      </body>
    </html>
  );
}
