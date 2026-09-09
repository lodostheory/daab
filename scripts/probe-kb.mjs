/*
 * probe-kb.mjs — KB증권 OpenAPI 창구가 '연결 자체'가 되는지만 확인하는 일회성 진단.
 *
 * 왜 필요한가: KB 의 운영 서버는 https://developer.kbsec.com:32484 로,
 * 443 이 아닌 비표준 포트다. Cloudflare Workers 의 outbound fetch 가 이 포트로
 * 나갈 수 있는지 문서로는 알 수 없고, 개발 컨테이너는 외부망이 막혀 있어
 * 확인할 방법이 없다. 추측하지 않고 실제로 찔러 본다.
 *
 * 자격증명은 쓰지 않는다. 더미 값으로 토큰 발급을 요청해서 '거절당하는지'를 본다 —
 * 거절 응답이 왔다는 건 DNS·TLS·포트가 전부 살아 있다는 뜻이다. 우리가 알고 싶은
 * 건 인증 성공 여부가 아니라 '전화가 걸리는가'뿐이다.
 *
 * 아무것도 커밋하지 않고 로그만 남긴다.
 */

const TARGETS = [
  ['운영 서버 (문서에 적힌 포트)', 'https://developer.kbsec.com:32484/oauth2/token'],
  ['같은 호스트 443 (대조군)', 'https://developer.kbsec.com/oauth2/token'],
];

// 실제 키가 아니다. 서버가 400/401 로 거절하는 것이 정상이고, 그 거절이 곧 '연결됨'이다.
const BODY = {
  dataHeader: { ipAddr: '', macAddr: '' },
  dataBody: { appKey: 'PROBE-NOT-A-REAL-KEY', appSecret: 'PROBE-NOT-A-REAL-SECRET', grantType: 'client_credentials' },
};

const TIMEOUT_MS = 15000;

async function probe(label, url) {
  console.log('\n' + '─'.repeat(64));
  console.log(`▶ ${label}`);
  console.log(`  ${url}`);
  const t0 = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(BODY),
      signal: ac.signal,
    });
    const text = await res.text();
    console.log(`  ✅ 연결됨 — HTTP ${res.status} (${Date.now() - t0}ms)`);
    console.log(`  content-type: ${res.headers.get('content-type') || '(없음)'}`);
    console.log(`  본문 앞부분: ${text.slice(0, 400).replace(/\s+/g, ' ')}`);
    return { ok: true, status: res.status };
  } catch (e) {
    // 여기 걸리면 포트가 막혔거나 TLS 가 안 맞거나 호스트가 없는 것이다.
    console.log(`  ❌ 연결 실패 (${Date.now() - t0}ms)`);
    console.log(`  ${e.name}: ${e.message}`);
    if (e.cause) console.log(`  원인: ${e.cause.code || ''} ${e.cause.message || e.cause}`);
    return { ok: false, error: String(e.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

const results = [];
for (const [label, url] of TARGETS) results.push([label, await probe(label, url)]);

// Worker 를 거친 경로도 같이 본다. 이게 진짜 알고 싶은 것 — 러너에서 되는 것과
// Cloudflare Workers 런타임에서 되는 것은 별개다.
const workerUrl = process.env.PROBE_WORKER_URL;
if (workerUrl) {
  console.log('\n' + '='.repeat(64));
  console.log('▶ 배포된 Worker 를 통한 확인 (Cloudflare 런타임에서 나가는 경로)');
  console.log(`  ${workerUrl}`);
  try {
    const res = await fetch(workerUrl);
    console.log(`  HTTP ${res.status}`);
    console.log('  ' + (await res.text()).slice(0, 1200));
  } catch (e) {
    console.log(`  ❌ Worker 호출 실패: ${e.message}`);
  }
}

console.log('\n' + '='.repeat(64));
console.log('요약');
for (const [label, r] of results) {
  console.log(`  ${r.ok ? '연결됨 HTTP ' + r.status : '실패 — ' + r.error}  ← ${label}`);
}
console.log('\n※ HTTP 400/401 은 정상입니다. 더미 키를 보냈으니 거절당하는 것이 맞고,');
console.log('  거절 응답이 왔다는 것은 DNS·TLS·포트가 모두 살아 있다는 뜻입니다.');
