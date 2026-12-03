#!/usr/bin/env node
/* 임시 진단: 베트남 동·호주 달러 환율 코드, 국제 금 1년치 종가를 받을 수 있는가 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const EI = 'https://ksureapi.einfomax.co.kr';
const codes = ['CURR@VNDKRW@KEB', 'CURR@AUDKRW@KEB', 'CURR@USDKRW@KEB', 'CURR@VNDKRW@KFB', 'CURR@AUDKRW@KFB', 'CURR@GBPKRW@KEB', 'CURR@HKDKRW@KEB'];
const body = codes.map((p) => 'param%5B%5D=' + encodeURIComponent(p)).join('&');
const r = await fetch(EI + '/requestsubject', { method: 'POST', body, headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Referer: EI + '/v2/datafeed/ksure/exchange1.html', Origin: EI } });
const t = await r.text();
console.log('FX → ' + r.status + ' · ' + t.length);
console.log('@@FX@@' + t + '@@END@@');
// 인포맥스 화면의 다른 통화 목록 — exchange 페이지들에 어떤 코드가 있는가
for (const pg of ['exchange2.html', 'exchange4.html', 'exchange5.html']) {
  const h = await fetch(EI + '/v2/datafeed/ksure/' + pg, { headers: { 'User-Agent': UA } });
  const x = await h.text();
  console.log(`\n${pg} → ${h.status} ${x.length} · 코드: ${[...new Set(x.match(/[A-Z]{6}/g) || [])].join(' ')}`);
}
const G = 'https://api.stock.naver.com/marketindex/metals/GCcv1/prices';
for (const q of ['?page=1&pageSize=300', '?page=1&pageSize=100', '?page=3&pageSize=100', '?page=1&pageSize=60']) {
  const g = await fetch(G + q, { headers: { 'User-Agent': UA, Referer: 'https://m.stock.naver.com/marketindex/metals/GCcv1' } });
  const x = await g.text();
  let n = '-', first = '', last = '';
  try { const j = JSON.parse(x); n = j.length; first = j[0] && j[0].localTradedAt; last = j[j.length - 1] && j[j.length - 1].localTradedAt; } catch {}
  console.log(`\nGOLD ${q} → ${g.status} · ${n}개 · ${first} … ${last}${n === '-' ? ' · ' + x.slice(0, 300) : ''}`);
}
