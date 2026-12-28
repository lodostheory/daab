/*
 * worker.js 검증 — `node scripts/test-worker.mjs`
 *
 * 네이버에 실제로 붙지 않고, 응답 형태를 흉내낸 fetch 를 주입해 확인한다.
 * 실시간 폴링 응답은 문서화돼 있지 않아 형태가 바뀔 수 있으므로,
 * 파서가 여러 모양을 견디는지와 실패 시 일봉으로 폴백하는지를 중점적으로 본다.
 */

import { readFileSync } from 'node:fs';
import worker, { normalizeCodes, parseRealtime, parseSiseLast, collectPrices, parseIndices, fetchIndices, parseWorldIndices } from '../worker.js';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + ' ' + d); } };

console.log('\n[1] 종목코드 정규화 — 프록시가 아무 주소나 부르지 않도록');
{
  ok('정상 코드 통과', normalizeCodes('005930,000660').join() === '005930,000660');
  ok('공백 허용', normalizeCodes(' 005930 , 000660 ').length === 2);
  ok('6자리 아닌 값 제거', normalizeCodes('005930,abc,12345,1234567').join() === '005930');
  ok('중복 제거', normalizeCodes('005930,005930').length === 1);
  ok('빈 입력', normalizeCodes('').length === 0 && normalizeCodes(null).length === 0);
  ok('개수 상한 30', normalizeCodes(Array.from({length:50},(_,i)=>String(100000+i)).join(',')).length === 30);
  ok('경로 주입 시도 차단', normalizeCodes('../../etc/passwd,005930').join() === '005930');
}

console.log('\n[2] 실시간 응답 파싱 — 실제로 받은 응답으로 검증한다');
{
  // ⚠ 이 픽스처는 추측이 아니라 2026-09-07 장중에 실제로 받은 원문이다.
  //   처음에는 응답 형태를 cd/nv 로 추측해 짰고 그 추측대로 만든 테스트는
  //   전부 통과했지만, 실제 서비스에서는 한 종목도 파싱하지 못했다.
  const real = JSON.parse(readFileSync(
    new URL('./fixtures/naver-realtime-005930.json', import.meta.url), 'utf8'));

  const r = parseRealtime(real);
  ok('실제 응답에서 현재가 추출', r['005930'] && r['005930'].price === 265500, JSON.stringify(r));
  ok('쉼표 없는 Raw 값을 우선 사용', r['005930'].price === 265500);
  ok('전일대비', r['005930'].change === 10000);
  ok('등락률', r['005930'].ratio === 3.91);
  ok('종목명', r['005930'].name === '삼성전자');
  ok('장 상태', r['005930'].marketStatus === 'OPEN');
  ok('체결 시각', String(r['005930'].at).startsWith('2026-09-07T10:46:48'));
  ok('종목 하나만 나온다 (중첩 블록을 종목으로 세지 않음)', Object.keys(r).length === 1, Object.keys(r).join());

  /*
   * 거래량 — 정규장 누적치(accumulatedTradingVolumeRaw)를 써야 한다.
   * 픽스처에는 시간외(6,017,596)와 통합(11,127,067) 누적치도 함께 들어 있어서,
   * 아무거나 집으면 장중 거래량이 부풀어 '거래량 급증'이 거짓으로 뜬다.
   */
  ok('정규장 누적 거래량', r['005930'].volume === 5109471, String(r['005930'].volume));
  ok('시간외·통합 누적치를 집지 않는다',
    r['005930'].volume !== 6017596 && r['005930'].volume !== 11127067);

  // overMarketPriceInfo(시간외/대체거래소) 가격을 정규장 가격으로 오인하면 안 된다.
  // 픽스처에서는 둘이 우연히 같으므로, 구분되도록 시간외 값을 바꿔서 확인한다.
  const nxt = JSON.parse(JSON.stringify(real));
  nxt.datas[0].overMarketPriceInfo.overPrice = '999,000';
  nxt.datas[0].overMarketPriceInfo.compareToPreviousClosePrice = '733,500';
  ok('시간외 가격을 정규장 가격으로 쓰지 않는다',
    parseRealtime(nxt)['005930'].price === 265500, JSON.stringify(parseRealtime(nxt)));

  // 하락한 날: 크기는 양수로 오고 방향은 code 로만 온다
  const falling = JSON.parse(JSON.stringify(real));
  falling.datas[0].compareToPreviousPrice = { code: '5', text: '하락', name: 'FALLING' };
  falling.datas[0].compareToPreviousClosePrice = '10,000';
  falling.datas[0].compareToPreviousClosePriceRaw = '10000';
  falling.datas[0].fluctuationsRatioRaw = '3.91';
  const f = parseRealtime(falling);
  ok('하락일에는 전일대비가 음수', f['005930'].change === -10000, JSON.stringify(f['005930']));
  ok('하락일에는 등락률도 음수', f['005930'].ratio === -3.91);

  const flat = JSON.parse(JSON.stringify(real));
  flat.datas[0].compareToPreviousPrice = { code: '3', text: '보합' };
  ok('보합은 부호를 뒤집지 않는다', parseRealtime(flat)['005930'].change === 10000);

  // 구형 query 형식(cd/nv/cv/cr)도 계속 받아 준다
  const legacy = parseRealtime({ result: { areas: [{ name: 'SERVICE_ITEM',
    datas: [{ cd: '005930', nv: 265250, cv: 9750, cr: 3.82, rf: '2', nm: '삼성전자' }] }] } });
  ok('구형 cd/nv 형식도 지원', legacy['005930'] && legacy['005930'].price === 265250, JSON.stringify(legacy));
  ok('구형 형식의 하락 부호(rf=5)', parseRealtime({ datas: [{ cd: '000660', nv: 100, cv: 5, cr: 1, rf: '5' }] })['000660'].change === -5);

  ok('빈 응답은 빈 객체', Object.keys(parseRealtime({})).length === 0);
  ok('가격 0/누락은 제외', Object.keys(parseRealtime({ datas: [{ itemCode: '005930', closePrice: 0 }] })).length === 0);
  ok('코드 형식 이상은 제외', Object.keys(parseRealtime({ datas: [{ itemCode: 'ABC', closePrice: 100 }] })).length === 0);
}

console.log('\n[3] 일봉 응답 파싱 — 수집 스크립트와 같은 형식');
{
  const text = `[['날짜','시가','고가','저가','종가','거래량','외국인소진율'],
['20260831', 259000, 261000, 258000, 260000, 12345678, 54.3],
['20260901', 260000, 262000, 259500, 260250, 9876543, 54.4]]`;
  const r = parseSiseLast(text);
  ok('마지막 거래일 종가', r && r.price === 260250, JSON.stringify(r));
  ok('날짜도 함께', r.date === '20260901');
  ok('헤더행 무시', parseSiseLast(`[['날짜','종가']]`) === null);
}

console.log('\n[4] 수집 흐름 — 실시간 실패 시 일봉으로 메우는가');
{
  const daily = `[['날짜','시가','고가','저가','종가'],['20260901',1,1,1,71000]]`;

  // (a) 실시간 정상
  let r = await collectPrices(['005930'], async () => ({
    ok: true, json: async () => ({ datas: [{ cd:'005930', nv:260250, cv:0, cr:0 }] }),
  }));
  ok('실시간 성공 시 source=naver-realtime', r.source === 'naver-realtime', r.source);
  ok('가격 반영', r.prices['005930'].price === 260250);

  // 거래량이 없는 응답도 있다. 그때 0 으로 채우면 '거래량 급감'이 거짓으로 뜬다.
  ok('거래량이 없으면 undefined (0 으로 지어내지 않는다)',
    r.prices['005930'].volume === undefined, String(r.prices['005930'].volume));

  // (b) 실시간 실패 → 일봉 폴백
  r = await collectPrices(['005930'], async (url) => {
    if (String(url).includes('polling')) return { ok: false, status: 503 };
    return { ok: true, text: async () => daily };
  });
  ok('실시간 실패 시 source=naver-daily', r.source === 'naver-daily', r.source);
  ok('일봉에 거래량 칸이 없으면 undefined', r.prices['005930'].volume === undefined);

  // 일봉 폴백에도 거래량이 실려 온다
  const dailyVol = `[['날짜','시가','고가','저가','종가','거래량'],['20260901',1,1,1,71000,12345678]]`;
  const rv = await collectPrices(['005930'], async (url) => {
    if (String(url).includes('polling')) return { ok: false, status: 503 };
    return { ok: true, text: async () => dailyVol };
  });
  ok('일봉 폴백에서도 거래량을 가져온다', rv.prices['005930'].volume === 12345678,
    String(rv.prices['005930'].volume));
  ok('폴백으로 가격 확보', r.prices['005930'].price === 71000);
  ok('실시간 오류를 기록', typeof r.errors._realtime === 'string');

  // (c) 일부만 실시간에 있음 → 나머지만 일봉
  let dailyCalls = 0;
  r = await collectPrices(['005930','000660'], async (url) => {
    if (String(url).includes('polling')) {
      return { ok: true, json: async () => ({ datas: [{ cd:'005930', nv:260250 }] }) };
    }
    dailyCalls++;
    ok('  일봉은 빠진 종목만 조회', String(url).includes('000660'), String(url));
    return { ok: true, text: async () => daily };
  });
  ok('혼합 시 source=naver-mixed', r.source === 'naver-mixed', r.source);
  ok('일봉 호출은 1회', dailyCalls === 1, String(dailyCalls));
  ok('두 종목 모두 가격 확보', r.prices['005930'] && r.prices['000660']);

  // (d) 둘 다 실패
  r = await collectPrices(['005930'], async () => ({ ok: false, status: 500 }));
  ok('둘 다 실패하면 가격 없음', Object.keys(r.prices).length === 0);
  ok('종목별 오류 기록', typeof r.errors['005930'] === 'string');
}

console.log('\n[4-2] 실시간이 200 인데 한 건도 못 뽑는 경우 — 이번 버그 그대로');
{
  // 형태가 바뀌어 파싱이 0건이 되면, 조용히 일봉으로 떨어지지 말고 이유를 남겨야 한다.
  // 남기지 않았기 때문에 source=naver-daily 만 보이고 원인을 찾기 어려웠다.
  const f = async (url) => {
    if (url.includes('polling.finance')) {
      return { ok: true, json: async () => ({ pollingInterval: 7000, datas: [{ 알수없는키: 1 }] }) };
    }
    return { ok: true, text: async () => `[['날짜','시가','고가','저가','종가'],\n["20260907", 267000, 268000, 264000, 265250]]` };
  };
  const res = await collectPrices(['005930'], f);
  ok('일봉으로 메운다', res.prices['005930'].price === 265250, JSON.stringify(res));
  ok('source=naver-daily', res.source === 'naver-daily');
  ok('이유를 반드시 남긴다', /찾지 못했습니다/.test(res.errors._realtime || ''), JSON.stringify(res.errors));
}

console.log('\n[5] 라우팅 — /api 외에는 자산으로 넘기는가');
{
  const env = { ASSETS: { fetch: async () => new Response('ASSET', { status: 200 }) } };
  const ctx = { waitUntil: () => {} };
  // 캐시가 없는 Node 환경이라 캐시 경로를 타지 않도록 최소 스텁을 둔다
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };

  let res = await worker.fetch(new Request('https://x/'), env, ctx);
  ok('루트는 자산으로', (await res.text()) === 'ASSET');

  res = await worker.fetch(new Request('https://x/data/index.json'), env, ctx);
  ok('데이터 경로도 자산으로', (await res.text()) === 'ASSET');

  res = await worker.fetch(new Request('https://x/api/price'), env, ctx);
  ok('codes 없으면 400', res.status === 400, String(res.status));

  res = await worker.fetch(new Request('https://x/api/price?codes=abc'), env, ctx);
  ok('잘못된 코드만 있으면 400', res.status === 400, String(res.status));

  res = await worker.fetch(new Request('https://x/api/price?codes=005930', { method:'POST' }), env, ctx);
  ok('POST 는 405', res.status === 405, String(res.status));

  const orig = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ datas:[{cd:'005930', nv:1234}] }) });
  res = await worker.fetch(new Request('https://x/api/price?codes=005930'), env, ctx);
  const body = await res.json();
  ok('정상 조회 200', res.status === 200);
  ok('응답에 가격 포함', body.prices['005930'].price === 1234);
  ok('CORS 허용 헤더', res.headers.get('access-control-allow-origin') === '*');
  ok('현재가는 5초만 다시 쓴다', /max-age=5$/.test(res.headers.get('cache-control') || ''), res.headers.get('cache-control'));
  ok('조회 시각 포함', typeof body.asOf === 'string' && body.asOf.includes('T'));
  globalThis.fetch = orig;
}

console.log('\n[지수] 코스피·코스닥 — 실제로 받은 응답(2026-12-03 15:21 장중)');
{
  const real = JSON.parse(readFileSync(new URL('./fixtures/naver-index-KOSPI-KOSDAQ.json', import.meta.url), 'utf8'));
  const r = parseIndices(real);
  ok('코스피·코스닥 순서', r.map((x) => x.code).join() === 'KOSPI,KOSDAQ');
  ok('코스피 5,493.76 · +144.90 · +2.71%', r[0].price === 5493.76 && r[0].change === 144.9 && r[0].ratio === 2.71, JSON.stringify(r[0]));
  ok('코스닥 753.97 · +21.77 · +2.97%', r[1].price === 753.97 && r[1].change === 21.77 && r[1].ratio === 2.97);
  ok('이름·장 상태·시각', r[0].name === '코스피' && r[0].marketStatus === 'OPEN' && r[0].at === '2026-12-03T15:21:39+09:00');

  // 하락한 날 — 전일 대비에 부호가 없고 방향은 code 로만 온다(종목과 같은 함정)
  const down = JSON.parse(JSON.stringify(real));
  down.datas[0].compareToPreviousPrice = { code: '5', text: '하락', name: 'FALLING' };
  const d = parseIndices(down)[0];
  ok('하락(code 5)이면 전일 대비·등락률이 음수', d.change === -144.9 && d.ratio === -2.71, JSON.stringify(d));

  ok('종목 파서는 지수를 종목으로 받지 않는다', Object.keys(parseRealtime(real)).length === 0);
  ok('빈 응답이면 빈 결과', parseIndices({}).length === 0 && parseIndices(null).length === 0);
  const onlyKospi = { datas: [real.datas[0]] };
  ok('하나만 와도 그것만', parseIndices(onlyKospi).map((x) => x.code).join() === 'KOSPI');

  // 해외 — 나스닥 종합 · VN-Index (2026-12-24 11:03 KST 원문)
  const world = JSON.parse(readFileSync(new URL('./fixtures/naver-worldindex-IXIC-VNI.json', import.meta.url), 'utf8'));
  const w = parseWorldIndices(world);
  ok('나스닥 · VN-Index 순서와 이름', w.map((x) => x.name).join() === '나스닥,VN-Index', JSON.stringify(w.map((x) => x.name)));
  ok('나스닥 25,028.96 · +282.98 · +1.14% · 마감', w[0].price === 25028.96 && w[0].change === 282.98 && w[0].ratio === 1.14 && w[0].marketStatus === 'CLOSE' && w[0].delay === 0, JSON.stringify(w[0]));
  ok('VN-Index 1,605.59 · 개장 전 · 15분 지연', w[1].price === 1605.59 && w[1].change === 0 && w[1].marketStatus === 'PREOPEN' && w[1].delay === 15, JSON.stringify(w[1]));
  const wd = JSON.parse(JSON.stringify(world)); wd.datas[0].compareToPreviousPrice.code = '5';
  ok('해외도 하락이면 음수', parseWorldIndices(wd)[0].change === -282.98 && parseWorldIndices(wd)[0].ratio === -1.14);
  ok('해외 빈 응답', parseWorldIndices({}).length === 0 && parseWorldIndices(null).length === 0);
  const src = (u) => ({ ok: true, json: async () => (/worldstock/.test(u) ? world : real) });
  ok('네 지수를 차례대로', (await fetchIndices(async (u) => src(u))).map((x) => x.name).join() === '코스피,코스닥,나스닥,VN-Index');
  ok('해외가 막혀도 국내는 보여 준다', (await fetchIndices(async (u) => (/worldstock/.test(u) ? { ok: false, status: 500 } : src(u)))).length === 2);
  ok('국내가 막혀도 해외는 보여 준다', (await fetchIndices(async (u) => { if (/domestic/.test(u)) throw new Error('x'); return src(u); })).map((x) => x.code).join() === '.IXIC,.VNI');

  let threw = null;
  try { await fetchIndices(async () => ({ ok: true, json: async () => ({ datas: [] }) })); } catch (e) { threw = e; }
  ok('하나도 못 찾으면 실패로 알린다', threw && /찾지 못했습니다/.test(threw.message));

  const env = { ASSETS: { fetch: async () => new Response('ASSET') } };
  let put = 0;
  globalThis.caches = { default: { match: async () => undefined, put: async () => { put++; } } };
  const waits = []; const ctx = { waitUntil: (p) => waits.push(p) };
  const orig = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (u) => { asked.push(u); return src(u); };
  let res = await worker.fetch(new Request('https://x/api/index'), env, ctx);
  await Promise.all(waits);
  const body = await res.json();
  ok('GET /api/index 200', res.status === 200 && body.indices.length === 4);
  ok('국내 한 번 · 해외 한 번만 청한다', asked.length === 2 && /domestic\/index\/KOSPI,KOSDAQ$/.test(asked[0]) && /worldstock\/index\/\.IXIC,\.VNI$/.test(asked[1]), asked.join(' '));
  ok('엣지 캐시에 둔다 · 짧게', put === 1 && /max-age=20/.test(res.headers.get('cache-control')), res.headers.get('cache-control'));
  globalThis.fetch = async () => ({ ok: false, status: 503 });
  res = await worker.fetch(new Request('https://x/api/index'), env, ctx);
  ok('원천이 실패하면 502 와 까닭', res.status === 502 && /503/.test((await res.json()).detail));
  res = await worker.fetch(new Request('https://x/api/index', { method: 'POST' }), env, ctx);
  ok('POST 는 405', res.status === 405);
  globalThis.fetch = orig;
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
