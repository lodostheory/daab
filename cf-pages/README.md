# Cloudflare Pages 배포 (교직원 출석부)

이 폴더는 **출석부 앱만** Cloudflare Pages로 배포하기 위한 설정입니다.
저장소 루트에는 다른 프로젝트 파일도 섞여 있어, 빌드 스크립트가 출석부에 필요한
`index.html`과 `firebase-config.js`만 `cf-pages/dist/`로 추려서 배포합니다.
(원본은 루트에 그대로 두므로 GitHub Pages·Firebase Hosting 배포와 공존합니다.)

데이터는 기존과 동일하게 **Firebase Firestore(`daab-546d7`)**를 사용하므로,
어느 주소에서 접속해도 같은 명단이 실시간으로 공유됩니다.

## 방법 B — 대시보드에서 Git 연결 (푸시하면 자동 배포)

1. Cloudflare 대시보드 → **Workers & Pages → Create → Pages → Connect to Git**
2. 저장소 **lodostheory/daab**, 브랜치 **claude/name-tracking-webpage-dhyzcn** 선택
3. 빌드 설정:
   - **Framework preset**: None
   - **Build command**: `node cf-pages/build.mjs`
   - **Build output directory**: `cf-pages/dist`
4. **Save and Deploy**
5. 배포 완료 후 주소: `https://<프로젝트명>.pages.dev`

이후 이 브랜치에 푸시할 때마다 자동으로 다시 배포됩니다.

## 방법 A — Wrangler CLI로 바로 올리기 (대안)

```bash
node cf-pages/build.mjs
npx wrangler login              # 최초 1회
npx wrangler pages deploy cf-pages/dist --project-name=daab-chulseok
```

## 로컬 미리보기

```bash
node cf-pages/build.mjs
npx wrangler pages dev cf-pages/dist
# 또는: cd cf-pages/dist && python3 -m http.server 8080
```

> 참고: `cf-pages/dist/`는 빌드 결과물이라 `.gitignore`에 포함되어 커밋되지 않습니다.
> 소스는 저장소 루트의 `index.html`·`firebase-config.js` 한 벌만 유지됩니다.
