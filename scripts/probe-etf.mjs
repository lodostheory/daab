#!/usr/bin/env node
/* 임시: ETF 일별 시세 원문(픽스처용) */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
for (const c of ['069500', '0167A0']) {
  const r = await fetch(`https://api.finance.naver.com/siseJson.naver?symbol=${c}&requestType=1&startTime=20261117&endTime=20261203&timeframe=day`, { headers: { 'User-Agent': UA, Referer: `https://finance.naver.com/item/main.naver?code=${c}` } });
  const t = await r.text();
  console.log(`${c} → ${r.status} · ${r.headers.get('content-type')} · ${t.length}`);
  console.log(`@@${c}@@` + t + '@@END@@');
}
const p = await fetch('https://polling.finance.naver.com/api/realtime/domestic/stock/069500,0167A0', { headers: { 'User-Agent': UA, Referer: 'https://finance.naver.com/' } });
console.log('@@RT@@' + (await p.text()) + '@@END@@');
