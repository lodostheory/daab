/*
 * auth.js — 구글 로그인 + 개인 설정 클라우드 동기화
 *
 * 로그인하지 않으면 앱은 지금까지처럼 localStorage 만 씁니다(오프라인 동작).
 * 로그인하면 그 위에 Firestore 문서 하나(dokkaebi_users/{uid})가 얹혀,
 * 같은 계정으로 접속한 다른 기기에서도 같은 포트폴리오를 보게 됩니다.
 *
 * ⚠ 보안: 이 문서에는 보유 종목·수량·현금 같은 개인 재무정보가 들어갑니다.
 *   Firestore 보안 규칙으로 "본인 문서만" 접근하도록 반드시 막아야 합니다.
 *   규칙을 걸지 않으면 주소를 아는 누구나 남의 포트폴리오를 읽을 수 있습니다.
 *
 *     match /dokkaebi_users/{uid} {
 *       allow read, write: if request.auth != null && request.auth.uid == uid;
 *     }
 *
 * Firebase SDK 는 필요할 때(로그인 버튼을 누르거나 이전 세션이 남아 있을 때)만
 * 불러옵니다. 네트워크가 막혀 있어도 앱 본체는 그대로 동작해야 하므로,
 * 모든 실패는 삼켜서 '로컬 전용' 상태로 떨어뜨립니다.
 */

import { firebaseConfig, USER_COLLECTION, FS_BASE } from './firebase-config.js';

const CDN = (m) => `${FS_BASE}firebase-${m}.js`;

let mods = null;      // { app, auth, store }
let app = null;
let auth = null;
let db = null;
let loadError = null;

/** SDK 를 한 번만 불러온다. 실패하면 null 을 돌려주고 이유를 남긴다. */
async function ensureSdk() {
  if (mods) return mods;
  if (loadError) return null;
  try {
    const [a, u, s] = await Promise.all([
      import(CDN('app')), import(CDN('auth')), import(CDN('firestore')),
    ]);
    mods = { app: a, auth: u, store: s };
    app = a.initializeApp(firebaseConfig);
    auth = u.getAuth(app);
    db = s.getFirestore(app);
    return mods;
  } catch (e) {
    loadError = e;
    console.warn('[auth] Firebase SDK 로드 실패 — 로컬 전용으로 동작합니다.', e);
    return null;
  }
}

export const cloud = {
  user: null,
  ready: false,
  error: null,

  /**
   * 로그인 상태 변화를 구독한다. 페이지를 열 때 이전 세션이 남아 있으면
   * 자동으로 복구된다.
   * @param {(user: {uid,email,displayName,photoURL}|null) => void} cb
   */
  async watch(cb) {
    const m = await ensureSdk();
    if (!m) {
      this.ready = true;
      this.error = '로그인 기능을 불러오지 못했습니다 (네트워크 또는 설정 문제).';
      cb(null);
      return;
    }
    m.auth.onAuthStateChanged(auth, (u) => {
      this.user = u ? {
        uid: u.uid, email: u.email,
        displayName: u.displayName, photoURL: u.photoURL,
      } : null;
      this.ready = true;
      cb(this.user);
    });
  },

  /** 구글 팝업 로그인 */
  async signIn() {
    const m = await ensureSdk();
    if (!m) throw new Error(this.error || '로그인 기능을 사용할 수 없습니다.');
    const provider = new m.auth.GoogleAuthProvider();
    try {
      await m.auth.signInWithPopup(auth, provider);
    } catch (e) {
      // 사용자가 팝업을 닫은 건 오류가 아니다
      if (e && /popup-closed-by-user|cancelled-popup-request/.test(e.code || '')) return;
      if (e && /unauthorized-domain/.test(e.code || '')) {
        throw new Error(
          '이 도메인이 Firebase에 등록되어 있지 않습니다. ' +
          'Firebase 콘솔 → Authentication → Settings → 승인된 도메인에 현재 주소를 추가하세요.'
        );
      }
      if (e && /operation-not-allowed/.test(e.code || '')) {
        throw new Error(
          'Google 로그인 제공업체가 꺼져 있습니다. ' +
          'Firebase 콘솔 → Authentication → Sign-in method 에서 Google 을 사용 설정하세요.'
        );
      }
      throw e;
    }
  },

  async signOut() {
    const m = await ensureSdk();
    if (!m) return;
    await m.auth.signOut(auth);
  },

  /** 내 문서 읽기. 없으면 null */
  async load() {
    const m = await ensureSdk();
    if (!m || !this.user) return null;
    const snap = await m.store.getDoc(m.store.doc(db, USER_COLLECTION, this.user.uid));
    if (!snap.exists()) return null;
    const d = snap.data();
    return { state: d.state || null, updatedAt: d.updatedAt || null };
  },

  /** 내 문서 쓰기 */
  async save(state) {
    const m = await ensureSdk();
    if (!m || !this.user) return false;
    await m.store.setDoc(
      m.store.doc(db, USER_COLLECTION, this.user.uid),
      {
        state,
        email: this.user.email || null,
        updatedAt: m.store.serverTimestamp(),
        client: new Date().toISOString(),
      },
      { merge: true }
    );
    return true;
  },

  /** 내 문서 삭제 (클라우드 기록만 지운다. 이 기기 설정은 그대로) */
  async remove() {
    const m = await ensureSdk();
    if (!m || !this.user) return false;
    await m.store.deleteDoc(m.store.doc(db, USER_COLLECTION, this.user.uid));
    return true;
  },
};
