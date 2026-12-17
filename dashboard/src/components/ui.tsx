// 기본 UI 조각 — shadcn/ui(카드·배지·버튼 모양, 색 토큰)와 Tremor(Tracker·BarList·KPI) 패턴을 직접 구현
import { type ReactNode, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleAlert, Info, Loader2, WifiOff } from "lucide-react";
import type { MeterStatus } from "../lib/types";

export function cn(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("rounded-xl border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)]", className)}>{children}</div>;
}

export function CardHeader({ title, desc, action, icon }: { title: ReactNode; desc?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4 pb-2">
      <div className="min-w-0">
        <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">{icon}{title}</h3>
        {desc && <p className="mt-0.5 text-[13px] text-muted-foreground">{desc}</p>}
      </div>
      {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}

export function CardBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("px-5 pb-5", className)}>{children}</div>;
}

type BadgeTone = "default" | "good" | "warning" | "critical" | "info" | "outline";
export function Badge({ tone = "default", children, className }: { tone?: BadgeTone; children: ReactNode; className?: string }) {
  const t: Record<BadgeTone, string> = {
    default: "bg-muted text-foreground",
    outline: "border text-muted-foreground",
    good: "bg-good/12 text-text-good",
    warning: "bg-warning/18 text-text-warning",
    critical: "bg-critical/12 text-text-critical",
    info: "bg-primary/12 text-primary",
  };
  return <span className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", t[tone], className)}>{children}</span>;
}

export function Button({ children, onClick, variant = "outline", size = "md", disabled, title, className, type = "button" }: {
  children: ReactNode; onClick?: () => void; variant?: "primary" | "outline" | "ghost" | "danger"; size?: "sm" | "md"; disabled?: boolean; title?: string; className?: string; type?: "button" | "submit";
}) {
  const v = {
    primary: "bg-primary text-primary-foreground hover:opacity-90",
    outline: "border bg-card hover:bg-muted",
    ghost: "hover:bg-muted",
    danger: "bg-critical text-white hover:opacity-90",
  }[variant];
  const s = size === "sm" ? "h-8 px-2.5 text-[13px]" : "h-9 px-3 text-sm";
  return (
    <button type={type} title={title} disabled={disabled} onClick={onClick}
      className={cn("inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50", v, s, className)}>
      {children}
    </button>
  );
}

/** 탭형 선택 (Grafana 시간 범위 버튼, shadcn Tabs 모양) */
export function Segmented<T extends string>({ value, onChange, options, size = "md" }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; size?: "sm" | "md";
}) {
  return (
    <div role="tablist" className="inline-flex rounded-lg bg-muted p-0.5">
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={o.value === value} onClick={() => onChange(o.value)}
          className={cn("rounded-md font-medium transition-colors", size === "sm" ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-[13px]",
            o.value === value ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Select<T extends string>({ value, onChange, options, label, className }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: string; group?: string }[]; label?: string; className?: string;
}) {
  // group 이 있으면 <optgroup> 으로 묶음 (같은 group 끼리 순서 유지)
  const groups: { g?: string; items: typeof options }[] = [];
  for (const o of options) {
    const last = groups[groups.length - 1];
    if (last && last.g === o.group) last.items.push(o); else groups.push({ g: o.group, items: [o] });
  }
  return (
    <label className={cn("inline-flex items-center gap-2 text-[13px]", className)}>
      {label && <span className="text-muted-foreground">{label}</span>}
      <select value={value} onChange={(e) => onChange(e.target.value as T)}
        className="h-9 max-w-64 rounded-lg border bg-card px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-ring">
        {groups.map((g, i) => g.g
          ? <optgroup key={i} label={g.g}>{g.items.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>
          : g.items.map((o) => <option key={o.value} value={o.value}>{o.label}</option>))}
      </select>
    </label>
  );
}

export function DateInput({ value, onChange, max, type = "date" }: { value: string; onChange: (v: string) => void; max?: string; type?: "date" | "month" }) {
  return (
    <input type={type} value={value} max={max} onChange={(e) => e.target.value && onChange(e.target.value)}
      className="h-9 rounded-lg border bg-card px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-ring dark:[color-scheme:dark]" />
  );
}

/** KPI 카드 — 누르면 아래 큰 그래프의 지표가 바뀜 (Plausible "Top stats" 방식) */
export function Kpi({ label, value, unit, sub, delta, active, onClick, icon, tone }: {
  label: string; value: ReactNode; unit?: string; sub?: ReactNode; delta?: { text: string; good?: boolean | null };
  active?: boolean; onClick?: () => void; icon?: ReactNode; tone?: "critical" | "warning";
}) {
  const El = onClick ? "button" : "div";
  return (
    <El onClick={onClick}
      className={cn("relative flex min-w-0 flex-col items-start gap-1 rounded-xl border bg-card px-4 py-3.5 text-left transition-colors",
        onClick && "hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring", active && "ring-2 ring-primary/70 border-transparent")}>
      <span className="flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground">{icon}{label}</span>
      <span className={cn("text-[26px] leading-tight font-semibold tracking-tight tabular-nums", tone === "critical" && "text-text-critical", tone === "warning" && "text-text-warning")}>
        {value}{unit && <span className="ml-1 text-sm font-medium text-muted-foreground">{unit}</span>}
      </span>
      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {delta && <Badge tone={delta.good === null || delta.good === undefined ? "default" : delta.good ? "good" : "critical"}>{delta.text}</Badge>}
        {sub}
      </span>
      {active && <span className="absolute right-3 top-3 h-1.5 w-1.5 rounded-full bg-primary" />}
    </El>
  );
}

/** Tremor Tracker: 칸마다 상태 색 + 툴팁 (15분 구간별 기록 상태) */
export function Tracker({ data, className }: { data: { color: string; tooltip: string }[]; className?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  return (
    <div className={cn("relative", className)}>
      <div className="flex h-6 w-full items-stretch gap-px" onMouseLeave={() => setHover(null)}>
        {data.map((d, i) => (
          <div key={i} onMouseEnter={() => setHover(i)} className="flex-1 first:rounded-l-[3px] last:rounded-r-[3px]" style={{ background: d.color }} aria-label={d.tooltip} />
        ))}
      </div>
      {hover !== null && (
        <div className="pointer-events-none absolute -top-8 z-10 -translate-x-1/2 rounded-md border bg-card px-2 py-1 text-xs whitespace-nowrap shadow-md"
          style={{ left: `${((hover + 0.5) / data.length) * 100}%` }}>{data[hover].tooltip}</div>
      )}
    </div>
  );
}

/** Tremor BarList: 순위 막대 (계량기별 사용량) */
export function BarList({ items, unit, onSelect }: { items: { key: string; name: string; value: number; color: string; sub?: string }[]; unit: string; onSelect?: (k: string) => void }) {
  const max = Math.max(1e-9, ...items.map((i) => i.value));
  return (
    <ul className="space-y-1.5">
      {items.map((it) => (
        <li key={it.key}>
          <button onClick={() => onSelect?.(it.key)} className={cn("group flex w-full items-center gap-3 text-left", !onSelect && "cursor-default")}>
            <div className="relative h-8 flex-1 overflow-hidden rounded-md">
              <div className="absolute inset-y-0 left-0 rounded-md opacity-25 transition-opacity group-hover:opacity-35" style={{ width: `${(it.value / max) * 100}%`, background: it.color }} />
              <div className="absolute inset-y-0 left-0 w-1 rounded-l-md" style={{ background: it.color }} />
              <span className="relative flex h-full items-center gap-2 pl-3 text-sm"><span className="truncate">{it.name}</span>{it.sub && <span className="text-xs text-muted-foreground">{it.sub}</span>}</span>
            </div>
            <span className="w-28 shrink-0 text-right text-sm font-medium tabular-nums">{fmt(it.value, 1)} <span className="text-xs text-muted-foreground">{unit}</span></span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function StatusBadge({ status }: { status: MeterStatus }) {
  if (status === "online") return <Badge tone="good"><CheckCircle2 className="size-3" />정상</Badge>;
  if (status === "delayed") return <Badge tone="warning"><AlertTriangle className="size-3" />지연</Badge>;
  if (status === "offline") return <Badge tone="critical"><WifiOff className="size-3" />끊김</Badge>;
  return <Badge tone="outline">기록 없음</Badge>;
}

export function LevelIcon({ level }: { level: "critical" | "warning" | "info" }) {
  if (level === "critical") return <CircleAlert className="size-4 shrink-0 text-critical" aria-label="심각" />;
  if (level === "warning") return <AlertTriangle className="size-4 shrink-0 text-warning" aria-label="주의" />;
  return <Info className="size-4 shrink-0 text-primary" aria-label="참고" />;
}

export function Spinner({ label }: { label?: string }) {
  return <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{label ?? "불러오는 중…"}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="flex min-h-32 items-center justify-center rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{children}</div>;
}

export function ErrorBox({ error }: { error: unknown }) {
  return <div className="rounded-lg border border-critical/30 bg-critical/8 px-4 py-3 text-sm text-text-critical">{String((error as Error)?.message ?? error)}</div>;
}

/** 숫자 표시: 천 단위 쉼표, 없으면 "–" */
export function fmt(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !isFinite(v)) return "–";
  return v.toLocaleString("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function pct(v: number | null | undefined, digits = 1) {
  return v === null || v === undefined || !isFinite(v) ? "–" : fmt(v, digits) + "%";
}

export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("overflow-x-auto", className)}><table className="w-full border-collapse text-sm [&_td]:px-3 [&_td]:py-2 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:text-xs [&_th]:font-medium [&_th]:text-muted-foreground [&_th]:whitespace-nowrap [&_thead_tr]:border-b [&_tbody_tr]:border-b [&_tbody_tr:last-child]:border-0 [&_tbody_tr:hover]:bg-muted/50">{children}</table></div>;
}

export function Legend({ items }: { items: { name: string; color: string; dashed?: boolean }[] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((i) => (
        <span key={i.name} className="inline-flex items-center gap-1.5">
          {i.dashed ? <span className="inline-block w-4 border-t-2 border-dashed" style={{ borderColor: i.color }} /> : <span className="inline-block size-2.5 rounded-sm" style={{ background: i.color }} />}
          {i.name}
        </span>
      ))}
    </div>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>;
}
