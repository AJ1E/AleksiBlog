declare module "lunar-javascript" {
  type SolarDate = {
    getLunar(): LunarDate;
    getFestivals(): string[];
    getOtherFestivals(): string[];
    toYmdHms(): string;
  };

  type JieQi = {
    getName(): string;
    getSolar(): { toYmdHms(): string };
  };

  type LunarDate = {
    getMonthInChinese(): string;
    getDayInChinese(): string;
    getYearInChinese(): string;
    getYearInGanZhi(): string;
    getYearShengXiao(): string;
    getNextJieQi(): JieQi;
    getPrevJieQi(): JieQi;
    getJieQiTable(): Record<string, SolarDate>;
    getCurrentJieQi(): JieQi | null;
    getFestivals(): string[];
    getOtherFestivals(): string[];
  };

  export const Solar: {
    fromYmd(year: number, month: number, day: number): SolarDate;
  };
}
