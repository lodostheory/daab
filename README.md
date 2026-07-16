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
  - **횟수** = 일자별 입력된 이름 수 (자동), **금액** = 횟수 × 10,000원 (자동)
  - 같은 날짜에 같은 이름은 한 번만 기록됩니다(출석은 하루 1회).
  - 표의 이름을 클릭하면 삭제되며, 삭제 시 비밀번호 `5676`을 입력해야 합니다.
- **자주 입력하는 교직원 버튼**: 이름을 입력하고 [+ 버튼 등록] → 버튼 클릭 한 번으로 선택한 날짜에 추가.
- **집계데이터 탭**: 교직원 이름별 횟수, **개인부담**(횟수 × 4,000원), **지원**(횟수 × 6,000원), 합계.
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
