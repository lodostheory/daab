# 2026학년도 여름방학 교직원 출석부 (다압초등학교)

여름방학 기간(2026. 7. 20. ~ 8. 14., 평일 20일) 동안 교직원 이름을 입력해 출석을 기록하고
횟수·금액을 자동 집계하는 웹페이지입니다. 데이터는 **구글 클라우드(Firebase Firestore)**에
저장되어, 어느 기기·브라우저에서 접속해도 **같은 명단이 실시간으로 공유**됩니다.

## 접속 방법

- **GitHub Pages**: https://lodostheory.github.io/daab/
- 또는 `index.html`을 로컬 웹서버로 열어도 됩니다. (ES 모듈을 쓰므로 `file://` 직접 열기는
  일부 브라우저에서 제한될 수 있어, 로컬 확인 시 `python3 -m http.server` 등을 권장)

## 사용 방법

- **출석부 탭**: 상단에서 날짜를 고르고 교직원 이름을 입력하면 해당 날짜 아래에 순서대로 채워집니다.
  - **횟수** = 일자별 입력된 이름 수 (자동), **금액** = 횟수 × 9,000원 (자동)
  - 같은 날짜에 같은 이름은 한 번만 기록됩니다(출석은 하루 1회).
  - 표의 이름을 클릭하면 삭제되며, 삭제 시 비밀번호 `5676`을 입력해야 합니다.
- **자주 입력하는 교직원 버튼**: 이름을 입력하고 [+ 버튼 등록] → 버튼 클릭 한 번으로 선택한 날짜에 추가.
- **집계데이터 탭**: 교직원 이름별 횟수, **개인부담**(횟수 × 4,000원), **지원**(횟수 × 5,000원), 합계.
- **엑셀 다운로드**: 출석부·집계데이터 두 시트가 담긴 `.xlsx` 파일을 내려받습니다.
- **전체 초기화**: 모든 출석 데이터를 삭제합니다. 비밀번호 `5676`이 필요합니다.

## 클라우드(Firebase) 설정 — 최초 1회만

이 앱은 별도 서버 없이 정적 페이지가 구글의 **Firestore** 데이터베이스에 직접 읽고 씁니다.
아래 절차로 본인 Firebase 프로젝트를 연결하세요.

1. https://console.firebase.google.com 접속 → **프로젝트 추가**
2. 좌측 **빌드 → Firestore Database → 데이터베이스 만들기** (위치 선택 후 생성)
3. 프로젝트 설정(⚙️) → **일반** → "내 앱"에서 **웹 앱(`</>`)** 추가 → 표시되는 `firebaseConfig` 값 복사
4. 저장소의 **`firebase-config.js`** 파일을 열어 복사한 값으로 교체 후 저장(커밋)
   - GitHub 웹에서 파일 → 연필(✏️) 아이콘으로 바로 편집·커밋할 수 있습니다.
   - 여기의 `apiKey` 등은 비밀 값이 아니며 웹앱에 공개되어도 정상입니다.
5. 잠시 후 페이지 상단 배너가 초록색(**"실시간 동기화 중"**)으로 바뀌면 완료입니다.

### Firestore 보안 규칙

실제 접근 제어는 Firestore **보안 규칙**으로 합니다. 콘솔의
**Firestore Database → 규칙**에서 아래처럼 설정하세요. (교내에서 사용하는 간단한 명단 공유용으로,
`attendance`와 `meta` 문서에 대해 읽기/쓰기를 허용합니다.)

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /attendance/{doc} {
      allow read, write: if true;
    }
    match /meta/{doc} {
      allow read, write: if true;
    }
  }
}
```

> 참고: 위 규칙은 URL을 아는 사람이면 읽고 쓸 수 있는 낮은 보안 수준입니다.
> 화면의 비밀번호(`5676`)는 실수 방지용 UI 잠금일 뿐이며, 더 강한 보안이 필요하면
> Firebase Authentication을 연동해 규칙을 로그인 사용자로 제한할 수 있습니다.

## 배포 (GitHub Pages)

저장소 **Settings → Pages → Build and deployment**에서
- **Source**: `Deploy from a branch`
- **Branch**: `claude/name-tracking-webpage-dhyzcn` / `(root)`

를 선택해 저장하면 https://lodostheory.github.io/daab/ 에 배포됩니다.
이후 이 브랜치에 푸시하면 자동으로 반영됩니다.

---

# 이 저장소의 다른 앱

## 🃏 도깨비 리밸런서 (`/dokkaebi/`)

**새넌의 도깨비(Shannon's Demon)** 변동성 수확 전략을 한국 개별종목에 적용하는
백테스트 · 리밸런싱 알림 웹앱입니다. 출석부와는 독립적으로 동작합니다.

- 목표비중·리밸런싱 규칙(상대/절대 밴드, 주기)·증권거래세·정수 주수까지 반영한 백테스트
- 도깨비 vs 단순 보유 비교, 밴드 민감도 분석
- 실제 보유 수량을 넣으면 **주문 지시서**를 만들어 주는 리밸런싱 알림
- 시세 자동 수집 스크립트 + GitHub Actions 일일 갱신

자세한 사용법과 데이터 연결 방법은 **[dokkaebi/README.md](dokkaebi/README.md)** 를 참고하세요.

---

# 배포 (Cloudflare Workers)

**🔗 접속 주소: https://dokkaebi.lodostheory.workers.dev/dokkaebi/**

| 경로 | 내용 |
|---|---|
| [`/dokkaebi/`](https://dokkaebi.lodostheory.workers.dev/dokkaebi/) | 도깨비 리밸런서 |
| [`/dokkaebi/standalone.html`](https://dokkaebi.lodostheory.workers.dev/dokkaebi/standalone.html) | 도깨비 리밸런서 단일 파일 버전 |
| [`/`](https://dokkaebi.lodostheory.workers.dev/) | 교직원 출석부 |

Cloudflare 대시보드에서 이 GitHub 저장소를 연결해 두었으므로,
**연결된 브랜치에 푸시하면 자동으로 다시 배포됩니다.** 따로 할 일이 없습니다.

## 설정 파일

빌드 과정이 없는 순수 정적 사이트라 워커 스크립트 없이 자산만 올립니다.

- `wrangler.toml` — 워커 이름(`dokkaebi`)과 자산 루트(`.`)
- `_headers` — 보안 헤더, 시세 데이터 캐시 정책 (Workers 정적 자산이 그대로 적용)
- `.assetsignore` — 스크립트·문서 등 업로드 제외 목록

> 주소를 `https://dokkaebi.lodostheory.workers.dev/` (경로 없이)로 만들고 싶다면
> `wrangler.toml` 의 `directory = "."` 를 `directory = "./dokkaebi"` 로 바꾸면 됩니다.
> 그러면 도깨비 앱이 최상위로 올라오고, 출석부는 이 주소에서 빠집니다
> (출석부는 GitHub Pages에 따로 배포되어 있습니다).

## 수동 배포가 필요할 때

```bash
npx wrangler login
npx wrangler deploy          # 저장소 루트에서
npx wrangler dev             # 로컬 미리보기
```

CI에서 토큰으로 배포하려면 `.github/workflows/deploy-cloudflare.yml` 을 쓰면 됩니다.
저장소 Settings → Secrets에 `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` 를 넣고
변수 `USE_CLOUDFLARE_ACTION` 을 `true` 로 두면 활성화됩니다.
(대시보드 Git 연결을 쓰는 지금은 필요 없습니다.)

## 실제 시세 반영하기

배포된 앱은 아직 **데모(가상) 데이터**로 돌고 있습니다.
저장소 **Actions → `시세 데이터 갱신` → Run workflow** 를 한 번 실행하면
시세가 `dokkaebi/data/` 에 커밋되고, 그 커밋이 Cloudflare 재배포를 자동으로 트리거해
사이트가 실데이터로 바뀝니다. 이후로는 매 거래일 16:30(KST)에 자동 갱신됩니다.
