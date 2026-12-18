// 메뉴 구성 (사이드바·즐겨찾기·내 설정의 시작 화면 목록이 함께 씀)
import type { ReactNode } from "react";
import {
  Activity, BarChart3, Bell, Cable, ChartArea, Database, Gauge, LayoutDashboard, MoonStar, Network, Table2, UserCog, Waves,
} from "lucide-react";
import type { Page } from "./state";

export interface NavItem { page: Page; label: string; icon: ReactNode; desc: string; color: string }
export const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "모니터링", items: [
      { page: "a", label: "종합 대시보드", icon: <LayoutDashboard />, color: "#38bdf8", desc: "기본 첫 화면. 양옆은 에너지 현황·최대수요·검침·계측·알림, 가운데 칸은 사용자별로 골라 배치 (끌어서 옮기기·크기 조절)" },
      { page: "overview", label: "사용량 보기", icon: <ChartArea />, color: "#3b8eea", desc: "처음 시안 A: 에너지 현황·최대수요, 전력 사용량 그래프·시간별 비교, 검침·계측·알림을 한 화면에 (가운데 고정)" },
      { page: "c", label: "설비 구성 현황", icon: <Network />, color: "#818cf8", desc: "계통도(공장 › 대분류 › 중·소분류 › 계량기) 위에 계량기별 지금 전력" },
      { page: "usage", label: "사용량 조회", icon: <Table2 />, color: "#2dd4bf", desc: "단위·기간별 사용량 그래프와 대분류›중분류›소분류 표, CSV 저장" },
    ],
  },
  {
    group: "분석", items: [
      { page: "load", label: "부하 곡선", icon: <Activity />, color: "#22d3ee", desc: "1분 단위 전력과 지난날 비교" },
      { page: "peak", label: "최대수요", icon: <Gauge />, color: "#fb7185", desc: "15분 평균 수요전력의 월간 분석" },
      { page: "compare", label: "계량기 비교", icon: <BarChart3 />, color: "#a78bfa", desc: "기간별 사용량 순위와 이전 기간 대비" },
      { page: "quality", label: "전력 품질", icon: <Waves />, color: "#2dd4bf", desc: "상별 전압·전류, 불평형" },
      { page: "baseload", label: "기저부하", icon: <MoonStar />, color: "#818cf8", desc: "꺼지지 않는 부하와 수요 분포" },
    ],
  },
  {
    group: "관리", items: [
      { page: "alerts", label: "알림", icon: <Bell />, color: "#fb7185", desc: "통신·데이터·전력 이상" },
      { page: "meters", label: "설비 매핑", icon: <Cable />, color: "#38bdf8", desc: "계량기 ID ↔ 설치 위치·측정 설비 대응표, 기기 시간대 (Firebase _meta 에 저장)" },
      { page: "data", label: "데이터 관리", icon: <Database />, color: "#e879f9", desc: "용량, 내보내기, 백업·정리" },
      { page: "settings", label: "사용자·화면 설정", icon: <UserCog />, color: "#94a3b8", desc: "내 비밀번호, 테마·시작 화면, 즐겨찾기 정리, 사용자 관리(관리자)" },
    ],
  },
];
export const ALL = NAV.flatMap((g) => g.items);
