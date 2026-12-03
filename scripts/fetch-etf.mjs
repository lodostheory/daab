#!/usr/bin/env node
/*
 * fetch-etf.mjs — 상장 ETF 목록(코드·이름)을 받아 dokkaebi/data/etf.json 에 둔다
 *
 * ⭐ 관심종목에서 ETF 를 이름으로 고르게 하려는 것이다. 시세는 여기서 받지 않는다 —
 * 1,200개 가까운 ETF 의 일별 시세를 저장소에 쌓으면 60MB 가 넘는다. 시세는 관심종목에
 * 담은 것만 워커(/api/history)가 그때그때 받는다.
 *
 *   GET https://finance.naver.com/api/sise/etfItemList.nhn   (EUC-KR, JSON)
 *   → { result: { etfItemList: [ { itemcode, itemname, etfTabCode, nowVal, … } ] } }
 *
 * 2026-12-03 러너에서 받아 본 것: 1,194개, 그중 340개는 0167A0 처럼 영문이 섞인
 * 코드다(새로 상장한 것들). 시가총액 순으로 온다.
 *
 * 매 거래일 시세 수집(update-prices.yml)이 함께 부른다. 목록이 바뀌었을 때만 파일을
 * 다시 쓴다 — 날짜만 바뀐 파일로 매일 커밋을 늘리지 않는다.
 *
 * 실행: node scripts/fetch-etf.mjs
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEST = path.join(ROOT, 'dokkaebi', 'data', 'etf.json');
const URL_ = 'https://finance.naver.com/api/sise/etfItemList.nhn?etfType=0&targetColumn=market_sum&sortOrder=desc';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

/** KRX 단축코드: 6자리, 숫자로 시작, 숫자·영문 대문자 (예: 069500, 0167A0) */
export const CODE_RE = /^\d[0-9A-Z]{5}$/;

/** 이보다 적게 오면 모양이 바뀐 것으로 보고 덮어쓰지 않는다 — 빈 목록으로 검색을 지우지 않게 */
export const MIN_ETFS = 500;

/** etfTabCode → 갈래 (네이버 ETF 화면의 탭) */
const KIND = { 1: '국내 시장지수', 2: '국내 업종/테마', 3: '국내 파생', 4: '해외 주식', 5: '원자재', 6: '채권', 7: '기타' };

/** 응답 → [{code, name, kind}] (시가총액 순 그대로, 코드가 이상한 줄은 버린다) */
export function parseEtfList(json) {
  const list = json && json.result && Array.isArray(json.result.etfItemList) ? json.result.etfItemList : [];
  const out = [];
  const seen = new Set();
  for (const x of list) {
    const code = String((x && x.itemcode) || '').trim().toUpperCase();
    const name = String((x && x.itemname) || '').trim();
    if (!CODE_RE.test(code) || !name || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, name, kind: KIND[x.etfTabCode] || '' });
  }
  return out;
}

async function main() {
  const res = await fetch(URL_, { headers: { 'User-Agent': UA, Referer: 'https://finance.naver.com/sise/etf.naver' } });
  if (!res.ok) throw new Error('ETF 목록 HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  const etfs = parseEtfList(JSON.parse(new TextDecoder('euc-kr').decode(buf)));
  if (etfs.length < MIN_ETFS) throw new Error(`ETF 가 ${etfs.length}개뿐입니다 — 응답 모양이 바뀌었을 수 있어 덮어쓰지 않습니다`);

  let prev = null;
  try { prev = JSON.parse(await readFile(DEST, 'utf8')); } catch { /* 처음 */ }
  if (prev && JSON.stringify(prev.etfs) === JSON.stringify(etfs)) {
    console.log(`ETF ${etfs.length}개 — 바뀐 것 없음, 그대로 둔다`);
    return;
  }
  const kst = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  await writeFile(DEST, JSON.stringify({ updated: kst, source: 'naver etfItemList', count: etfs.length, etfs }) + '\n');
  const alpha = etfs.filter((e) => !/^\d{6}$/.test(e.code)).length;
  console.log(`ETF ${etfs.length}개 저장 (영문 섞인 코드 ${alpha}개) → ${path.relative(ROOT, DEST)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('ETF 목록 실패:', e.message); process.exit(1); });
}
