export type ChinaHolidayMark = {
  name: string;
  status: "holiday" | "makeup";
};

export type ImportantEventMark = {
  name: string;
};

// 重要历史纪念日：仅用于日历标注，不计入法定节假日或假期倒计时。
const importantEvents: Record<string, string> = {
  "7-1": "建党节",
  "7-7": "七七抗战纪念日",
  "8-1": "建军节",
  "8-15": "日本宣布投降纪念日",
  "9-3": "抗战胜利纪念日",
  "9-9": "毛泽东逝世纪念日",
  "9-18": "九一八事变纪念日",
  "9-30": "烈士纪念日",
  "12-13": "南京大屠杀死难者国家公祭日",
  "12-26": "毛泽东诞辰纪念日",
};

// 国务院办公厅公布的 2026 年部分节假日安排；每年更新此文件即可。
const schedules: Array<{ name: string; holiday: string[]; makeup?: string[] }> = [
  { name: "元旦", holiday: ["2026-01-01", "2026-01-02", "2026-01-03"], makeup: ["2026-01-04"] },
  { name: "春节", holiday: ["2026-02-15", "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-21", "2026-02-22", "2026-02-23"], makeup: ["2026-02-14", "2026-02-28"] },
  { name: "清明节", holiday: ["2026-04-04", "2026-04-05", "2026-04-06"] },
  { name: "劳动节", holiday: ["2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04", "2026-05-05"], makeup: ["2026-05-09"] },
  { name: "端午节", holiday: ["2026-06-19", "2026-06-20", "2026-06-21"] },
  { name: "中秋节", holiday: ["2026-09-25", "2026-09-26", "2026-09-27"] },
  { name: "国庆节", holiday: ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06", "2026-10-07"], makeup: ["2026-09-20", "2026-10-10"] },
];

export const chinaHolidayCalendar: Record<string, ChinaHolidayMark> = Object.fromEntries(
  schedules.flatMap(({ name, holiday, makeup = [] }) => [
    ...holiday.map((date) => [date, { name, status: "holiday" as const }]),
    ...makeup.map((date) => [date, { name, status: "makeup" as const }]),
  ]),
);

export function getChinaHoliday(date: Date): ChinaHolidayMark | null {
  const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return chinaHolidayCalendar[key] ?? null;
}

export function getImportantEvent(date: Date): ImportantEventMark | null {
  const key = `${date.getMonth() + 1}-${date.getDate()}`;
  const name = importantEvents[key];
  return name ? { name } : null;
}

export function getNextChinaHoliday(date: Date) {
  for (let offset = 0; offset <= 370; offset += 1) {
    const candidate = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
    const mark = getChinaHoliday(candidate);
    if (mark?.status === "holiday") return { ...mark, days: offset };
  }
  return null;
}
