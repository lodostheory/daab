#!/usr/bin/env node
/*
 * fetch-sectors.mjs — 종목별 업종(sector) 채우기
 *
 * 네이버 금융의 '업종' 분류를 받아 universe.json 의 sector 를 채운다.
 *
 *   1) https://finance.naver.com/sise/sise_group.naver?type=upjong
 *      → 업종 79개의 (no, 이름)
 *   2) https://finance.naver.com/sise/sise_group_detail.naver?type=upjong&no=<no>
 *      → 그 업종에 속한 종목코드들
 *
 * 종목별 API 를 299번 두드리는 대신 업종 79번만 부르면 전체 매핑이 나온다.
 *
 * 응답이 EUC-KR 이라 그대로 읽으면 한글이 깨진다. TextDecoder 로 디코딩한다.
 *
 * 사용법
 *   node scripts/fetch-sectors.mjs
 *   node scripts/fetch-sectors.mjs --dry-run   # 파일을 쓰지 않고 결과만 출력
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNIVERSE = path.join(ROOT, 'dokkaebi', 'data', 'universe.json');

const has = (n) => process.argv.includes('--' + n);
const arg = (n, fb) => { const i = process.argv.indexOf('--' + n); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fb; };
const DRY = has('dry-run');
const DELAY_MS = Number(arg('delay', '250'));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const BASE = 'https://finance.naver.com/sise/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getHtml(url, referer) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: referer } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new TextDecoder('euc-kr').decode(Buffer.from(await res.arrayBuffer()));
}

/** 업종 목록 (no, 이름) */
async function fetchGroups() {
  const html = await getHtml(`${BASE}sise_group.naver?type=upjong`, 'https://finance.naver.com/');
  const rows = [...html.matchAll(/sise_group_detail\.naver\?type=upjong&no=(\d+)"[^>]*>([^<]+)</g)]
    .map((m) => ({ no: m[1], name: m[2].trim() }));
  // 같은 업종이 두 번 걸리는 경우(링크가 중복) 대비
  const seen = new Set();
  return rows.filter((r) => !seen.has(r.no) && seen.add(r.no));
}

/** 한 업종에 속한 종목코드 */
async function fetchGroupCodes(no) {
  const url = `${BASE}sise_group_detail.naver?type=upjong&no=${no}`;
  const html = await getHtml(url, `${BASE}sise_group.naver?type=upjong`);
  // 종목 표의 링크만 고른다. 페이지 안의 다른 code= 링크가 섞이지 않도록 경로까지 맞춘다.
  const codes = [...html.matchAll(/href="\/item\/main\.naver\?code=(\d{6})"/g)].map((m) => m[1]);
  const paged = /page=2/.test(html);
  return { codes: [...new Set(codes)], paged };
}

async function main() {
  const uni = JSON.parse(await readFile(UNIVERSE, 'utf8'));
  const need = new Set(uni.stocks.map((s) => s.code));
  console.log(`유니버스 ${uni.stocks.length}종목 · 업종 있음 ${uni.stocks.filter((s) => s.sector).length}\n`);

  const groups = await fetchGroups();
  console.log(`업종 ${groups.length}개 발견\n`);
  if (!groups.length) throw new Error('업종 목록을 읽지 못했습니다 (페이지 구조가 바뀌었을 수 있습니다)');

  const sectorOf = new Map();   // code → 업종명
  const dup = [];
  let pagedWarn = 0;

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    try {
      const { codes, paged } = await fetchGroupCodes(g.no);
      if (paged) pagedWarn++;
      let hit = 0;
      for (const c of codes) {
        if (!need.has(c)) continue;           // 우리 유니버스에 없는 종목은 무시
        if (sectorOf.has(c)) { dup.push(`${c}: ${sectorOf.get(c)} / ${g.name}`); continue; }
        sectorOf.set(c, g.name);
        hit++;
      }
      process.stdout.write(`  [${String(i + 1).padStart(2)}/${groups.length}] ${g.name.padEnd(22)} 종목 ${String(codes.length).padStart(4)} · 유니버스 일치 ${hit}\n`);
    } catch (e) {
      console.log(`  [${i + 1}/${groups.length}] ${g.name} — 실패: ${e.message}`);
    }
    if (i < groups.length - 1) await sleep(DELAY_MS);
  }

  let filled = 0, changed = 0;
  for (const s of uni.stocks) {
    const sec = sectorOf.get(s.code);
    if (!sec) continue;
    if (!s.sector) filled++;
    else if (s.sector !== sec) changed++;
    s.sector = sec;
  }
  const missing = uni.stocks.filter((s) => !s.sector);

  console.log(`\n${'─'.repeat(56)}`);
  console.log(`업종 채움 ${filled}종목 · 기존값 갱신 ${changed}종목 · 여전히 없음 ${missing.length}종목`);
  if (missing.length) console.log(`  없음: ${missing.map((s) => `${s.name}(${s.code})`).join(', ')}`);
  if (dup.length) console.log(`  ⚠ 두 업종에 걸친 종목 ${dup.length}개 (먼저 나온 쪽 사용): ${dup.slice(0, 5).join(' | ')}`);
  if (pagedWarn) console.log(`  ⚠ 2페이지가 있는 업종 ${pagedWarn}개 — 일부 종목을 놓쳤을 수 있습니다`);

  const bySector = {};
  for (const s of uni.stocks) if (s.sector) bySector[s.sector] = (bySector[s.sector] || 0) + 1;
  const top = Object.entries(bySector).sort((a, b) => b[1] - a[1]).slice(0, 10);
  console.log(`  상위 업종: ${top.map(([k, v]) => `${k} ${v}`).join(', ')}`);

  if (DRY) { console.log('\ndry-run — 파일을 쓰지 않았습니다.'); return; }
  await writeFile(UNIVERSE, JSON.stringify(uni, null, 2) + '\n', 'utf8');
  console.log(`\n✅ ${path.relative(ROOT, UNIVERSE)} 저장`);
}

main().catch((e) => { console.error('실패:', e.message); process.exit(1); });
