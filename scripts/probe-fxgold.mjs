#!/usr/bin/env node
/*
 * probe-fxgold.mjs — 환율·국제 금 원천이 지금 무엇을 주는가
 *
 * 무역보험공사(연합인포맥스)와 네이버는 이 앱을 만드는 컨테이너에서 막혀 있어
 * GitHub 러너에서 돌린다. 아무것도 커밋하지 않고 로그로만 남긴다.
 *   .github/workflows/probe-fxgold.yml → Actions 에서 Run workflow
 *
 * 보는 것
 *   1) 배포된 /api/fxgold 가 실제로 내려 주는 것
 *   2) fxgold.js 로 두 원천을 직접 받은 결과
 *   3) 원천 원문 앞부분 — 모양이 바뀌었으면 여기서 보인다(픽스처 갱신용)
 *
 * ── 확인해 둔 사실 (2026-09-28) ────────────────────────────────────────────
 *  환율  POST ksureapi.einfomax.co.kr/requestsubject
 *        Referer 없이 부르면 200 에 빈 배열. USD/JPY·EUR/USD·USD/CNY 는
 *        2024-03-28 에 멈춰 있어 청하지 않는다.
 *  금    GET api.stock.naver.com/marketindex/metals/GCcv1 (+ /prices)
 *        COMEX 금 선물 최근월물, 10분 지연. 워커에서 받아진다.
 *        (한국금거래소 koreagoldx.co.kr 는 러너와 Cloudflare 워커 모두 403 이라 버렸다.)
 */
import { fetchFx, fetchGold, FX_ENDPOINT, FX_PAIRS, NAVER_GOLD } from '../fxgold.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const line = (t) => console.log('\n' + '═'.repeat(78) + '\n▶ ' + t);
async function raw(url, opt = {}) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, opt);
    return { status: res.status, ctype: res.headers.get('content-type'), text: await res.text(), ms: Date.now() - t0 };
  } catch (e) { return { status: 0, text: String(e && (e.cause && e.cause.message || e.message)), ms: Date.now() - t0 }; }
}

line('배포된 /api/fxgold');
{
  const r = await raw('https://dokkaebi.lodostheory.workers.dev/api/fxgold?t=' + Date.now(), { headers: { 'User-Agent': UA } });
  console.log(`  → ${r.status} · ${r.ctype} · ${r.ms}ms`);
  try {
    const j = JSON.parse(r.text);
    console.log('  환율: ' + (j.fx.rows ? j.fx.rows.map((x) => `${x.pair} ${x.base}`).join(' · ') + ` (${j.fx.rows[0].at})` : '실패 — ' + j.fx.error));
    console.log('  금:   ' + (j.gold.price ? `${j.gold.price} ${j.gold.unit} · ${j.gold.change} (${j.gold.ratio}%) · ${j.gold.at} · 최근 종가 ${(j.gold.daily || []).length}일` : '실패 — ' + j.gold.error));
  } catch { console.log(r.text.slice(0, 500)); }
}

line('배포된 /api/gold-history');
{
  const r = await raw('https://dokkaebi.lodostheory.workers.dev/api/gold-history?t=' + Date.now(), { headers: { 'User-Agent': UA } });
  console.log(`  → ${r.status} · ${r.ctype} · ${r.ms}ms`);
  try {
    const j = JSON.parse(r.text);
    console.log(j.rows ? `  ${j.rows.length}거래일 · ${j.rows[0].date} ${j.rows[0].close} … ${j.rows[j.rows.length - 1].date} ${j.rows[j.rows.length - 1].close} · partial ${j.partial}` : '  실패 — ' + (j.detail || j.error));
  } catch { console.log(r.text.slice(0, 300)); }
}

line('fxgold.js 로 직접');
try {
  for (const r of await fetchFx()) console.log(`  ${r.pair.padEnd(8)} ${String(r.base).padStart(10)}  ${r.change}  ${r.at}${r.stale ? '  (오래됨)' : ''}`);
} catch (e) { console.log('  환율 실패: ' + e.message); }
try {
  const g = await fetchGold();
  console.log(`  국제 금 ${g.price} ${g.unit} · ${g.change} (${g.ratio}%) · ${g.at} · ${g.contract} · ${g.delay}`);
  for (const d of g.daily) console.log(`    ${d.date}  ${d.close}  ${d.change}`);
} catch (e) { console.log('  금 실패: ' + e.message); }

line('원천 원문 앞부분');
{
  const body = FX_PAIRS.map((p) => 'param%5B%5D=' + encodeURIComponent(p.code)).join('&');
  const r = await raw(FX_ENDPOINT, { method: 'POST', body, headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Referer: 'https://ksureapi.einfomax.co.kr/v2/datafeed/ksure/exchange1.html' } });
  console.log(`  환율 → ${r.status} · ${r.text.length}자\n  ${r.text.slice(0, 1500)}`);
  const g = await raw(NAVER_GOLD, { headers: { 'User-Agent': UA, Referer: 'https://m.stock.naver.com/marketindex/metals/GCcv1' } });
  console.log(`  금 → ${g.status} · ${g.text.length}자\n  ${g.text.slice(0, 1500)}`);
}
