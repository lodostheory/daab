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
| `einfomax-requestsubject.json` | 무역보험공사 환율표의 원천 응답 (`POST ksureapi.einfomax.co.kr/requestsubject`) | 2026-09-28 13:53 KST 고시, 러너(`probe-fxgold.yml`) 로그의 원문. 길이(3,039자)까지 서버가 준 것과 같다. 일곱 쌍을 청했을 때라 멈춘 교차 환율 셋이 들어 있다 — 파서가 거르는지 보는 데 쓴다 |
| `naver-gold-GCcv1.json` | 네이버 국제 금 상세 (`api.stock.naver.com/marketindex/metals/GCcv1`) | 2026-09-28 14:20 KST, 러너 로그. 쓰지 않는 키(차트 이미지 주소 등)는 뺐고 값은 손대지 않았다 |
| `naver-gold-GCcv1-prices.json` | 같은 곳의 최근 일별 종가 (`…/GCcv1/prices`) | 같은 때, 원문 그대로 |
| `einfomax-requestsubject-vnd-aud.json` | 같은 환율 원천에 VND·AUD·USD·(없는 코드 둘)·GBP·HKD 를 청한 응답 | 2026-12-03 15:44 KST 고시, 러너 로그 원문. 없는 코드 자리에 `null` 이 온다는 것까지 들어 있다 |
| `naver-gold-GCcv1-prices-5pages.json` | 국제 금 일별 종가 1~5쪽 (`…/GCcv1/prices?page=1..5&pageSize=60`) | 2026-12-03, 러너 로그. 쪽 배열로 묶었을 뿐 각 쪽의 값은 그대로 |
| `naver-index-KOSPI-KOSDAQ.json` | 코스피·코스닥 (`polling.finance.naver.com/api/realtime/domestic/index/KOSPI,KOSDAQ`) | 2026-12-03 15:21 KST 장중, 러너 로그 원문 |

## ETF

| 파일 | 무엇 | 언제·어디서 |
|---|---|---|
| `naver-realtime-etf-069500-0167A0.json` | 실시간 시세에 ETF 둘을 청한 응답 (`polling.finance.naver.com/api/realtime/domestic/stock/069500,0167A0`) — 영문 섞인 코드도 같은 모양으로 온다 | 2026-12-03 장중, 러너의 임시 진단 워크플로(`probe-etf.yml`, 받은 뒤 지움) 로그 원문 |
| `naver-sisejson-069500.txt` | KODEX 200 일별 시세 (`api.finance.naver.com/siseJson.naver`, 2026-11-17 ~ 12-03) | 같은 때, 원문 그대로 (JSON 이 아니라 작은따옴표 배열) |
| `naver-sisejson-0167A0.txt` | SOL AI반도체TOP2플러스 일별 시세, 같은 기간 | 같은 때, 원문 그대로 |
| `naver-etf-list-top3.json` | ETF 목록 (`finance.naver.com/api/sise/etfItemList.nhn`, EUC-KR) 의 앞 세 줄 | 같은 때. 1,194줄 가운데 세 줄만 남겼고 줄 안의 값은 그대로 |

## 미국 주식

| 파일 | 무엇 | 언제·어디서 |
|---|---|---|
| `naver-worldstock-NVDA.O.json` | 엔비디아 실시간 (`polling.finance.naver.com/api/realtime/worldstock/stock/NVDA.O`) — 정규장 종가와 데이마켓(OVERNIGHT) 거래 중인 시간외 값 | 2026-12-18 16:17 KST, 러너의 임시 진단 워크플로(`probe-us.yml`, 받은 뒤 지움) 로그 원문 |
| `naver-worldstock-NVDA.O-premarket.json` | 같은 곳, 프리마켓(`PRE_MARKET`) 거래 중 | 2026-12-18 18:41 KST, 배포 뒤 러너 로그 원문 |
| `naver-worldstock-NVDA.O-aftermarket.json` | 같은 곳, 애프터마켓(`AFTER_MARKET`) 거래 중 · 정규장은 막 끝난 12-18 장 종가 | 2026-12-19 07:11 KST, 배포 뒤 러너 로그 원문 |
| `naver-ac-NVDA.json` | 네이버 증권 자동완성 `ac.stock.naver.com/ac?q=NVDA` | 같은 때, 원문 그대로 |
| `naver-ac-berkshire.json` | 같은 곳 `q=버크셔` — 코드가 `BRKb`·`BRKa`(소문자)·`BHLB.K` 로 온다 | 같은 날 16:21 KST, 원문 그대로 |

## 당일 외국인

| 파일 | 무엇 | 언제·어디서 |
|---|---|---|
| `naver-broker-trades.json` | 거래원 매매 (`stock.naver.com/api/stockSecurity/items/v2/domestic/<코드>/broker-trades`) 네 종목. `foreignEstimate` 가 외국계 추정, ETF 는 `null` | 2026-12-24 10:59 KST 장중, 러너의 임시 진단 워크플로 로그. 종목코드로 묶었을 뿐 값은 원문 |
| `naver-investor-trend.json` | 투자자별 매매 (`…/investor-trend/v2/domestic/<코드>?exchangeType=krx&size=2`) 세 종목. 장중이라 맨 위가 전 거래일(12-23) | 같은 날 10:58 KST, 같은 방식 |

## 해외 지수

| 파일 | 무엇 | 언제·어디서 |
|---|---|---|
| `naver-worldindex-IXIC-VNI.json` | 나스닥 종합·VN-Index (`polling.finance.naver.com/api/realtime/worldstock/index/.IXIC,.VNI`). 나스닥은 마감, VN-Index 는 개장 전(`PREOPEN`, 15분 지연) | 2026-12-24 11:03 KST, 러너의 임시 진단 워크플로 로그 원문 |
