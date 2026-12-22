"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import ThemeToggle from "./ThemeToggle";

export default function Nav() {
  const path = usePathname() || "/";
  const isEn = path.startsWith("/en");
  const other = isEn ? path.replace(/^\/en\/?/, "/") : `/en${path === "/" ? "/" : path}`;
  const [open, setOpen] = useState(false);

  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  const menuLinks = (onClick?: () => void) => (
    <>
      <Link href={isEn ? "/en/" : "/"} onClick={onClick}>
        {isEn ? "Today" : "오늘"}
      </Link>
      <Link href={isEn ? "/en/archive/" : "/archive/"} onClick={onClick}>
        {isEn ? "Archive" : "지난 브리핑"}
      </Link>
      <Link href={isEn ? "/en/search/" : "/search/"} onClick={onClick}>
        {isEn ? "Search" : "검색"}
      </Link>
    </>
  );

  return (
    <>
      {/* 데스크톱: 인라인 메뉴 (기존) */}
      <nav className="nav nav-desktop">
        {menuLinks()}
        <Link href={other} className="lang-toggle">
          {isEn ? "KR" : "EN"}
        </Link>
        <ThemeToggle />
      </nav>

      {/* 모바일: 오른쪽에 EN · 테마 · 메뉴 순으로 한 줄 */}
      <div className="nav-right">
        <Link href={other} className="lang-toggle">
          {isEn ? "KR" : "EN"}
        </Link>
        <ThemeToggle />
        <button
          className="nav-burger"
          aria-label="메뉴"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <span />
          <span />
          <span />
        </button>
      </div>

      {/* 모바일 슬라이드 드로어 */}
      <div className={`nav-scrim${open ? " on" : ""}`} onClick={() => setOpen(false)} />
      <nav className={`nav-drawer${open ? " on" : ""}`} aria-hidden={!open}>
        <button className="nav-close" aria-label="닫기" onClick={() => setOpen(false)}>
          ×
        </button>
        {menuLinks(() => setOpen(false))}
      </nav>
    </>
  );
}
