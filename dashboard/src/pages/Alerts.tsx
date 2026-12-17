// 알림: 화면을 열 때마다 Firebase 값으로 다시 판정 (따로 저장·설정하는 값 없음)
// 분류 — grid-pulse(Spike·Sustain·Silence), Schneider PME Smart Alarm(전력 품질·시스템 상태),
// building-power-monitor 알람 구조(종류·값·기준·메시지), ABB Ability 알림 목록 참고
import { useState } from "react";
import { useFems } from "../state";
import { useOverview } from "../overview-data";
import { Badge, Card, CardBody, CardHeader, Empty, ErrorBox, LevelIcon, Note, Segmented, Spinner, Table, fmt } from "../components/ui";
import { PF_REF, UB_REF } from "../lib/analysis";

type F = "all" | "critical" | "warning" | "info";

export default function Alerts() {
  const ov = useOverview();
  const { setSel, go } = useFems();
  const [f, setF] = useState<F>("all");
  if (ov.error) return <ErrorBox error={ov.error} />;
  if (!ov.data) return <Spinner />;
  const list = ov.data.alerts.filter((a) => f === "all" || a.level === f);
  const cnt = (l: F) => ov.data!.alerts.filter((a) => a.level === l).length;

  return (
    <>
      <Segmented value={f} onChange={setF} options={[
        { value: "all", label: `전체 ${ov.data.alerts.length}` }, { value: "critical", label: `심각 ${cnt("critical")}` },
        { value: "warning", label: `주의 ${cnt("warning")}` }, { value: "info", label: `참고 ${cnt("info")}` }]} />
      <Card>
        <CardHeader title="현재 알림" desc="오늘 기록과 최근 4주 요약으로 판정합니다. 행을 누르면 그 계량기의 부하 곡선으로 이동" />
        <CardBody className="px-0">
          {list.length === 0 ? <div className="px-5"><Empty>해당하는 알림이 없습니다</Empty></div> : (
            <Table>
              <thead><tr><th></th><th>분류</th><th>내용</th><th>계량기</th><th className="text-right!">값</th><th className="text-right!">기준</th></tr></thead>
              <tbody>
                {list.map((a, i) => (
                  <tr key={i} className="cursor-pointer" onClick={() => { setSel(a.meterId); go(a.kind === "전압" || a.kind === "역률" || a.kind === "불평형" ? "quality" : "load"); }}>
                    <td className="w-8"><LevelIcon level={a.level} /></td>
                    <td><Badge tone={a.level === "critical" ? "critical" : a.level === "warning" ? "warning" : "info"}>{a.kind}</Badge></td>
                    <td><div className="font-medium">{a.title}</div><div className="text-xs text-muted-foreground">{a.detail}</div></td>
                    <td className="whitespace-nowrap">{a.meterName}</td>
                    <td className="text-right tabular-nums">{a.value === undefined ? "–" : fmt(a.value, a.value < 2 ? 3 : 1)}</td>
                    <td className="text-right tabular-nums">{a.threshold === undefined ? "–" : fmt(a.threshold, a.threshold < 2 ? 3 : 1)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="판정 기준" desc="모두 Firebase에 들어오는 값만으로 자동 판정 — 따로 입력하는 값 없음" />
        <CardBody className="px-0">
          <Table>
            <thead><tr><th>분류</th><th>등급</th><th>조건</th></tr></thead>
            <tbody>
              <tr><td>통신</td><td>심각/주의</td><td>latest.up(서버 수신 시각)이 1시간 넘게 멈춤 → 끊김 · 12분 넘게 멈춤 → 지연 (Shelly는 5분마다 전송)</td></tr>
              <tr><td>시계</td><td>주의</td><td>마지막 1분 기록 시각이 수신 시각보다 30분 넘게 늦음 → 기기 시계(시간대·NTP) 확인. 시계가 틀리면 기록이 엉뚱한 시각·날짜에 쌓임</td></tr>
              <tr><td>누락</td><td>참고/주의</td><td>오늘 0시(오늘 처음 기록된 계량기는 첫 기록)부터 지금(최근 10분 제외)까지 1분 기록이 5분 이상 빠짐 · 60분 이상이면 주의</td></tr>
              <tr><td>전압</td><td>주의</td><td>1분 평균 전압이 허용 범위를 벗어남 (220V 기준 207~233V)</td></tr>
              <tr><td>역률</td><td>참고</td><td>오늘 역률(유효·지상 무효 전력량 기준) {PF_REF * 100}% 미만</td></tr>
              <tr><td>계측</td><td>주의</td><td>① 1분 사용량으로 구한 전력이 전압×전류보다 큰 분이 20% 넘음 ② 1분 기록 e 합계가 같은 구간 누적 계량값(e_total) 증가와 10% 넘게 다름 (이 브라우저가 10분 넘게 본 경우)</td></tr>
              <tr><td>불평형</td><td>참고</td><td>오늘 평균 전류 불평형률 {UB_REF}% 초과 (평균 전류 1A 이상인 분만)</td></tr>
              <tr><td>수요</td><td>주의</td><td>오늘 15분 최대수요가 이번 달 앞선 날들의 최대보다 큼</td></tr>
              <tr><td>이상</td><td>주의/참고</td><td>15분 수요가 최근 4주 같은 요일 종류(평일/주말) 최대보다 20% 이상 큼 · 최대치를 2시간 넘게 계속 넘음</td></tr>
            </tbody>
          </Table>
        </CardBody>
      </Card>
      <Note>알림은 화면을 열어 둔 동안 1분마다 다시 판정됩니다. 문자·메일 발송은 서버가 필요해 넣지 않았습니다.</Note>
    </>
  );
}
