#!/usr/bin/env node
/*
 * notify-rebalance.mjs — 밴드를 벗어나면 텔레그램으로 주문 지시서를 보낸다
 *
 * 왜 필요한가: 앱의 이탈 판정과 알림은 브라우저 안에서만 돈다. 탭을 닫으면
 * 아무 일도 일어나지 않는다. 이 스크립트는 GitHub Actions 에서 장중 주기적으로
 * 돌면서, 보고 있지 않을 때도 대신 검사해 준다.
 *
 * 계산은 앱과 같은 코드를 쓴다 — 워커의 collectPrices(시세)와 엔진의
 * computeOrders(주문). 화면에서 보는 것과 다른 결과가 나오면 안 되기 때문이다.
 *
 * 환경변수
 *   DOKKAEBI_PORTFOLIO   앱의 '알림 설정 내보내기' 가 만든 JSON (GitHub Secret)
 *   TELEGRAM_TOKEN       @BotFather 가 준 봇 토큰
 *   TELEGRAM_CHAT_ID     받을 대화방 id
 *   NOTIFY_STATE         직전 신호를 적어 두는 파일 경로 (선택)
 *
 * 사용법
 *   node scripts/notify-rebalance.mjs            # 검사 후 이탈이면 전송
 *   node scripts/notify-rebalance.mjs --dry-run  # 보내지 않고 메시지만 출력
 *
 * 중복 억제는 없다 — 밴드를 벗어나 있으면 돌 때마다 보낸다. 직전 신호는 여전히
 * 적어 두지만, 보낼지 말지를 가르는 데 쓰지 않고 로그에 '같은 신호인지' 만
 * 알려 준다. 다시 억제하고 싶으면 main() 의 그 한 줄을 조건문으로 되돌리면 된다.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeOrders, normalizeWeights, DEFAULT_COSTS, driftSeverity, driftLabel } from '../dokkaebi/engine.js';
import { collectPrices } from '../worker.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const has = (n) => process.argv.includes('--' + n);
const DRY = has('dry-run');
const STATE = process.env.NOTIFY_STATE || path.join(ROOT, '.notify-state', 'last.json');

const won = (v) => Math.round(v).toLocaleString('ko-KR');
const kst = () => new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short',
}).format(new Date());

/* ───────────────────────────── 설정 읽기 ───────────────────────────── */

export function parseConfig(raw) {
  if (!raw || !String(raw).trim()) {
    throw new Error('DOKKAEBI_PORTFOLIO 가 비어 있습니다. 앱 ③ 탭의 "알림 설정 내보내기"로 만든 JSON을 넣으세요.');
  }
  let c;
  try { c = JSON.parse(raw); } catch (e) {
    throw new Error('DOKKAEBI_PORTFOLIO 가 올바른 JSON 이 아닙니다: ' + e.message);
  }
  const holdings = (c.holdings || []).filter((h) => /^\d{6}$/.test(String(h.code)));
  if (!holdings.length) throw new Error('설정에 종목이 없습니다.');
  return {
    holdings,
    // 언제 내보낸 설정인지. 시크릿은 스냅샷이라 앱에서 주수·현금·밴드를 고치고
    // 다시 내보내지 않으면 낡는다. 그러면 텔레그램이 화면과 다른 지시를 보낸다 —
    // 메시지에 이 날짜를 찍어 사용자가 바로 알아채게 한다.
    exportedAt: typeof c.exportedAt === 'string' ? c.exportedAt : '',
    cashWeight: Number(c.cashWeight) || 0,
    shares: c.shares || {},
    cash: Number(c.cash) || 0,
    rule: { absBand: Number(c.rule?.absBand) || 0, relBand: Number(c.rule?.relBand) || 0 },
    costs: { ...DEFAULT_COSTS, ...(c.costs || {}) },
    // 국내 주식은 1주 단위다. 앱에서 고를 수 없게 했으므로 여기서도 고정한다 —
    // 예전에 내보낸 시크릿에 false 가 들어 있어도 화면과 다른 지시가 나오면 안 된다.
    integerShares: true,
  };
}

/* ─────────────────────────── 메시지 만들기 ─────────────────────────── */

/**
 * 이번 신호를 한 줄로 요약한 키. 같은 지시가 매시간 반복해서 오지 않도록
 * 직전에 보낸 키와 비교한다.
 *
 * 키는 '무엇을 몇 주 사고팔라'는 지시 그 자체다. 예전에는 이탈률을 정수 %로
 * 반올림해서 썼는데(`코드:Math.round(driftRel)`), 그러면 키보다 메시지가
 * 촘촘해서 문제가 생겼다 — 이탈률 177.78% 와 178.06% 는 둘 다 '178'이지만
 * 주문은 64주와 65주로 다르다. 수량이 바뀌었는데 새 알림이 안 나가고, 손에
 * 남은 마지막 메시지가 화면의 주문 지시서와 어긋났다.
 *
 * 이제 앱의 브라우저 알림(notifyOrders)과 같은 기준을 쓴다. 두 알림 경로가
 * 다른 규칙으로 돌면 어느 쪽이 맞는지 알 수 없다.
 */
export function signalKey(res) {
  if (!res.breached) return '';
  const acts = res.rows.filter((r) => r.side !== 'hold' && r.qty > 0);
  /*
   * 밴드는 벗어났지만 정수 주수로는 낼 주문이 없는 경우. 메시지도 '조정할
   * 주문이 없다'고 나가고 그 내용은 이탈률이 조금 흔들려도 그대로이므로,
   * 종목 구성만 키로 삼는다.
   */
  if (!acts.length) {
    return 'noop:' + res.rows.filter((r) => r.breached).map((r) => r.code).sort().join(',');
  }
  return acts.map((r) => `${r.code}:${r.side}:${r.qty}`).sort().join('|');
}

export function buildMessage(res, nameOf, meta = {}) {
  const breached = res.rows.filter((r) => r.breached);
  const acts = res.rows.filter((r) => r.side !== 'hold' && r.qty > 0);
  const worst = breached.reduce((a, r) => (driftSeverity(r) > driftSeverity(a) ? r : a), breached[0]);

  const L = [];
  L.push('🔔 도깨비 리밸런싱 신호');
  L.push(meta.at || kst());
  L.push('');
  L.push((worst.mustExit
    ? `${nameOf(worst.code)} 목표비중 0% — 전량 정리`
    : `${nameOf(worst.code)} ${driftLabel(worst)} 이탈`)
    + (breached.length > 1 ? ` 외 ${breached.length - 1}종목` : ''));
  L.push('');

  if (!acts.length) {
    L.push('(정수 주수로는 조정할 주문이 없습니다)');
  } else {
    for (const r of acts) {
      L.push(`${r.side === 'buy' ? '매수' : '매도'}  ${nameOf(r.code)}(${r.code})  `
        + `${r.qty.toLocaleString()}주  @${won(r.price)}원 = ${won(r.amount)}원`);
    }
  }
  L.push('');
  L.push(`총 평가금액 ${won(res.total)}원 · 현금비중 ${(res.cashNow * 100).toFixed(1)}% (목표 ${(res.cashTarget * 100).toFixed(1)}%)`);
  L.push(`예상 거래비용 ${won(res.estCost)}원 · 주문 후 현금 ${won(res.cashAfter)}원`);
  if (res.cashAfter < 0) L.push('⚠️ 현금이 모자랍니다. 매수 수량을 줄여야 합니다.');

  if (meta.source || meta.configAt) L.push('');
  if (meta.source) L.push(`시세: ${meta.source}`);
  /*
   * 설정이 언제 것인지 밝힌다. 보유 주수·현금·밴드는 시크릿에 담긴 스냅샷이라,
   * 앱에서 고치고 다시 내보내지 않으면 이 알림만 옛 값으로 계산한다. 그러면
   * 화면의 주문 지시서와 어긋나는데, 날짜가 찍혀 있지 않으면 알아챌 방법이 없다.
   */
  if (meta.configAt) {
    const days = meta.configDays;
    L.push(`설정 기준: ${String(meta.configAt).slice(0, 10)}`
      + (Number.isFinite(days) ? ` (${days}일 전)` : ''));
    if (Number.isFinite(days) && days >= 14) {
      L.push('⚠️ 설정이 오래됐습니다. 보유 주수나 현금이 바뀌었다면 앱에서 다시 내보내세요.');
    }
  }
  return L.join('\n');
}

/* ─────────────────────────────── 전송 ─────────────────────────────── */

export async function sendTelegram(token, chatId, text, f = fetch) {
  const res = await f(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // parse_mode 를 쓰지 않는다. 종목명에 특수문자가 있어도 이스케이프 걱정이 없다.
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.ok === false) {
    throw new Error(`텔레그램 전송 실패 ${res.status} ${j.description || ''}`.trim());
  }
  return j;
}

/* ─────────────────────────────── 본체 ─────────────────────────────── */

async function readState() {
  try { return JSON.parse(await readFile(STATE, 'utf8')); } catch { return {}; }
}
async function writeState(s) {
  await mkdir(path.dirname(STATE), { recursive: true });
  await writeFile(STATE, JSON.stringify(s, null, 1) + '\n', 'utf8');
}

async function main() {
  const cfg = parseConfig(process.env.DOKKAEBI_PORTFOLIO);
  const codes = cfg.holdings.map((h) => h.code);
  console.log(`서울 ${kst()} · ${codes.length}종목 검사`);

  const { prices, source, errors } = await collectPrices(codes);

  /*
   * 가격을 못 받은 종목이 하나라도 있으면 아무것도 보내지 않는다.
   * 가격이 0 이면 그 종목 비중이 0 으로 계산돼 '엄청난 이탈'로 보이고,
   * 있지도 않은 신호를 알림으로 보내게 된다. 조용히 넘어가는 편이 낫다.
   */
  const missing = codes.filter((c) => !(prices[c] && prices[c].price > 0));
  if (missing.length) {
    console.log(`시세를 받지 못한 종목이 있어 이번 검사는 건너뜁니다: ${missing.join(', ')}`);
    if (errors && Object.keys(errors).length) console.log('오류:', JSON.stringify(errors));
    return;
  }

  const px = {};
  for (const c of codes) px[c] = prices[c].price;

  const rawPct = {};
  cfg.holdings.forEach((h) => { rawPct[h.code] = Number(h.weight) || 0; });
  const { targets, cashTarget } = normalizeWeights(rawPct, cfg.cashWeight);

  const res = computeOrders({
    holdings: cfg.shares, cash: cfg.cash, prices: px,
    targets, cashTarget,
    absBand: cfg.rule.absBand, relBand: cfg.rule.relBand,
    costs: cfg.costs, integerShares: cfg.integerShares,
  });

  if (!res.breached) {
    console.log(`밴드 이내 — 보낼 것 없음 (최대 이탈 ${Math.max(0, ...res.rows.map((r) => Math.abs(r.driftRel))).toFixed(1)}%)`);
    await writeState({ key: '', at: new Date().toISOString() });
    return;
  }

  const key = signalKey(res);
  const prev = await readState();
  // 억제하지 않는다. 같은 신호인지만 로그에 남긴다 — 밴드를 벗어나 있으면
  // 돌 때마다 보내는 것이 지금의 약속이다.
  console.log(prev.key === key
    ? '직전과 같은 신호입니다 — 억제 없이 그대로 보냅니다.'
    : '새 신호입니다.');

  let names = {};
  try {
    const uni = JSON.parse(await readFile(path.join(ROOT, 'dokkaebi', 'data', 'universe.json'), 'utf8'));
    for (const s of uni.stocks) names[s.code] = s.name;
  } catch { /* 이름이 없으면 코드로 표시 */ }
  const nameOf = (c) => names[c] || c;

  const srcLabel = source === 'naver-realtime' ? '네이버 실시간'
    : source === 'naver-daily' ? '네이버 당일 종가' : '네이버 실시간+종가';
  const configDays = cfg.exportedAt
    ? Math.floor((Date.now() - new Date(cfg.exportedAt).getTime()) / 86400000)
    : undefined;
  const text = buildMessage(res, nameOf, {
    at: kst(), source: srcLabel,
    configAt: cfg.exportedAt, configDays: Number.isFinite(configDays) ? configDays : undefined,
  });

  console.log('\n' + text + '\n');
  if (DRY) { console.log('dry-run — 보내지 않았습니다.'); return; }

  const token = process.env.TELEGRAM_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) throw new Error('TELEGRAM_TOKEN / TELEGRAM_CHAT_ID 가 설정되지 않았습니다.');

  await sendTelegram(token, chat, text);
  await writeState({ key, at: new Date().toISOString() });
  console.log('✅ 텔레그램 전송 완료');
}

// 다른 곳에서 import 할 때는 실행하지 않는다 (테스트용)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('실패:', e.message); process.exit(1); });
}
