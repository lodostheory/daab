// Cloudflare Pages 배포용 빌드 스크립트
// ───────────────────────────────────────────────────────────
// 출석부 앱(index.html, firebase-config.js)만 cf-pages/dist/ 로 추려서
// Cloudflare Pages가 그 폴더만 배포하도록 한다. (저장소 루트의 다른 프로젝트
// 파일은 포함되지 않음)
//
// Cloudflare Pages 설정:
//   Build command:            node cf-pages/build.mjs
//   Build output directory:   cf-pages/dist
//
// 로컬 테스트: 저장소 어디서든  node cf-pages/build.mjs

import { mkdirSync, rmSync, copyFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url)); // .../cf-pages
const repoRoot = join(here, "..");
const dist = join(here, "dist");

// 배포에 포함할 출석부 앱 파일
const FILES = ["index.html", "firebase-config.js"];

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

for (const f of FILES) {
  const src = join(repoRoot, f);
  if (!existsSync(src)) {
    console.error(`[build] 필수 파일이 없습니다: ${f}`);
    process.exit(1);
  }
  copyFileSync(src, join(dist, f));
  console.log(`[build] copied ${f}`);
}

console.log(`[build] 완료 → ${dist} (Cloudflare Pages output directory: cf-pages/dist)`);
