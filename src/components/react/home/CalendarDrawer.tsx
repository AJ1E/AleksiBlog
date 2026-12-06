import { useState } from "react";
import { Drawer } from "./HomeDrawer";
import { getSunTime } from "./calendarShared";
import { getCalendarMeta } from "./lunarMeta";

const calendarButtonStyle = {
  width: 32,
  height: 32,
  borderRadius: 8,
  border: "1px solid var(--border-light)",
  background: "var(--bg-2)",
  color: "var(--text-muted)",
  cursor: "pointer",
  fontSize: 20,
  lineHeight: 1,
} as const;

export default function CalendarDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [month, setMonth] = useState(() => {
    const today = new Date();
    return new Date(today.getFullYear(), today.getMonth(), 1);
  });
  const [selectedDate, setSelectedDate] = useState(() => new Date());
  const today = new Date();
  const firstDay = (month.getDay() + 6) % 7;
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((firstDay + daysInMonth) / 7) * 7 }, (_, index) => {
    const day = index - firstDay + 1;
    return day > 0 && day <= daysInMonth ? day : null;
  });
  const monthLabel = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long" }).format(month);
  const todayLabel = new Intl.DateTimeFormat("zh-CN", { dateStyle: "full" }).format(today);
  const selectedMeta = getCalendarMeta(selectedDate);

  return (
    <Drawer open={open} onClose={onClose} title="时间与日历" subtitle={todayLabel} icon="◷" iconColor="var(--accent)" width={520}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18 }}>
        <button type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="上个月" style={calendarButtonStyle}>‹</button>
        <div style={{ fontFamily: "DM Serif Display", fontSize: 20 }}>{monthLabel}</div>
        <button type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="下个月" style={calendarButtonStyle}>›</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gridAutoRows: 58, gap: 5, textAlign: "center" }}>
        {["一", "二", "三", "四", "五", "六", "日"].map((label) => <div key={label} style={{ fontSize: 10, color: "var(--text-faint)", paddingBottom: 5 }}>{label}</div>)}
        {cells.map((day, index) => {
          const isToday = day === today.getDate() && month.getFullYear() === today.getFullYear() && month.getMonth() === today.getMonth();
          const cellDate = day ? new Date(month.getFullYear(), month.getMonth(), day) : null;
          const cellMeta = cellDate ? getCalendarMeta(cellDate) : null;
          const isSelected = cellDate?.toDateString() === selectedDate.toDateString();
          const specialLabel = cellMeta?.holiday ? `${cellMeta.holiday.status === "holiday" ? "休" : "班"} · ${cellMeta.holiday.name}` : cellMeta?.importantEvent?.name ?? cellMeta?.festival ?? cellMeta?.jieQiOnDate;
          return <button type="button" key={index} disabled={!day} onClick={() => cellDate && setSelectedDate(cellDate)} style={{ width: "100%", minWidth: 0, minHeight: 0, padding: "5px 3px", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 3, borderRadius: 9, fontSize: 13, fontFamily: "JetBrains Mono", color: day ? "var(--text)" : "transparent", background: isToday ? "var(--accent)" : isSelected ? "var(--accent-light)" : "var(--bg-2)", border: isSelected && !isToday ? "1px solid var(--accent)" : "1px solid transparent", cursor: day ? "pointer" : "default", overflow: "hidden", ...(isToday ? { color: "white", fontWeight: 700 } : {}) }}>
            <span>{day ?? "·"}</span>
            {cellMeta && <><span style={{ fontSize: 9, fontFamily: "DM Sans", lineHeight: 1.15, color: isToday ? "rgba(255,255,255,.82)" : "var(--text-faint)", whiteSpace: "nowrap" }}>{cellMeta.lunarLabel}</span>{specialLabel && <span style={{ fontSize: 9, fontFamily: "DM Sans", lineHeight: 1.15, color: isToday ? "rgba(255,255,255,.82)" : cellMeta.holiday ? cellMeta.holiday.status === "holiday" ? "var(--accent)" : "var(--text-muted)" : "var(--accent)", whiteSpace: "normal", overflow: "hidden", maxWidth: "100%", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>{specialLabel}</span>}</>}
          </button>;
        })}
      </div>
      <div style={{ marginTop: 22, padding: "14px 16px", borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--border-light)", fontSize: 12, color: "var(--text-muted)", lineHeight: 1.7 }}>
        <strong style={{ color: "var(--text)" }}>{selectedDate.toDateString() === today.toDateString() ? "今天" : new Intl.DateTimeFormat("zh-CN", { dateStyle: "full" }).format(selectedDate)}</strong><br />{new Intl.DateTimeFormat("zh-CN", { dateStyle: "full" }).format(selectedDate)}<br />{selectedMeta.lunarYear} · {selectedMeta.ganzhi}{selectedMeta.festival ? ` · ${selectedMeta.festival}` : ""}{selectedMeta.importantEvent ? ` · ${selectedMeta.importantEvent.name}` : ""}{selectedMeta.holiday ? ` · ${selectedMeta.holiday.status === "holiday" ? "休息" : "调休上班"}（${selectedMeta.holiday.name}）` : ""}<br />日出 {getSunTime(selectedDate, true)} · 日落 {getSunTime(selectedDate, false)}
      </div>
    </Drawer>
  );
}
