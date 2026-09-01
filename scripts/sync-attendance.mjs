#!/usr/bin/env node
/*
 * sync-attendance.mjs — 출석부 앱을 배포 자산 루트 안으로 복사한다.
 *
 * Cloudflare 워커의 자산 루트가 dokkaebi/ 이므로, 출석부를 같은 사이트의
 * /attendance/ 경로로 서비스하려면 그 안에 파일이 있어야 한다.
 * 저장소 루트의 원본(index.html, firebase-config.js)이 유일한 원본이고
 * 여기서는 그것을 복사하면서 "도깨비로 돌아가기" 링크만 얹는다.
 *
 * 원본을 고쳤다면 이 스크립트를 다시 돌려 결과물을 커밋하세요.
 *   node scripts/sync-attendance.mjs
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEST = path.join(ROOT, 'dokkaebi', 'attendance');

const BACK_LINK = `
<!-- sync-attendance.mjs 가 삽입한 내비게이션 (원본 index.html 에는 없음) -->
<div style="background:#232a3d;padding:8px 16px;font-family:'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',system-ui,sans-serif">
  <a href="../" style="color:#c9d3f7;text-decoration:none;font-size:13px;font-weight:600">← 도깨비 리밸런서</a>
</div>
`;

async function main() {
  await mkdir(DEST, { recursive: true });

  let html = await readFile(path.join(ROOT, 'index.html'), 'utf8');
  html = html.replace(
    '<!DOCTYPE html>',
    '<!-- 이 파일은 scripts/sync-attendance.mjs 가 저장소 루트의 index.html 에서 생성합니다.\n     직접 수정하지 마세요. 원본을 고친 뒤 스크립트를 다시 돌리세요. -->\n<!DOCTYPE html>'
  );
  html = html.replace('<body>', '<body>' + BACK_LINK);
  await writeFile(path.join(DEST, 'index.html'), html, 'utf8');

  const cfg = await readFile(path.join(ROOT, 'firebase-config.js'), 'utf8');
  await writeFile(
    path.join(DEST, 'firebase-config.js'),
    '// 저장소 루트 firebase-config.js 의 복사본 (scripts/sync-attendance.mjs 생성)\n' + cfg,
    'utf8'
  );

  console.log(`✅ dokkaebi/attendance/ 갱신 (index.html, firebase-config.js)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
