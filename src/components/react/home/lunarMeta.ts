import { Solar } from "lunar-javascript";
import { getChinaHoliday, getImportantEvent } from "../../../data/holidays";
import {
  formatJieQiName,
  IMPORTANT_FESTIVALS,
  SOLAR_FESTIVALS,
  type CalendarMeta,
} from "./calendarShared";

export function getCalendarMetaFromYmd(year: number, month: number, day: number): CalendarMeta {
  const date = new Date(year, month - 1, day);
  const solar = Solar.fromYmd(year, month, day);
  const lunar = solar.getLunar();
  const currentJieQi = lunar.getCurrentJieQi();
  const nextJieQi = lunar.getNextJieQi();
  const festivals = [...solar.getFestivals(), ...solar.getOtherFestivals(), ...lunar.getFestivals(), ...lunar.getOtherFestivals()].filter((name) => IMPORTANT_FESTIVALS.has(name));
  const solarFestival = SOLAR_FESTIVALS[`${month}-${day}`];
  if (solarFestival && !festivals.includes(solarFestival)) festivals.push(solarFestival);
  const ymdPrefix = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const jieQiOnDate = Object.entries(lunar.getJieQiTable()).find(([, item]) => item.toYmdHms().startsWith(ymdPrefix));
  return {
    lunarLabel: `${lunar.getMonthInChinese()}${lunar.getDayInChinese()}`,
    lunarYear: `${lunar.getYearInChinese()} · ${lunar.getYearShengXiao()}年`,
    ganzhi: `${lunar.getYearInGanZhi()}年`,
    festival: festivals[0] ?? null,
    importantEvent: getImportantEvent(date),
    jieQiOnDate: formatJieQiName(jieQiOnDate?.[0]),
    holiday: getChinaHoliday(date),
    currentJieQi: formatJieQiName(currentJieQi?.getName() ?? lunar.getPrevJieQi()?.getName()),
    nextJieQi: formatJieQiName(nextJieQi?.getName()),
    nextJieQiAt: nextJieQi?.getSolar().toYmdHms() ?? null,
  };
}

export function getCalendarMeta(date: Date): CalendarMeta {
  return getCalendarMetaFromYmd(date.getFullYear(), date.getMonth() + 1, date.getDate());
}
