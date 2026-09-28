# 실제 응답 샘플

여기 있는 파일은 **손으로 만든 것이 아니라 실제로 받은 응답**입니다.
`naver-realtime-005930.json` 은 2026-09-07 10:46 KST(장중)에
`.github/workflows/probe-realtime.yml` 이 러너에서 받아 로그에 찍은 원문입니다.

이걸 남겨 두는 이유가 있습니다. 처음 `parseRealtime` 을 쓸 때 응답 형태를
`cd`/`nv` 로 **추측**했고, 테스트도 그 추측대로 만들어서 전부 통과했지만
실제 서비스에서는 한 종목도 파싱하지 못했습니다. 실제 키는
`itemCode`/`closePrice` 였습니다.

네이버가 형태를 또 바꾸면 진단 워크플로를 다시 돌려 이 파일을 갱신하고,
테스트를 그 파일에 맞추세요. 추측으로 만든 픽스처는 아무것도 보장하지 않습니다.

## 환율·금시세

| 파일 | 무엇 | 언제·어디서 |
|---|---|---|
| `einfomax-requestsubject.json` | 무역보험공사 환율표의 원천 응답 (`POST ksureapi.einfomax.co.kr/requestsubject`) | 2026-09-28 13:53 KST 고시, 러너(`probe-fxgold.yml`) 로그의 원문. 길이(3,039자)까지 서버가 준 것과 같다 |
| `koreagoldx-api-main.json` | 한국금거래소 `/api/main` 응답 (실시간 국제시세) | web.archive.org 보관본(2025-10-13 17:49). 사이트가 러너의 접속을 막아(403) 보관본으로 받았다 |
| `koreagoldx-standard-price.json` | 한국금거래소 `/api/main/chart` 응답 가운데 `standardPrice`(매매기준가)만 | 같은 보관본. 나머지(차트용 목록 83KB)는 쓰지 않아 뺐다. 값은 손대지 않았다 |
