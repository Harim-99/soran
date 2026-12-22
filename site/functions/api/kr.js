// 국내 시세 프록시 (브라우저 CORS 우회용 Cloudflare Pages Function)
// KOSPI·삼성전자·SK하이닉스(네이버 실시간) + USD/KRW(두나무 환율)
const NAVER = "https://polling.finance.naver.com/api/realtime/domestic";
const WORLD = "https://polling.finance.naver.com/api/realtime/worldstock/index";

export async function onRequest() {
  const targets = {
    kospi: `${NAVER}/index/KOSPI`,
    samsung: `${NAVER}/stock/005930`,
    hynix: `${NAVER}/stock/000660`,
    nasdaq: `${WORLD}/.IXIC`,
    dow: `${WORLD}/.DJI`,
    spx: `${WORLD}/.INX`,
  };
  const out = {};

  await Promise.all(
    Object.entries(targets).map(async ([key, url]) => {
      try {
        const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" } });
        const j = await r.json();
        const d = j?.datas?.[0];
        if (d?.closePrice) {
          out[key] = {
            price: parseFloat(String(d.closePrice).replace(/,/g, "")),
            change: parseFloat(d.fluctuationsRatio),
          };
        }
      } catch {}
    })
  );

  try {
    const r = await fetch(
      "https://m.stock.naver.com/front-api/marketIndex/prices?category=exchange&reutersCode=FX_USDKRW&page=1&pageSize=10",
      { headers: { "user-agent": "Mozilla/5.0" } }
    );
    const j = await r.json();
    const fx = j?.result?.[0];
    if (fx?.closePrice) {
      const sign = fx.fluctuationsType?.name === "FALLING" ? -1 : 1;
      out.usdkrw = {
        price: parseFloat(String(fx.closePrice).replace(/,/g, "")),
        change: sign * Math.abs(parseFloat(fx.fluctuationsRatio)),
      };
    }
  } catch {}

  return new Response(JSON.stringify(out), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=25",
    },
  });
}
