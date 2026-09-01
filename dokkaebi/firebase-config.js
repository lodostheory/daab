// ─────────────────────────────────────────────────────────────
// Firebase 설정 (도깨비 리밸런서)
// ─────────────────────────────────────────────────────────────
// 저장소 루트의 firebase-config.js 와 같은 프로젝트를 씁니다.
// 배포되는 사이트의 자산 루트가 dokkaebi/ 폴더라, 루트 파일을 상대경로로
// 참조할 수 없어 이 폴더에도 두었습니다. 값을 바꾼다면 두 파일을 함께 고치세요.
//
// ※ apiKey 등은 비밀 값이 아니며 웹앱에 공개되어도 정상입니다.
//    실제 접근 제어는 Firestore 보안 규칙으로 합니다. (README 참고)
//    도깨비는 로그인한 본인만 자기 문서를 읽고 쓸 수 있게 규칙을 걸어야 합니다.

export const firebaseConfig = {
  apiKey: "AIzaSyCKjCecK0DiDlZxi6LKJuznnG2whbUo7_Q",
  authDomain: "daab-546d7.firebaseapp.com",
  projectId: "daab-546d7",
  storageBucket: "daab-546d7.firebasestorage.app",
  messagingSenderId: "328961417690",
  appId: "1:328961417690:web:2fadbe92b9293beec860e3",
  measurementId: "G-86QD513YRP"
};

/** Firestore 컬렉션. 문서 ID = 로그인 사용자의 uid */
export const USER_COLLECTION = "dokkaebi_users";

/** Firebase SDK 버전 (루트 앱과 동일하게 유지) */
export const FS_VER = "10.12.2";

/**
 * Firebase SDK 모듈을 받아오는 위치.
 * 사내망처럼 gstatic 이 막힌 환경이라면 SDK 를 직접 받아 두고
 * 이 값을 "./vendor/firebase/" 같은 로컬 경로로 바꾸면 됩니다.
 */
export const FS_BASE = `https://www.gstatic.com/firebasejs/${FS_VER}/`;
