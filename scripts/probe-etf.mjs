#!/usr/bin/env node
/* 임시 진단: 네이버 시세가 ETF 코드를 주는가 · ETF 목록 · 영문 섞인 코드가 있는가 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const get = async (url, ref) => {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: ref || 'https://finance.naver.com/' } });
  const buf = Buffer.from(await r.arrayBuffer());
  const ct = r.headers.get('content-type') || '';
  let text; try { text = new TextDecoder(/euc-kr/i.test(ct) ? 'euc-kr' : 'utf-8').decode(buf); } catch { text = buf.toString('utf8'); }
  return { status: r.status, ct, text };
};
// 1) ETF 목록
const L = await get('https://finance.naver.com/api/sise/etfItemList.nhn?etfType=0&targetColumn=market_sum&sortOrder=desc', 'https://finance.naver.com/sise/etf.naver');
console.log(`ETF 목록 → ${L.status} · ${L.ct} · ${L.text.length}자`);
let list = [];
try { list = JSON.parse(L.text).result.etfItemList; } catch (e) { console.log(L.text.slice(0, 300)); }
const codes = list.map((x) => x.itemcode);
const alpha = list.filter((x) => !/^\d{6}$/.test(x.itemcode));
console.log(`ETF ${list.length}개 · 숫자 6자리가 아닌 코드 ${alpha.length}개`);
console.log('키: ' + Object.keys(list[0] || {}).join(','));
console.log('시가총액 상위 5: ' + list.slice(0, 5).map((x) => `${x.itemcode} ${x.itemname}`).join(' | '));
console.log('영문 섞인 코드 예: ' + alpha.slice(0, 8).map((x) => `${x.itemcode} ${x.itemname}`).join(' | '));
console.log('@@ETF0@@' + JSON.stringify(list.slice(0, 3)) + '@@END@@');
// 2) 실시간 — 숫자 코드 둘 + 영문 섞인 코드 하나
const sample = ['069500', '360750', ...(alpha[0] ? [alpha[0].itemcode] : [])];
const R = await get(`https://polling.finance.naver.com/api/realtime/domestic/stock/${sample.join(',')}`);
console.log(`\n실시간 ${sample.join(',')} → ${R.status} · ${R.text.length}자`);
try { const j = JSON.parse(R.text); for (const d of j.datas) console.log(`  ${d.itemCode} ${d.stockName} ${d.closePrice} ${d.compareToPreviousPrice && d.compareToPreviousPrice.text} ${d.marketStatus} · stockEndType=${d.stockEndType} · nav=${d.nav || '-'}`); } catch { console.log(R.text.slice(0, 400)); }
console.log('@@RT@@' + R.text.slice(0, 3000) + '@@END@@');
// 3) 일별 시세(siseJson) — 1년치 받아지는가
for (const c of sample) {
  const S = await get(`https://api.finance.naver.com/siseJson.naver?symbol=${c}&requestType=1&startTime=20251201&endTime=20261203&timeframe=day`, `https://finance.naver.com/item/main.naver?code=${c}`);
  const rows = (S.text.match(/\["\d{8}"/g) || []).length;
  console.log(`siseJson ${c} → ${S.status} · ${rows}일 · 끝: ${S.text.trim().split('\n').slice(-2, -1)[0] || ''}`);
}
// 4) 투자자별(외국인) — ETF 도 주는가
const T = await get('https://m.stock.naver.com/api/stock/069500/trend', 'https://m.stock.naver.com/domestic/stock/069500/total');
console.log(`\ntrend 069500 → ${T.status} · ${T.text.slice(0, 200)}`);
