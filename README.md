# osan-fems — 인수인계

오산공장 FEMS(공장 에너지 관리 시스템) 자체 구축 프로젝트입니다.
외주 대신 시판 전력량계와 Firebase로 저비용 구축하고, 전력 절감 실적을 데이터로 입증하는 것이 목적입니다.

- 최종 작성: 2026-12-17
- 현재 단계: **계량기 2대(#7·#8) 실제 수신 중 · 대시보드(Cloudflare 사이트) 운영 시작 / 로그인·사용자별 화면 설정 추가**

---

## 1. 구성

```
Shelly Pro 3EM-400 (분전반)
   │  Wi-Fi, HTTPS (5분마다 1분 기록 5개를 묶어 전송)
   ▼
Firebase Realtime Database (프로젝트: osan-fems)
   │  비밀 문자열은 Cloudflare Worker 비밀값으로만 보관
   ▼
Cloudflare Worker (osan-fems.osan-top.workers.dev)
   │  로그인 확인 → Firebase 요청을 대신 전달 (원본 1분 기록은 쓰기 금지)
   ▼
대시보드 (React, HTML 한 파일) — 브라우저
```

| 항목 | 내용 |
|---|---|
| 계량기 | Shelly Pro 3EM-400 (3상 4선, 400A CT). 현재 1대, 최종 30대 계획 |
| 프로필 | triphase (기본값). EM `em:0`, EMData `emdata:0` 사용 |
| 통신 | Shelly 자체 Wi-Fi → 인터넷 → Firebase REST API. 중간 PC나 게이트웨이 없음 |
| 실행 위치 | Shelly 본체의 스크립트 기능 (mJS) |
| DB | Firebase Realtime Database, Spark(무료) 요금제로 시작 |

> 이전에는 인터넷 연결 없이 LoRa·HaLow 무선으로 사무실까지 모으는 방식을 검토했습니다(1위안은 솔내시스템 SMG-5420 + 시스템베이스 LoRa 조합). 현재는 **Shelly를 Wi-Fi에 붙여 Firebase로 직접 보내는 방식**으로 진행합니다.

## 2. 파일

| 경로 | 설명 |
|---|---|
| `shelly/shelly_firebase.js` | Shelly 웹 화면 Scripts에 붙여 넣는 전송 스크립트 |
| `firebase/database.rules.json` | Realtime Database 보안 규칙 |
| `test/test_sim.js` | Shelly·Firebase를 흉내 낸 PC 시뮬레이션 테스트 (`node test/test_sim.js`) |
| `dashboard/` | 대시보드 (React 19 + TypeScript + Vite + Tailwind, 그래프는 Apache ECharts, 모듈 칸은 react-grid-layout) |
| `cloudflare/worker.js`, `cloudflare/deploy.mjs` | Cloudflare 사이트: 로그인·세션, Firebase 전달(비밀 문자열을 서버에서 붙임), 배포 스크립트 |
| `cloudflare/test-worker.mjs` | 사이트 로그인·권한·경로 막기 시험 (모의 Firebase로 실행) |
| `tools/mock-firebase.mjs` | 모의 Firebase (가짜 계량기 4대, 시연·개발용) |
| `tools/verify-db.mjs` | 실제 Firebase 전체 기록 점검 (빠진 분·중복·규칙 위반·시계 차이) |
| `docs/BENCHMARK.md` | 화면 설계 때 참고한 FEMS 제품·공개 프로젝트 목록과 본 범위 |

**⚠ 이 저장소는 공개(public)입니다.** 스크립트와 규칙의 `SECRET_HERE` 자리에 들어갈 실제 비밀 문자열은 저장소에 넣지 않았습니다. 실제 값은 담당자(조세영 과장)가 따로 보관합니다. 스크립트와 규칙에 **같은 값**을 넣어야 합니다. 값이 노출되면 새 문자열(영문·숫자 20자 이상)로 바꿔 두 곳 모두 교체하세요.

## 3. 결정 사항과 이유

| 결정 | 이유 |
|---|---|
| 본체가 1분마다 저장하는 기록(EMData)을 **5분마다 묶어 전송** | 1분 해상도는 유지하면서 요청 수를 1/5로 줄임. 스크립트가 재시작되거나 통신이 끊겨도 본체 기록에서 다시 꺼내 보낼 수 있음 |
| 5분 경계(:00, :05 …)에 맞춰 전송 | 한전 최대수요전력(피크)이 15분 단위라, 15분 구간과 맞아야 피크 분석이 가능 |
| 사용 전력량(Wh)을 주값으로 사용 | 구간 합계가 정확하고 빈 구간이 생겨도 총량이 틀어지지 않음. 순간 전력은 보조값 |
| 인증 = 경로 안의 비밀 문자열 + 보안 규칙 | Firebase ID 토큰은 짧은 시간 뒤 만료되어 Shelly 스크립트에서 갱신하기 번거로움. 보안 규칙은 외부에서 볼 수 없으므로 경로 문자열이 비밀번호 역할을 함. HTTPS로 전송되어 중간에 노출되지 않음 |
| Realtime Database 사용 (Firestore 아님) | REST 형식이 단순해서 Shelly 스크립트로 다루기 쉬움 |

## 4. 데이터 구조

대시보드가 만들어 두는 경로 (원본 `log`는 건드리지 않음):

| 경로 | 내용 |
|---|---|
| `_daily/{id}/{YYYY-MM-DD}` | 하루 요약 (15분 사용량 96칸·기록된 분 수·최대수요 등). 지난 날을 한 번 계산하면 다시 내려받지 않음 |
| `_monthly/{id}/{YYYY-MM}` | 지난달 사용량 (확정된 달만) |
| `_meta/meters/{id}` | 설비 매핑: 이름·대분류·중분류·소분류·분전반·메모·순서 |
| `_meta/clock/{id}/{기기 시각}` | 기기 시계 보정 이력: 숫자(초) 또는 시간대 이름(예: `Europe/London`) |
| `_meta/clockobs/{id}` | 아직 보정하지 않은 시계 차이 (처음·마지막으로 본 시각). 2시간 이어지면 자동 보정 |
| `_users/{아이디}` | 로그인 사용자: 이름·권한·비밀번호 기록(솔트+HMAC)·사람별 화면 설정. **사이트에서는 Worker만 읽고 씀** |

경로: `fems/{SECRET}/{METER_ID}/...` — `METER_ID`는 비워 두면 기기 고유 ID(`Shelly.getDeviceInfo().id`, 예: `shellypro3em-a8032ab12345`, 없으면 MAC)로 자동 지정

```
fems/{SECRET}/shellypro3em-xxxxxxxxxxxx/
├─ latest                 # 5분마다 덮어씀
│   ├─ ts        마지막 1분 기록 시각 (UTC 유닉스 초)
│   ├─ name      Shelly 웹 화면 Settings > Device name 값 (설치 위치)
│   ├─ p         현재 합계 유효전력 (W)
│   ├─ e_total   누적 사용 전력량 (Wh, EMData.GetStatus의 total_act)
│   └─ up        Firebase 서버 수신 시각 (ms)
└─ log/
    └─ 2026-12-17/        # 한국시간 날짜
        └─ 1405           # 한국시간 HHMM (1분 기록 하나)
            ├─ ts            기록 시작 시각 (UTC 유닉스 초)
            ├─ e             1분 사용 전력량 합계 (Wh) = ea+eb+ec
            ├─ ea, eb, ec    상별 사용 전력량 (Wh)
            ├─ q             지상 무효전력량 합계 (VARh), 역률 계산용
            ├─ pmax          상별 최대 유효전력의 합 (W, 참고용 — 실제 3상 동시 최대와 다를 수 있음)
            ├─ va, vb, vc    상별 평균 전압 (V)
            └─ ia, ib, ic    상별 평균 전류 (A)
```

계량기를 늘릴 때는 같은 스크립트를 수정 없이 그대로 넣으면 됩니다. 경로 이름은 기기 ID로 자동으로 정해지고, 설치 위치는 각 기기의 Device name에 적으면 `latest.name`으로 함께 기록됩니다. 기기를 교체하면 ID가 바뀌어 새 경로로 쌓이므로, 교체 이력(옛 ID ↔ 새 ID)은 별도로 남겨야 합니다.

## 5. 스크립트 동작

1. 30초마다 실행. Shelly 시계(`sys.unixtime`)가 NTP로 맞춰지기 전에는 대기
2. 5분 경계 + 20초가 지나면 `EMData.GetData`로 마지막으로 보낸 이후의 1분 기록을 최대 5개 읽음
3. `HTTP.Request`로 Firebase에 다중 경로 PATCH 전송
   - Shelly는 PATCH를 직접 지원하지 않음(GET·POST·PUT·HEAD·DELETE만 가능) → **POST + `X-HTTP-Method-Override: PATCH` 헤더**로 우회
   - `?print=silent`로 응답 본문 생략 (성공 시 204)
4. 성공하면 마지막으로 보낸 기록 시각을 `Script.storage`에 저장 (재부팅 후에도 이어서 전송)
5. 실패하면 위치를 그대로 두고 다음 회차(30초 뒤)에 다시 시도. 밀린 기록은 30초마다 5개씩 따라잡음
6. 해당 구간에 본체 기록이 없으면(전원 꺼짐 등) 그 구간은 건너뜀

Shelly 스크립트 제약 때문에 `const`, 화살표 함수, 함수 끌어올리기(hoisting)를 쓰지 않았고, 날짜 계산은 `Date` 객체 대신 계산식으로 했습니다.

## 5-1. 대시보드

**화면** (왼쪽 메뉴)
- 모니터링: 종합 대시보드(기본 첫 화면, 가운데가 모듈 칸) · 사용량 보기(처음 시안 A: 가운데 전력 사용량·시간별 비교 고정) · 설비 구성 현황(계통도) · 사용량 조회
- 분석: 부하 곡선 · 최대수요 · 계량기 비교 · 전력 품질 · 기저부하
- 관리: 알림 · 설비 매핑 · 데이터 관리 · 사용자·화면 설정
- 사용량 그래프 단위: 1분 › 5분 › 15분 › 시간별 › 일별 › 월별, X축 범위는 단위별 버튼 + 휠·아래 막대로 조절
- 일부 분만 기록된 구간(예: 지금 진행 중인 15분에 5분만 들어옴)은 **그래프에서만** 구간 길이로 환산 (5분 ×3, 10분 ×1.5, 시간별은 60÷기록 분). 옅은 막대·"환산" 표시. 합계·최대수요는 실측 그대로
- 수신이 끊긴 계량기가 있으면 합계는 나머지 계량기 값으로 보이고, 그 구간은 노란 띠("n대 미수신")
- 테마: 다크(남색)·라이트, 위쪽 막대 버튼. 1920×1080 크롬 창(보이는 높이 약 950px)에 스크롤 없이 맞춤

**로그인·사용자별 화면**
- 처음 접속(`_users`가 비어 있을 때): `admin` / `1234`(관리자), `test` / `1234`(일반) 계정이 만들어짐 → **로그인 뒤 바로 비밀번호를 바꿀 것** (사용자·화면 설정 화면)
- 사람마다 저장: 테마, 시작 화면, 메뉴 접기, 대상, 즐겨찾기, 종합 대시보드 화면들
- 즐겨찾기: 위쪽 막대 제목 옆 ☆ → 지금 화면(대상·종합 대시보드 칸 배치 포함)이 사이드바 맨 위 "즐겨찾기"에 들어감
- 종합 대시보드 가운데: 기본은 가운데를 2×2로 나눠 왼쪽 위 한 칸(1/4)에 공장 전체, 나머지 세 칸을 위아래로 나눈 6칸. 칸 제목 줄을 끌어 옮기고 오른쪽 아래 모서리를 끌어 크기 조절, ⚙ 로 대상(전체·대/중/소분류·설비·오늘 사용량 n위)·보기(사용량·전력·15분 수요·시간별 비교·비중·숫자 요약·계측)·그래프 형식·단위 선택. 화면을 여러 개 만들어 골라 볼 수 있음
- 권한: 관리자 = 설비 매핑 수정·사용자 관리. 일반 = 보기 + 자기 화면 설정. 사이트에서 원본 1분 기록(`log`)은 누구도 바꾸거나 지울 수 없음
- PC에서 연 HTML(`npm run html`)·예시 화면은 서버가 없어서 로그인이 **사람별 화면 설정용일 뿐 보호 기능이 아님**

**실행·배포**
```
cd dashboard && npm install
npm run mock            # 모의 Firebase (http://localhost:9000, 비밀 문자열 DEMO)
npm run dev             # http://localhost:5173/?config=demo  (예시 데이터)
npm test                # 계산·환산·로그인 단위 시험
node ../cloudflare/test-worker.mjs   # 사이트 로그인·권한 시험 (모의 Firebase를 스스로 띄움)
npm run html -- cloudflare           # Cloudflare용 HTML 한 파일 (비밀 문자열 없음)
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node ../cloudflare/deploy.mjs
```
- `dashboard/public/config.json`(실제 dbUrl·secret)은 저장소에 없음 — 담당자 보관. 배포 스크립트가 여기서 secret을 읽어 Worker 비밀값으로만 올림
- 회사 로고는 `dashboard/src/brand/logo.png`에 두고 빌드 (공개 저장소라 로고 파일은 넣지 않음, `.gitignore`). 없으면 기본 아이콘

## 6. 검증 현황

**완료 (PC 시뮬레이션, `test/test_sim.js`)**
- 한국시간 자정을 넘기는 구간에서 45분 동안 통신 장애 3회 포함 실행 → 1분 기록 55건 누락·중복 없음
- 날짜·시각 키가 한국시간 기준으로 맞게 바뀜
- 1회 요청 크기 약 1.2KB (Shelly 요청 한도 8,192바이트)
- 응답 형식은 Shelly 공식 문서의 `EMData.GetData` 예시(키 51개, `data[].ts/period/values`)를 기준으로 흉내 냄

**공식 예제 대조 (2026-12-17)** — ALLTERCO/shelly-script-examples와 비교
- HTTP.Request 형식, Script.storage 사용, `sys.unixtime` 사용이 공식 예제와 같음
- 응답 성공 판정을 공식 예제처럼 200~299로 넓힘, `print`를 문자열 하나로 합쳐 출력
- `SSL_CA` 설정 추가 (아래 미검증 5)

**실제 수신 (2026-12-17, `tools/verify-db.mjs`)**
- #7: 처음 기록이 들어온 15:01 무렵 기기 시계가 영국 시간으로 바뀌어 06:01~06:30(= 한국 15:01~15:30)으로 기록되다가, 15:30 무렵 다시 한국 시간으로 돌아와 그 뒤로 정상. 실제 시각으로는 15:01부터 끊김 없이 들어옴 (기기 시각 순서로만 보면 06:30→15:01이 비어 보임). 15:01·15:30은 한 분이 두 이름("1501"+"0601", "0630"+"1530")으로 나뉘어 기록됨 — 두 조각의 전력량을 더하면 보통 1분 값이 되어 같은 분으로 판단하고 대시보드가 합쳐서 셈. 대시보드에 #7을 "영국 시간대"로 직접 지정해 둔 탓에 새 기록이 9시간 밀려 보였던 문제는 직접 지정해도 계속 감지하도록 고치고 "한국시간으로 보정"으로 맞춤 (옛 기록 +9시간, 그 뒤 기록은 그대로). `tools/verify-db.mjs`는 기기 시각 그대로 세므로 #7의 "빠진 분"이 크게 나옴
- #8: 14:45부터 수신. 1분 기록 중 2건(15:07, 15:15)에서 `e × 60`(1분 평균 전력)이 `pmax`(그 1분 상별 최대 전력 합)보다 큼 — 원인 미확인

**미검증 — 실기기에서 반드시 확인**
1. **Firebase가 `X-HTTP-Method-Override: PATCH`를 받는지.** 공식 문서에는 POST로 다른 메서드를 대신 보낼 수 있다고 되어 있지만 예시는 DELETE뿐임. 안 되면 Shelly 콘솔에 `FAIL`과 응답 코드가 찍힘 → 대안: 기록마다 PUT으로 개별 전송
2. **1분 기록의 `a_total_act_energy`가 그 1분 사용량인지, 누적값인지.** 공식 문서에 명시가 없음. 첫 전송 뒤 `latest.e_total`의 증가분과 `log`의 `e` 합계를 비교해서 확인. #8에서 두 값이 다른 구간이 있었으나, 그 판단은 공식 문서에 없는 가정(누적값의 기준 시점 등)에 기대고 있어 **결론 내지 않고 열어 둠** — Shelly 공식 앱의 CSV와 같은 구간을 나란히 비교해서 확인 필요
3. Shelly 본체가 1분 기록을 며칠 보관하는지 (공식 문서에 없음). 통신 장애가 이보다 길면 그 구간은 메울 수 없음
4. Shelly가 연결할 회사 Wi-Fi가 2.4GHz인지, 외부 인터넷(Google 주소)으로 나가는지
5. **Shelly 기본 인증서 묶음(ca.pem)이 Firebase(Google Trust Services) 인증서를 믿는지.** 목록이 공식 문서에 없음. 인증서 오류로 실패하면 GTS Root R1을 Settings → TLS Configuration의 CA 묶음에 올리고 `SSL_CA = "user_ca.pem"`. 임시로 `"*"`(검증 끔)도 가능하나 비권장

## 7. 남은 작업

- [ ] Shelly를 회사 Wi-Fi에 연결 (Shelly AP `ShellyPro3EM-xxxx` 접속 → `192.168.33.1` → Settings > Wi-Fi). 연결 후 **Shelly AP 끄기**와 **웹 화면 접속 비밀번호 설정** 필수 (스크립트 안의 비밀 문자열 보호)
- [ ] Firebase 콘솔에서 Realtime Database 생성. 웹 설정에 `databaseURL`이 아직 없음 → 생성 후 실제 주소를 스크립트 `DB_URL`에 반영. 현재 값은 싱가포르(asia-southeast1) 기준 추정 주소 `https://osan-fems-default-rtdb.asia-southeast1.firebasedatabase.app`
- [ ] `firebase/database.rules.json`에 실제 비밀 문자열을 넣어 규칙 탭에 게시
- [ ] Shelly 웹 화면 Scripts에 `shelly/shelly_firebase.js`를 붙여 넣고 실행 → 콘솔에 `OK 5 records` 확인 → 자동 실행 켜기
- [ ] 6장의 미검증 항목 2 확인 (#8 1분 기록 vs 누적값), #8 `e×60 > pmax` 2건 원인
- [x] 대시보드 작성 (Cloudflare 사이트, 일별 요약만 읽음)
- [ ] 사이트 `admin`·`test` 비밀번호 바꾸기 (처음 값 1234)
- [ ] 설비 매핑 화면에서 계량기별 이름·대분류·중분류·소분류 입력
- [ ] 요금 환산·원단위는 넣지 않음 (요금표·생산량 자료를 자동으로 받을 방법이 없어 제외). 역률은 무효전력을 제대로 못 잡아 제외

## 8. 용량·요금 주의

- Spark(무료) 한도: 저장 1GB, 다운로드 월 10GB, 동시 연결 100. **한도를 넘으면 그달 남은 기간 동안 DB가 멈춤** (추가 요금 대신)
- 요금 계산에는 데이터뿐 아니라 연결·암호화(HTTPS 핸드셰이크) 오버헤드도 들어가고, 보안 규칙에 거부된 요청도 포함됨
- 저장량 추정 (현재 항목 기준 1분 기록 1건 약 200바이트): 1대 월 약 9MB, 30대 월 약 260MB → 30대면 4개월 안팎에 1GB 도달. 30대로 늘리기 전에 ① 오래된 `log` 날짜를 내려받아 지우는 주기를 정하거나 ② Blaze(종량제)로 바꾸고 예산 알림 설정
- 실제 사용량은 Firebase 콘솔의 Realtime Database > 사용량 탭에서 1대로 며칠 측정 후 판단

## 9. 참고 문서

- Shelly Pro 3EM API: https://shelly-api-docs.shelly.cloud/gen2/Devices/Gen2/ShellyPro3EM
- EM (순시값): https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/EM
- EMData (1분 기록): https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/EMData
- HTTP (스크립트에서 외부 요청, 8KB 제한): https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/HTTP/
- Sys (unixtime): https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/Sys
- Shelly 스크립트 언어 기능: https://shelly-api-docs.shelly.cloud/gen2/Scripts/ShellyScriptLanguageFeatures
- Shelly 공식 스크립트 예제: https://github.com/ALLTERCO/shelly-script-examples
- Firebase Realtime Database REST API: https://firebase.google.com/docs/reference/rest/database
- Firebase Realtime Database 요금: https://firebase.google.com/docs/database/usage/billing
- 화면 설계 때 참고한 FEMS 화면·공개 프로젝트: [docs/BENCHMARK.md](docs/BENCHMARK.md)
