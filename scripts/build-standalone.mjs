#!/usr/bin/env node
/*
 * build-standalone.mjs — 앱을 의존성 없는 단일 HTML 파일로 묶는다.
 *
 * ES 모듈 4개와 종목 유니버스를 index.html 안에 인라인해
 * dokkaebi/standalone.html 하나만 있으면 열리게 만든다.
 * (file:// 로 직접 열거나, 메일로 보내거나, 어디든 올려서 볼 때 유용)
 *
 * 실행: node scripts/build-standalone.mjs
 *
 * 인라인 후에도 ./data/*.json 상대경로 fetch는 그대로 시도한다.
 * 정적 호스팅에 얹으면 실시세를 쓰고, 파일 단독으로 열면 404가 나면서
 * 심어둔 유니버스 + 데모 데이터로 자연스럽게 폴백한다.
 */

import { readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'dokkaebi');

// import/export 문을 걷어내 하나의 스코프에서 이어붙일 수 있게 만든다.
function stripModuleSyntax(src, name) {
  return src
    .replace(/^\s*import\s+[^;]*?;\s*$/gm, '')       // import ... ;
    .replace(/^\s*export\s+(?=(const|let|var|function|class)\b)/gm, '')
    .replace(/^\s*export\s*\{[^}]*\}\s*;?\s*$/gm, '') // export { a, b };
    .trim();
}

async function main() {
  const html = await readFile(path.join(APP, 'index.html'), 'utf8');
  const universe = JSON.parse(await readFile(path.join(APP, 'data', 'universe.json'), 'utf8'));
  // ⭐ 관심종목에서 ETF 를 이름으로 고르는 목록(코드·이름·갈래뿐, 약 100KB). 없으면 빼고 만든다.
  let etf = null;
  try { etf = JSON.parse(await readFile(path.join(APP, 'data', 'etf.json'), 'utf8')); } catch { /* 없음 */ }
  /*
   * 거래량 순위는 파일 하나뿐이라 심어 넣는다. file:// 로 열면 ./data 를 못 받아
   * 📊 탭이 통째로 빈 채로 열리는데, 기준일이 박제된 표라도 보여 주는 편이 낫다
   * (화면이 기준일을 적어 두므로 오래된 자료를 오늘 것으로 오해할 일은 없다).
   */
  let volume = null;
  try { volume = JSON.parse(await readFile(path.join(APP, 'data', 'volume.json'), 'utf8')); }
  catch { /* 아직 만들지 않았으면 그냥 뺀다 */ }

  // 의존성 순서대로 이어붙인다. app.js 가 나머지를 모두 참조하므로 마지막.
  const order = ['chart.js', 'engine.js', 'indicators.js', 'data.js', 'market.js',
    'firebase-config.js', 'auth.js', 'app.js'];

  /*
   * 모듈을 하나 새로 만들고 이 목록에 넣는 걸 잊으면, 번들은 아무 불평 없이
   * 만들어지고 브라우저에서만 ReferenceError 로 죽는다 (실제로 indicators.js 가
   * 그렇게 빠진 채로 나갔다). 폴더에 있는데 목록에 없는 파일을 여기서 잡는다.
   */
  const present = (await readdir(APP)).filter((f) => f.endsWith('.js')).sort();
  const missing = present.filter((f) => !order.includes(f));
  if (missing.length) {
    throw new Error(
      '번들 목록에 빠진 모듈이 있습니다. scripts/build-standalone.mjs 의 order 에 넣으세요:\n  - '
      + missing.join('\n  - ')
    );
  }

  const parts = [];
  for (const f of order) {
    const src = await readFile(path.join(APP, f), 'utf8');
    parts.push(`/* ══════════ ${f} ══════════ */\n${stripModuleSyntax(src, f)}`);
  }

  // 모듈을 한 스코프로 합치면 같은 이름의 최상위 선언이 충돌한다.
  // 브라우저에서 조용히 깨지는 대신 빌드 시점에 잡는다.
  const seen = new Map();
  const dupes = [];
  order.forEach((f, i) => {
    const decl = /^(?:const|let|var|function|class|async function)\s+([A-Za-z_$][\w$]*)/gm;
    let m;
    while ((m = decl.exec(parts[i])) !== null) {
      const name = m[1];
      if (seen.has(name)) dupes.push(`${name} (${seen.get(name)} ↔ ${f})`);
      else seen.set(name, f);
    }
  });
  if (dupes.length) {
    throw new Error('최상위 선언 이름이 충돌합니다. 한쪽 이름을 바꾸세요:\n  - ' + dupes.join('\n  - '));
  }

  const bundle =
    `globalThis.__DOKKAEBI_UNIVERSE__ = ${JSON.stringify(universe.stocks)};\n\n` +
    (volume ? `globalThis.__DOKKAEBI_VOLUME__ = ${JSON.stringify(volume)};\n\n` : '') +
    (etf ? `globalThis.__DOKKAEBI_ETF__ = ${JSON.stringify(etf.etfs)};\n\n` : '') +
    parts.join('\n\n');

  /*
   * 로고는 상대경로로 걸려 있어 file:// 로 열면 404 가 된다. 단일 파일로 쓰는 게
   * 이 빌드의 뜻이므로 data URI 로 심어 넣는다. (데이터 파일은 없으면 데모로
   * 자연스럽게 넘어가지만, 그림은 깨진 아이콘이 그대로 보인다.)
   */
  const logo = await readFile(path.join(APP, 'logo.png'));
  const flagUri = async (f) => `url(data:image/png;base64,${(await readFile(path.join(APP, f))).toString('base64')})`;
  const us = await flagUri('us-flag.png'), kr = await flagUri('kr-flag.png');
  const logoUri = 'data:image/png;base64,' + logo.toString('base64');

  const tag = '<script type="module" src="./app.js"></script>';
  if (!html.includes(tag)) throw new Error('index.html에서 모듈 script 태그를 찾지 못했습니다.');

  /*
   * 그림은 **한 벌만** 심는다. 세 군데(파비콘·애플아이콘·헤더 <img>)에 그대로
   * 넣으면 같은 92KB 가 base64 로 세 번 들어가 파일이 270KB 쯤 헛되이 불어난다.
   * 눈에 보이는 <img> 에만 넣고, 아이콘 두 개는 그 src 를 script 로 받아 쓴다
   * (아이콘까지 script 로 미루면 깨진 아이콘이 잠깐 보이는 일은 없다).
   */
  const withLogo = html
    .replace('url(./us-flag.png)', us)
    .replace('url(./kr-flag.png)', kr)
    .replace('<img src="./logo.png"', `<img src="${logoUri}"`)
    .replace('<link rel="icon" type="image/png" href="./logo.png">', '<link rel="icon" type="image/png">')
    .replace('<link rel="apple-touch-icon" href="./logo.png">',
      '<link rel="apple-touch-icon">\n<script>addEventListener("DOMContentLoaded",function(){'
      + 'var i=document.querySelector("h1 img.logo");if(!i)return;'
      + 'document.querySelectorAll(\'link[rel="icon"],link[rel="apple-touch-icon"]\')'
      + '.forEach(function(l){l.href=i.src;});});</script>');

  /*
   * 바꿔 넣을 것은 **함수로** 준다. 문자열로 주면 그 안의 $' · $& 같은 두 글자가 '일치한
   * 곳의 뒤쪽' 같은 뜻으로 풀린다 — 코드에 '$' + 값 이 생기자 그 자리에 HTML 이 통째로
   * 끼어들어 이 파일만 문법 오류로 멈춰 있었다.
   */
  const out = withLogo
    .replace(tag, () => `<script type="module">\n${bundle}\n</script>`).replace(
    '<title>',
    '<!-- 이 파일은 scripts/build-standalone.mjs 로 생성됩니다. 직접 수정하지 마세요. -->\n<title>'
  );

  const dest = path.join(APP, 'standalone.html');
  await writeFile(dest, out, 'utf8');

  const kb = (Buffer.byteLength(out, 'utf8') / 1024).toFixed(0);
  console.log(`✅ ${path.relative(ROOT, dest)} 생성 (${kb} KB, 종목 ${universe.stocks.length}개 내장`
    + (volume ? `, 거래량 순위 ${volume.date} 기준 ${volume.stocks.length}종목` : ', 거래량 순위 없음')
    + (etf ? `, ETF ${etf.etfs.length}개` : '') + ')');
}

main().catch((e) => { console.error(e); process.exit(1); });
