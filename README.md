# osan-fems — 인수인계

오산공장 FEMS(공장 에너지 관리 시스템) 자체 구축 프로젝트입니다.
외주 대신 시판 전력량계와 Firebase로 저비용 구축하고, 전력 절감 실적을 데이터로 입증하는 것이 목적입니다.

- 최종 작성: 2026-12-17
- 현재 단계: **스크립트 작성 및 PC 시뮬레이션 검증 완료 / 실기기·실DB 미검증**

---

## 1. 구성

```
Shelly Pro 3EM-400 (분전반)
   │  Wi-Fi, HTTPS (5분마다 1분 기록 5개를 묶어 전송)
   ▼
Firebase Realtime Database (프로젝트: osan-fems)
   │
   ▼
대시보드 (미작성)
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

**미검증 — 실기기에서 반드시 확인**
1. **Firebase가 `X-HTTP-Method-Override: PATCH`를 받는지.** 공식 문서에는 POST로 다른 메서드를 대신 보낼 수 있다고 되어 있지만 예시는 DELETE뿐임. 안 되면 Shelly 콘솔에 `FAIL`과 응답 코드가 찍힘 → 대안: 기록마다 PUT으로 개별 전송
2. **1분 기록의 `a_total_act_energy`가 그 1분 사용량인지, 누적값인지.** 공식 문서에 명시가 없음. 첫 전송 뒤 `latest.e_total`의 증가분과 `log`의 `e` 합계를 비교해서 확인
3. Shelly 본체가 1분 기록을 며칠 보관하는지 (공식 문서에 없음). 통신 장애가 이보다 길면 그 구간은 메울 수 없음
4. Shelly가 연결할 회사 Wi-Fi가 2.4GHz인지, 외부 인터넷(Google 주소)으로 나가는지
5. **Shelly 기본 인증서 묶음(ca.pem)이 Firebase(Google Trust Services) 인증서를 믿는지.** 목록이 공식 문서에 없음. 인증서 오류로 실패하면 GTS Root R1을 Settings → TLS Configuration의 CA 묶음에 올리고 `SSL_CA = "user_ca.pem"`. 임시로 `"*"`(검증 끔)도 가능하나 비권장

## 7. 남은 작업

- [ ] Shelly를 회사 Wi-Fi에 연결 (Shelly AP `ShellyPro3EM-xxxx` 접속 → `192.168.33.1` → Settings > Wi-Fi). 연결 후 **Shelly AP 끄기**와 **웹 화면 접속 비밀번호 설정** 필수 (스크립트 안의 비밀 문자열 보호)
- [ ] Firebase 콘솔에서 Realtime Database 생성. 웹 설정에 `databaseURL`이 아직 없음 → 생성 후 실제 주소를 스크립트 `DB_URL`에 반영. 현재 값은 싱가포르(asia-southeast1) 기준 추정 주소 `https://osan-fems-default-rtdb.asia-southeast1.firebasedatabase.app`
- [ ] `firebase/database.rules.json`에 실제 비밀 문자열을 넣어 규칙 탭에 게시
- [ ] Shelly 웹 화면 Scripts에 `shelly/shelly_firebase.js`를 붙여 넣고 실행 → 콘솔에 `OK 5 records` 확인 → 자동 실행 켜기
- [ ] 6장의 미검증 항목 1, 2 확인
- [ ] 대시보드 작성 — `latest`와 일별 요약만 읽게 할 것 (전체 이력을 매번 내려받으면 무료 다운로드 한도를 금방 넘음)
- [ ] 15분 단위 피크, 시간대별(경부하·중간·최대부하) 요금 환산, 생산량 대비 원단위(kWh/톤) 계산
- [ ] 계량기 번호 ↔ 설치 위치·설비 대응표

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
