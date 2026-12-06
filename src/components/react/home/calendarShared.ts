import type { ChinaHolidayMark, ImportantEventMark } from "../../../data/holidays";

export type TimeWidgetCalendarMeta = {
  lunarLabel: string;
  currentJieQi: string | null;
  nextJieQi: string | null;
  nextJieQiAt: string | null;
};

export type CalendarMeta = TimeWidgetCalendarMeta & {
  lunarYear: string;
  ganzhi: string;
  festival: string | null;
  importantEvent: ImportantEventMark | null;
  jieQiOnDate: string | null;
  holiday: ChinaHolidayMark | null;
};

export type ZonedDateParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

const CHONGQING = { latitude: 29.563, longitude: 106.551 };

export const SOLAR_FESTIVALS: Record<string, string> = {
  "1-1": "元旦",
  "5-1": "劳动节",
  "10-1": "国庆节",
};

export const IMPORTANT_FESTIVALS = new Set([
  "除夕", "春节", "元宵节", "清明节", "端午节", "七夕", "中元节", "中秋节", "重阳节", "冬至", "腊八节",
  "元旦", "劳动节", "国庆节",
]);

export const JIEQI_NAMES: Record<string, string> = {
  LI_CHUN: "立春", YU_SHUI: "雨水", JING_ZHE: "惊蛰", CHUN_FEN: "春分", QING_MING: "清明", GU_YU: "谷雨",
  LI_XIA: "立夏", XIAO_MAN: "小满", MANG_ZHONG: "芒种", XIA_ZHI: "夏至", XIAO_SHU: "小暑", DA_SHU: "大暑",
  LI_QIU: "立秋", CHU_SHU: "处暑", BAI_LU: "白露", QIU_FEN: "秋分", HAN_LU: "寒露", SHUANG_JIANG: "霜降",
  LI_DONG: "立冬", XIAO_XUE: "小雪", DA_XUE: "大雪", DONG_ZHI: "冬至", XIAO_HAN: "小寒", DA_HAN: "大寒",
};

export function formatJieQiName(name: string | null | undefined) {
  return name ? JIEQI_NAMES[name] ?? name : null;
}

export function dateKey(date: Date) {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export function dateKeyFromParts(parts: Pick<ZonedDateParts, "year" | "month" | "day">) {
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function getZonedDateParts(timestamp: number, timeZone = "Asia/Shanghai"): ZonedDateParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp));

  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value ?? 0);

  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour") % 24,
    minute: read("minute"),
    second: read("second"),
  };
}

export function getSunTimeFromYmd(year: number, month: number, day: number, isSunrise: boolean) {
  const dayOfYear = Math.floor((Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 0)) / 86400000);
  const longitudeHour = CHONGQING.longitude / 15;
  const approximate = dayOfYear + ((isSunrise ? 6 : 18) - longitudeHour) / 24;
  const meanAnomaly = 0.9856 * approximate - 3.289;
  const trueLongitude = (meanAnomaly + 1.916 * Math.sin(meanAnomaly * Math.PI / 180) + 0.020 * Math.sin(2 * meanAnomaly * Math.PI / 180) + 282.634 + 360) % 360;
  const rawRightAscension = Math.atan(0.91764 * Math.tan(trueLongitude * Math.PI / 180)) * 180 / Math.PI;
  let rightAscension = (rawRightAscension + 360) % 360;
  rightAscension += Math.floor(trueLongitude / 90) * 90 - Math.floor(rightAscension / 90) * 90;
  const rightAscensionHours = rightAscension / 15;
  const sinDeclination = 0.39782 * Math.sin(trueLongitude * Math.PI / 180);
  const cosDeclination = Math.cos(Math.asin(sinDeclination));
  const cosHourAngle = (Math.cos(90.833 * Math.PI / 180) - sinDeclination * Math.sin(CHONGQING.latitude * Math.PI / 180)) / (cosDeclination * Math.cos(CHONGQING.latitude * Math.PI / 180));
  if (cosHourAngle > 1 || cosHourAngle < -1) return "—";
  const hourAngle = (isSunrise ? 360 - Math.acos(cosHourAngle) * 180 / Math.PI : Math.acos(cosHourAngle) * 180 / Math.PI) / 15;
  const localMeanTime = hourAngle + rightAscensionHours - 0.06571 * approximate - 6.622;
  const utcHours = (localMeanTime - longitudeHour + 24) % 24;
  const localMinutes = Math.round((utcHours + 8) * 60) % 1440;
  return `${String(Math.floor(localMinutes / 60)).padStart(2, "0")}:${String(localMinutes % 60).padStart(2, "0")}`;
}

export function getSunTime(date: Date, isSunrise: boolean) {
  return getSunTimeFromYmd(date.getFullYear(), date.getMonth() + 1, date.getDate(), isSunrise);
}
