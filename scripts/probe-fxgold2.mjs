#!/usr/bin/env node
/* 임시 진단: 국제 금 일별 종가 페이지 넘기기 · 픽스처용 원문 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const G = 'https://api.stock.naver.com/marketindex/metals/GCcv1/prices';
const H = { 'User-Agent': UA, Referer: 'https://m.stock.naver.com/marketindex/metals/GCcv1' };
for (let p = 1; p <= 7; p++) {
  const r = await fetch(`${G}?page=${p}&pageSize=60`, { headers: H });
  const x = await r.text();
  let n = '-', first = '', last = '';
  try { const j = JSON.parse(x); n = j.length; first = j[0] && j[0].localTradedAt; last = j.length && j[j.length - 1].localTradedAt; } catch {}
  console.log(`page ${p} → ${r.status} · ${n}개 · ${first} … ${last}`);
  if (p <= 5) console.log(`@@P${p}@@` + x + '@@END@@');
}
