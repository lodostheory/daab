# 2026학년도 겨울방학 교직원 출석부 (다압초등학교)

겨울방학 기간(2027. 1. 11. ~ 2. 27., 설 연휴 2. 8.·대체공휴일 2. 9.를 뺀 평일 33일) 동안 교직원 이름을 입력해 출석을 기록하고
횟수·금액을 자동 집계하는 웹페이지입니다. 데이터는 **구글 클라우드(Firebase Firestore)**에
저장되어, 어느 기기·브라우저에서 접속해도 **같은 명단이 실시간으로 공유**됩니다.

## 접속 방법

- **GitHub Pages**: https://lodostheory.github.io/daab/
- 또는 `index.html`을 로컬 웹서버로 열어도 됩니다. (ES 모듈을 쓰므로 `file://` 직접 열기는
  일부 브라우저에서 제한될 수 있어, 로컬 확인 시 `python3 -m http.server` 등을 권장)

## 사용 방법

- **출석부 탭**: 상단에서 날짜를 고르고 교직원 이름을 입력하면 해당 날짜 아래에 순서대로 채워집니다.
  - **횟수** = 일자별 입력된 이름 수 (자동), **금액** = 횟수 × 10,000원 (자동)
  - 같은 날짜에 같은 이름은 한 번만 기록됩니다(출석은 하루 1회).
  - 표의 이름을 클릭하면 삭제되며, 삭제 시 비밀번호 `5676`을 입력해야 합니다.
- **자주 입력하는 교직원 버튼**: 이름을 입력하고 [+ 버튼 등록] → 버튼 클릭 한 번으로 선택한 날짜에 추가.
- **집계데이터 탭**: 교직원 이름별 횟수, **개인부담**(횟수 × 5,000원), **지원**(횟수 × 5,000원), 합계.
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

## 🃏 도깨비 리밸런서 — [dokkaebi.lodostheory.workers.dev](https://dokkaebi.lodostheory.workers.dev/)

**새넌의 도깨비(Shannon's Demon)** 변동성 수확 전략을 한국 개별종목에 적용하는
백테스트 · 리밸런싱 알림 웹앱입니다(소스는 `dokkaebi/` 폴더).
출석부와는 완전히 독립적이며, 서로 다른 주소에 배포됩니다.

- 목표비중·리밸런싱 규칙(상대/절대 밴드, 주기)·증권거래세·정수 주수까지 반영한 백테스트
- 도깨비 vs 단순 보유 비교, 밴드 민감도 분석
- 실제 보유 수량을 넣으면 **주문 지시서**를 만들어 주는 리밸런싱 알림
- 켈리 공식으로 목표비중 산출 (소프의 하프 켈리)
- 구글 로그인 → 기기 간 개인 설정 동기화 (로그인해야 저장되며, 로그아웃 상태에서는 아무것도 남기지 않습니다)
- 시세 자동 수집 + GitHub Actions 일일 갱신 + 장중 현재가 프록시
- 장중 자동 갱신(15초~3분 주기) → 밴드 이탈 시 즉시 브라우저 알림

자세한 사용법과 데이터 연결 방법은 **[dokkaebi/README.md](dokkaebi/README.md)** 를 참고하세요.

---

# 배포 (Cloudflare Workers)

**🔗 접속 주소: https://dokkaebi.lodostheory.workers.dev/**

| 경로 | 내용 |
|---|---|
| [`/`](https://dokkaebi.lodostheory.workers.dev/) | 도깨비 리밸런서 |
| [`/standalone.html`](https://dokkaebi.lodostheory.workers.dev/standalone.html) | 단일 파일 버전 |
| `/api/price?codes=…` | 네이버 장중 시세 프록시 (`worker.js`) |

대시보드에서 GitHub 저장소를 연결해 두었으므로, **Production branch(`claude/name-tracking-webpage-dhyzcn`)에
푸시하면 자동으로 재배포**됩니다. 다른 브랜치 푸시는 미리보기 버전만 만들고 이 주소를 바꾸지 않습니다.

이 워커는 **도깨비 리밸런서 전용**입니다. 출석부는 올라가지 않으며
GitHub Pages(https://lodostheory.github.io/daab/)와 Firebase Hosting에 따로 배포되어 있습니다.

## 설정 파일 — 건드릴 때 주의

Workers Builds의 배포 명령은 `wrangler deploy` 입니다. 따라서:

- **`wrangler.toml` 은 반드시 있어야 합니다.** 지우면 빌드가 즉시 실패합니다.
- `[assets] directory` 가 **사이트 루트를 결정**합니다. 지금은 `./dokkaebi` 라
  앱이 최상위 주소(`/`)로 서비스됩니다.
- **`_headers` 와 `.assetsignore` 는 자산 루트 안에**(= `dokkaebi/`) 있어야 적용됩니다.
  저장소 루트에 두면 무시됩니다.
- `worker.js` 는 자산 루트 **밖**(저장소 루트)에 있어야 합니다. 안에 두면 소스가
  그대로 서비스됩니다. 이 스크립트는 `/api/price`(네이버 시세 프록시)만 처리하고
  나머지는 자산으로 넘깁니다.

> ⚠️ 이 값들을 바꾸면 배포 결과물이 통째로 달라집니다. 실제로 자산 루트를 옮겼다가
> 사이트가 깨진 적이 있습니다. 바꾼 뒤에는 반드시 실제 주소를 열어 확인하세요.

## 문제가 생겼을 때

- 빌드 성공/실패는 PR의 **`Workers Builds: dokkaebi`** 체크에서 바로 보입니다.
- 빌드가 성공했는데 사이트가 이상하다면 배포는 됐고 **결과물이 잘못된** 경우입니다.
  `[assets] directory` 와 `_headers` 위치부터 확인하세요.
- 상세 로그: 대시보드 → Workers & Pages → `dokkaebi` → Deployments → 해당 빌드

## 수동 배포 / CI

대시보드 Git 연결을 쓰는 동안은 필요 없습니다.

```bash
npx wrangler login
npx wrangler deploy     # wrangler.toml 을 읽어 배포
npx wrangler dev        # 로컬 미리보기
```

CI로 배포하려면 `.github/workflows/deploy-cloudflare.yml` 에서
시크릿 `CLOUDFLARE_API_TOKEN`·`CLOUDFLARE_ACCOUNT_ID` 와 변수 `USE_CLOUDFLARE_ACTION=true` 를 설정하세요.

## 시세 데이터

**실제 시세가 연결되어 있습니다** — **299개 종목**(KOSPI 200 · KOSDAQ 99), 2018-01-02부터.
`.github/workflows/update-prices.yml` 이 **매 거래일 16:30(KST)** 에 자동으로 갱신하며,
그 커밋이 재배포까지 트리거하므로 따로 하실 일은 없습니다.

수동으로 즉시 갱신하려면 **Actions → `시세 데이터 갱신` → Run workflow** 를 실행하세요.

**장중 현재가**는 이 워커의 `/api/price` 가 담당합니다. 브라우저에서 네이버를 직접
부르면 CORS 에 막히므로 `worker.js` 가 서버 쪽에서 대신 받아 돌려줍니다.
③ 리밸런싱 탭의 **장중 자동 갱신**이 이 경로를 씁니다. 켜는 순간 한 번 받아오고,
그 뒤 반복 조회는 평일 08:55~15:40(서울) 에만 합니다. 장 밖에서는 쉽니다.

```
GET /api/price?codes=005930,000660
```

> 수집값은 **일별 종가(수정주가)** 이며 **배당은 반영되지 않은 가격수익률** 기준입니다.
> 배당수익률이 높은 종목은 실제 총수익보다 성과가 낮게 나옵니다.
