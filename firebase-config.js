// ─────────────────────────────────────────────────────────────
// Firebase 설정 파일  (이 파일만 본인 값으로 수정하면 됩니다)
// ─────────────────────────────────────────────────────────────
// 1) https://console.firebase.google.com 에서 프로젝트 생성
// 2) 좌측 "빌드 → Firestore Database" 에서 데이터베이스 만들기
// 3) 프로젝트 설정(⚙️) → 일반 → "내 앱"에서 웹 앱(</>) 추가
// 4) 표시되는 firebaseConfig 값을 아래에 그대로 붙여넣기
//
// ※ 여기의 apiKey 등은 비밀 값이 아니며 웹앱에 공개되어도 정상입니다.
//    실제 접근 제어는 Firestore 보안 규칙으로 합니다. (README 참고)

export const firebaseConfig = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT.appspot.com",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID"
};
