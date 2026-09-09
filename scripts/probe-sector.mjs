/*
 * probe-sector.mjs — 업종(sector) 정보를 어디서 받을 수 있는지 확인하는 일회성 진단
 *
 * 299종목의 업종을 기억에 의존해 적으면 반드시 틀린 것이 섞인다. 받아와야 하는데
 * 개발 환경에서는 네이버가 막혀 있어 응답을 볼 수 없다. 러너에서 대신 확인한다.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const H = (ref) => ({ 'User-Agent': UA, Referer: ref });
const M = (c) => `https://m.stock.naver.com/domestic/stock/${c}/total`;

const CANDIDATES = [
  ['m.stock basic (005930) — 업종 필드가 있는가',
   'https://m.stock.naver.com/api/stock/005930/basic', H(M('005930')), 'json'],
  ['m.stock integration (005930)',
   'https://m.stock.naver.com/api/stock/005930/integration', H(M('005930')), 'json'],
  ['finance 업종 목록 (HTML, EUC-KR)',
   'https://finance.naver.com/sise/sise_group.naver?type=upjong', H('https://finance.naver.com/'), 'upjong'],
  ['finance 업종 상세 — 반도체와반도체장비(no=278)',
   'https://finance.naver.com/sise/sise_group_detail.naver?type=upjong&no=278', H('https://finance.naver.com/sise/sise_group.naver?type=upjong'), 'detail'],
];

console.log(`실행 시각(UTC) ${new Date().toISOString()}\n`);

for (const [label, url, headers, kind] of CANDIDATES) {
  console.log('═'.repeat(78));
  console.log(label);
  console.log(url);
  try {
    const res = await fetch(url, { headers });
    const buf = Buffer.from(await res.arrayBuffer());
    const ct = res.headers.get('content-type') || '';
    const text = /html/.test(ct) ? new TextDecoder('euc-kr').decode(buf) : buf.toString('utf8');
    console.log(`  status ${res.status} · ${ct} · ${text.length}자`);

    if (kind === 'json') {
      // 업종으로 보이는 키만 추려서 본다. 전체를 찍으면 로그가 넘친다.
      const j = JSON.parse(text);
      const hit = {};
      const walk = (n, p = '', d = 0) => {
        if (!n || d > 3 || typeof n !== 'object') return;
        for (const k of Object.keys(n)) {
          const v = n[k];
          if (/industry|upjong|sector|theme|group|category/i.test(k)) hit[p + k] = v;
          if (v && typeof v === 'object') walk(v, p + k + '.', d + 1);
        }
      };
      walk(j);
      console.log('  업종처럼 보이는 키:', Object.keys(hit).length ? JSON.stringify(hit, null, 1) : '없음');
      console.log('  최상위 키:', Object.keys(j).join(', ').slice(0, 400));
    } else if (kind === 'upjong') {
      const rows = [...text.matchAll(/sise_group_detail\.naver\?type=upjong&no=(\d+)"[^>]*>([^<]+)</g)]
        .map((m) => ({ no: m[1], name: m[2].trim() }));
      console.log(`  업종 ${rows.length}개`);
      console.log('  앞 12개:', rows.slice(0, 12).map((r) => `${r.name}(${r.no})`).join(', '));
    } else if (kind === 'detail') {
      const codes = [...new Set([...text.matchAll(/code=(\d{6})/g)].map((m) => m[1]))];
      const names = [...text.matchAll(/code=\d{6}">\s*([^<]{1,30}?)\s*</g)].map((m) => m[1]);
      console.log(`  이 업종의 종목 ${codes.length}개`);
      console.log('  앞 10개:', names.slice(0, 10).join(', '));
    }
  } catch (e) {
    console.log(`  ✗ 실패: ${e.message}`);
  }
  console.log();
}
