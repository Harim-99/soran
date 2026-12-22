"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";

type Q = { price: number; change?: number; night?: boolean; hl?: string };

const usd = (n: number) =>
  "$" + n.toLocaleString("en-US", { maximumFractionDigits: n >= 1000 ? 0 : 2 });
const krw = (n: number) =>
  "₩" + n.toLocaleString("ko-KR", { maximumFractionDigits: n < 10000 ? 1 : 0 });

/* KRX 정규장: 평일 09:00~15:30 KST. 그 외(NXT 프리 08~09시·애프터 15:30~20시, 야간, 주말)는
   하이퍼리퀴드 주식퍼프 × 환율을 쓴다. 퍼프가 NXT와 차익으로 붙어 있어 사실상 실시간 프록시. */
function krxRegularOpen(): boolean {
  const kst = new Date(Date.now() + 9 * 3600_000);
  const day = kst.getUTCDay();
  const mins = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  return day >= 1 && day <= 5 && mins >= 540 && mins < 930;
}

/* 값이 바뀌면 이전 값에서 새 값까지 굴러가는 카운트업 */
function useRolling(value?: number, ms = 800) {
  const [disp, setDisp] = useState<number | undefined>(value);
  const prevRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (value === undefined) return;
    const from = prevRef.current ?? value;
    prevRef.current = value;
    if (from === value) {
      setDisp(value);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / ms);
      const eased = 1 - Math.pow(1 - p, 3);
      setDisp(from + (value - from) * eased);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return disp;
}

/* 변동 방향 플래시 (키를 바꿔 애니메이션 재시작) */
function useFlash(value?: number): [string, number] {
  const prev = useRef<number | undefined>(undefined);
  const [s, setS] = useState({ cls: "", k: 0 });
  useEffect(() => {
    if (value === undefined) return;
    if (prev.current !== undefined && value !== prev.current) {
      const up = value > prev.current;
      setS((old) => ({ cls: up ? "chg-up" : "chg-down", k: old.k + 1 }));
    }
    prev.current = value;
  }, [value]);
  return [s.cls, s.k];
}

function Row({ label, tag, q, fmt }: { label: string; tag?: string; q?: Q; fmt: (n: number) => string }) {
  const disp = useRolling(q?.price);
  const [cls, k] = useFlash(q?.price);
  if (!q || disp === undefined) return null;
  return (
    <div className="ms-row">
      <span className="ms-label">
        {label}
        {tag && <i className="ms-tag">{tag}</i>}
        {q.night && q.hl && (
          <a
            className="ms-night"
            href={`https://app.hyperliquid.xyz/trade/${q.hl}`}
            target="_blank"
            rel="noopener noreferrer"
            title="하이퍼리퀴드 야간 시세 (클릭하면 거래 페이지)"
          >
            HL&#8202;↗
          </a>
        )}
      </span>
      <span className="ms-val">
        <span key={k} className={`ms-price ${cls}`}>
          {fmt(disp)}
        </span>
        {q.change !== undefined && (
          <em className={q.change >= 0 ? "up" : "down"}>
            {q.change >= 0 ? "+" : ""}
            {q.change.toFixed(1)}%
          </em>
        )}
      </span>
    </div>
  );
}

export default function MarketSidebar() {
  const [d, setD] = useState<Record<string, Q>>({});
  const en = (usePathname() || "").startsWith("/en"); // 영문 페이지면 라벨도 영어로

  useEffect(() => {
    let alive = true;

    async function load() {
      const next: Record<string, Q> = {};
      const [binance, kr, upbit, hl] = await Promise.allSettled([
        fetch('https://api.binance.com/api/v3/ticker/24hr?symbols=["BTCUSDT","ETHUSDT"]').then(
          (r) => r.json()
        ),
        fetch("/api/kr").then((r) => r.json()),
        fetch("https://api.upbit.com/v1/ticker?markets=KRW-USDT").then((r) => r.json()),
        fetch("https://api.hyperliquid.xyz/info", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "allMids", dex: "xyz" }),
        }).then((r) => r.json()),
      ]);

      if (binance.status === "fulfilled")
        for (const t of binance.value) {
          next[t.symbol === "BTCUSDT" ? "btc" : "eth"] = {
            price: parseFloat(t.lastPrice),
            change: parseFloat(t.priceChangePercent),
          };
        }
      if (kr.status === "fulfilled") Object.assign(next, kr.value);
      if (upbit.status === "fulfilled" && upbit.value?.[0])
        next.usdtUp = {
          price: upbit.value[0].trade_price,
          change: upbit.value[0].signed_change_rate * 100,
        };

      if (!krxRegularOpen() && hl.status === "fulfilled" && next.usdkrw) {
        const fx = next.usdkrw.price;
        const mids = hl.value ?? {};
        const smsn = parseFloat(mids["xyz:SMSN"]);
        const skhx = parseFloat(mids["xyz:SKHX"]);
        if (smsn) {
          const p = smsn * fx;
          next.samsung = {
            price: p,
            change: next.samsung ? (p / next.samsung.price - 1) * 100 : undefined,
            night: true,
            hl: "SMSN",
          };
        }
        if (skhx) {
          const p = skhx * fx;
          next.hynix = {
            price: p,
            change: next.hynix ? (p / next.hynix.price - 1) * 100 : undefined,
            night: true,
            hl: "SKHX",
          };
        }
      }

      if (alive) setD(next);
    }

    load();
    const t = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const kimp =
    d.usdtUp && d.usdkrw ? (d.usdtUp.price / d.usdkrw.price - 1) * 100 : undefined;
  const kimpDisp = useRolling(kimp);
  const [kimpCls, kimpK] = useFlash(kimp);

  if (!Object.keys(d).length) return null;

  return (
    <aside className="market-side" aria-label={en ? "Market prices" : "시장 시세"}>
      <p className="ms-title">MARKETS</p>
      <Row label="BTC" q={d.btc} fmt={usd} />
      <Row label="ETH" q={d.eth} fmt={usd} />
      <Row label="USDT/KRW" tag={en ? "Upbit" : "업비트"} q={d.usdtUp} fmt={krw} />
      <Row label="USD/KRW" q={d.usdkrw} fmt={(n) => n.toFixed(1)} />
      {kimpDisp !== undefined && (
        <div className="ms-row ms-kimp">
          <span className="ms-label">{en ? "USDT Premium" : "테더 김프"}</span>
          <span className="ms-val">
            <em key={kimpK} className={`${kimpDisp >= 0 ? "up" : "down"} ${kimpCls}`}>
              {kimpDisp >= 0 ? "+" : ""}
              {kimpDisp.toFixed(2)}%
            </em>
          </span>
        </div>
      )}
      <p className="ms-title" style={{ marginTop: 14 }}>
        KOREA
      </p>
      <Row label="KOSPI" q={d.kospi} fmt={(n) => n.toLocaleString("ko-KR", { maximumFractionDigits: 1 })} />
      <Row label={en ? "Samsung Elec" : "삼성전자"} q={d.samsung} fmt={krw} />
      <Row label={en ? "SK Hynix" : "SK하이닉스"} q={d.hynix} fmt={krw} />
      <p className="ms-title" style={{ marginTop: 14 }}>
        US
      </p>
      <Row label={en ? "NASDAQ" : "나스닥"} q={d.nasdaq} fmt={(n) => n.toLocaleString("en-US", { maximumFractionDigits: 1 })} />
      <Row label={en ? "Dow Jones" : "다우존스"} q={d.dow} fmt={(n) => n.toLocaleString("en-US", { maximumFractionDigits: 1 })} />
      <Row label="S&P 500" q={d.spx} fmt={(n) => n.toLocaleString("en-US", { maximumFractionDigits: 1 })} />
      <p className="ms-foot">
        {en ? "Change: 24h (crypto) · prev close (stocks)" : "변동률: 코인 24시간 · 주식 전일 대비"}
      </p>
    </aside>
  );
}
