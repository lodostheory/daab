#!/usr/bin/env node
/*
 * should-collect.mjs — 지금 시세를 받을 때인가
 *
 * 수집 워크플로는 여러 길로 깨어난다. 예약 네 번(16:30·18:30·20:30·22:30 KST),
 * 알림 워크플로가 끝날 때, 그리고 손으로 돌릴 때. GitHub 의 예약은 늦거나 통째로
 * 빠지므로 일부러 넉넉히 걸어 둔 것이고, 그만큼 겹쳐 뜬다. 무엇을 하고 무엇을
 * 그냥 보낼지는 여기서 한 번만 정한다 — 셸에 흩어 두면 고칠 때마다 손으로
 * 확인해야 하고, 그러다 '장중에 받은 거래량을 그날 종가 순위로 보여 주는' 것
 * 같은 일이 조용히 지나간다.
 *
 * 하루에 두 번 받을 일이 있다. 종가·거래량은 장 마감 직후에 오지만, 투자자별
 * 순매수(외국인·기관·개인)는 저녁에야 올라온다. 실측한 것이 그렇다 —
 * 2026-09-22 16:23 KST 수집에서 네이버가 준 마지막 줄은 09-21 이었고, 같은 날
 * 17:33 에도 그대로였다. 전날은 23:33 에 그날 줄이 있었다. 그래서 마감 직후에
 * 한 번 받아 종가를 채우고, 저녁에 투자자별만 한 번 더 받아 메운다.
 *
 * 판정(위에서부터, 먼저 걸리는 것이 이긴다)
 *   1. 손으로 돌렸으면(workflow_dispatch) 무조건 다 받는다. 일부러 돌린 것이다.
 *   2. 장중(09:00~15:40)이면 그만둔다. 그때 받으면 그 시각까지의 거래량이
 *      '그날 거래량' 으로 박히는데, 화면은 그것을 종가 기준 순위인 양 보여 준다.
 *   3. 종가도 투자자별도 오늘 것이면 그만둔다 — 다 들어와 있다.
 *   4. 종가는 오늘 것인데 투자자별만 어제 것이면, 저녁(18:00 이후)에 투자자별만
 *      받는다. 그 전에는 받아 봐야 없으므로 그만둔다.
 *   5. 오늘 장 마감 뒤에 이미 받아 봤는데 종가가 오늘 것이 아니면 그만둔다.
 *      휴장일에 여섯 번씩 300종목을 다시 받지 않기 위해서다.
 *   6. 그 밖에는 다 받는다. 자료가 없을 때, 어제 것이 빠졌을 때, 새벽일 때 모두
 *      받는 쪽이다 — 늦게라도 메우는 것이 비어 있는 것보다 낫다.
 *
 * 쓰임
 *   node scripts/should-collect.mjs --event schedule
 *     → 사람이 읽을 줄을 찍고, GITHUB_OUTPUT 이 있으면 skip=true|false 를 적는다.
 */

import { readFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'dokkaebi', 'data');

/** 장 마감(15:30) + 정리 10분. 이 시각을 넘겨야 그날 종가·거래량이 굳는다. */
export const SETTLED_MIN = 15 * 60 + 40;

/**
 * 투자자별 순매수를 받으러 갈 만한 시각(18:00). 그 전에는 네이버에 그날 줄이
 * 없다 — 16:23 과 17:33 에 받아 보고 확인했다. 전날 23:33 에는 있었다.
 */
export const INVESTOR_MIN = 18 * 60;

/** 어떤 순간의 한국 시각을 {date:'YYYY-MM-DD', minutes} 로 */
export function kst(nowMs) {
  const d = new Date(nowMs + 9 * 3600e3);
  return {
    date: d.toISOString().slice(0, 10),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

/**
 * @param {object} o
 * @param {number} o.now        지금(ms)
 * @param {string} o.event      github.event_name
 * @param {string|null} o.volumeDate  volume.json 의 기준일(YYYY-MM-DD)
 * @param {string|null} o.foreignDate volume.json 의 외국인 기준일(YYYY-MM-DD)
 * @param {string|null} o.updatedAt   index.json 의 updatedAt(ISO) — 마지막으로 받아 본 시각
 * @returns {{skip:boolean, why:string, mode:'full'|'investor'}}
 */
export function shouldCollect({ now, event = 'schedule', volumeDate = null, foreignDate = null, updatedAt = null }) {
  const t = kst(now);

  if (event === 'workflow_dispatch') return { skip: false, why: '손으로 돌렸습니다', mode: 'full' };

  if (t.minutes >= 9 * 60 && t.minutes < SETTLED_MIN) {
    return { skip: true, why: '아직 장중입니다 (09:00~15:40)', mode: 'full' };
  }

  if (volumeDate && volumeDate === t.date) {
    if (foreignDate === t.date) {
      return { skip: true, why: `오늘(${t.date}) 종가와 투자자별이 모두 들어와 있습니다`, mode: 'full' };
    }
    /*
     * 종가는 받았는데 투자자별만 어제 것이다. 저녁이면 투자자별만 받으러 간다 —
     * 300종목의 일별 시세를 다시 받을 이유가 없다.
     */
    if (t.minutes >= INVESTOR_MIN) {
      return { skip: false, why: '투자자별만 받아 메웁니다', mode: 'investor' };
    }
    return { skip: true, why: '오늘 종가는 들어왔고, 투자자별은 저녁에 올라옵니다', mode: 'investor' };
  }

  // 값이 망가져 있으면 없는 것으로 본다. 여기서 던지면 수집이 통째로 멈춘다.
  const atMs = updatedAt ? Date.parse(updatedAt) : NaN;
  if (Number.isFinite(atMs)) {
    const at = kst(atMs);
    if (at.date === t.date && at.minutes >= SETTLED_MIN) {
      /*
       * 오늘 마감 뒤에 받아 봤는데도 순위 기준일이 오늘이 아니다 — 휴장일이라
       * 새 종가가 없었다는 뜻이다. 같은 날 여섯 번씩 300종목을 다시 받지 않는다.
       */
      return { skip: true, why: '오늘 장 마감 뒤에 이미 받아 봤습니다 (휴장일로 보입니다)', mode: 'full' };
    }
  }

  return { skip: false, why: '받을 때입니다', mode: 'full' };
}

async function readJson(f) {
  try { return JSON.parse(await readFile(path.join(DATA, f), 'utf8')); } catch { return null; }
}

async function main() {
  const i = process.argv.indexOf('--event');
  const event = i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : 'schedule';
  const vol = await readJson('volume.json');
  const idx = await readJson('index.json');
  const now = Date.now();
  const t = kst(now);

  const r = shouldCollect({
    now, event,
    volumeDate: vol && vol.date,
    foreignDate: vol && (vol.foreignDate || null),
    updatedAt: idx && (idx.updatedAt || null),
  });

  const hhmm = String(Math.floor(t.minutes / 60)).padStart(2, '0') + ':' + String(t.minutes % 60).padStart(2, '0');
  console.log(`KST ${t.date} ${hhmm} · 깨운 것 ${event}`
    + ` · 순위 기준일 ${(vol && vol.date) || '(없음)'}`
    + ` · 외국인 기준일 ${(vol && vol.foreignDate) || '(없음)'}`
    + ` · 마지막 수집 ${(idx && idx.updatedAt) || '(없음)'}`);
  console.log(r.skip ? `건너뜁니다 — ${r.why}` : `수집합니다(${r.mode}) — ${r.why}`);

  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `skip=${r.skip}\nmode=${r.mode}\n`, 'utf8');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('판정 실패:', e.message); process.exit(1); });
}
