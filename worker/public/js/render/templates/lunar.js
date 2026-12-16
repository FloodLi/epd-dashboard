// 农历 / 干支 / 生肖 / 二十四节气 / 周数（同构纯计算，不依赖任何运行时 API）。
// 算法与数据表参考 EPD-nRF5-selfuse/GUI/Lunar.c（2000~2050；超出范围时安全降级）。

                            
               
                         
                       
                  
 

export const LUNAR_YEAR_MIN = 1998;
export const LUNAR_YEAR_MAX = 2051;

// Index 0 = 1997 表头；其后为 1998..2051 的年度农历月大小/闰月编码。
const LUNAR_MONTH_DAYS                    = [
  0x000007cd, 0x0000b26d, 0x0000125c, 0x0000192c, 0x00009a95, 0x00001a94, 0x00001b4a, 0x00004b55,
  0x00000ad4, 0x0000f55b, 0x000004ba, 0x0000125a, 0x0000b92b, 0x0000152a, 0x00001694, 0x000096aa,
  0x000015aa, 0x00012ab5, 0x00000974, 0x000014b6, 0x0000ca57, 0x00000a56, 0x00001526, 0x00008e95,
  0x00000d54, 0x000015aa, 0x000049b5, 0x0000096c, 0x0000d4ae, 0x0000149c, 0x00001a4c, 0x0000bd26,
  0x00001aa6, 0x00000b54, 0x00006d6a, 0x000012da, 0x0001695d, 0x0000095a, 0x0000149a, 0x0000da4b,
  0x00001a4a, 0x00001aa4, 0x0000bb54, 0x000016b4, 0x00000ada, 0x0000495b, 0x00000936, 0x0000f497,
  0x00001496, 0x0000154a, 0x0000b6a5, 0x00000da4, 0x000015b4, 0x00006ab6, 0x0000126e,
];

// Index 0 = 1997 表头；其后为 1998..2051 每年正月初一对应的公历日期编码。
const SOLAR_1_1                    = [
  0x000007cd, 0x000f9c3c, 0x000f9e50, 0x000fa045, 0x000fa238, 0x000fa44c, 0x000fa641, 0x000fa836,
  0x000faa49, 0x000fac3d, 0x000fae52, 0x000fb047, 0x000fb23a, 0x000fb44e, 0x000fb643, 0x000fb837,
  0x000fba4a, 0x000fbc3f, 0x000fbe53, 0x000fc048, 0x000fc23c, 0x000fc450, 0x000fc645, 0x000fc839,
  0x000fca4c, 0x000fcc41, 0x000fce36, 0x000fd04a, 0x000fd23d, 0x000fd451, 0x000fd646, 0x000fd83a,
  0x000fda4d, 0x000fdc43, 0x000fde37, 0x000fe04b, 0x000fe23f, 0x000fe453, 0x000fe648, 0x000fe83c,
  0x000fea4f, 0x000fec44, 0x000fee38, 0x000ff04c, 0x000ff241, 0x000ff436, 0x000ff64a, 0x000ff83e,
  0x000ffa51, 0x000ffc46, 0x000ffe3a, 0x0010004e, 0x00100242, 0x00100437, 0x0010064b,
];

const LUNAR_MONTH_NAMES = [
  '----', '正月', '二月', '三月', '四月', '五月', '六月',
  '七月', '八月', '九月', '十月', '冬月', '腊月',
]         ;

const LUNAR_DAY_NAMES = [
  '----', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
]         ;

const ZODIAC = ['猴', '鸡', '狗', '猪', '鼠', '牛', '虎', '兔', '龙', '蛇', '马', '羊']         ;
const STEMS = ['庚', '辛', '壬', '癸', '甲', '乙', '丙', '丁', '戊', '己']         ;
const BRANCHES = ['申', '酉', '戌', '亥', '子', '丑', '寅', '卯', '辰', '巳', '午', '未']         ;

// 2000..2050 每年 24 节气（按半月）相对日期校正位图
const YEAR_MONTH_BIT                    = [
  0x4e, 0xa6, 0x99, 0x9c, 0xa2, 0x98, 0x80, 0x00, 0x18, 0x00, 0x10, 0x24, 0x4e, 0xa6, 0x99, 0x9c,
  0xa2, 0x98, 0x80, 0x82, 0x18, 0x00, 0x10, 0x24, 0x4e, 0xa6, 0xd9, 0x9e, 0xa2, 0x98, 0x80, 0x82,
  0x18, 0x00, 0x10, 0x04, 0x4e, 0xe6, 0xd9, 0x9e, 0xa6, 0xa8, 0x80, 0x82, 0x18, 0x00, 0x10, 0x00,
  0x0f, 0xe6, 0xd9, 0xbe, 0xa6, 0x98, 0x88, 0x82, 0x18, 0x80, 0x00, 0x00, 0x0f, 0xef, 0xd9, 0xbe,
  0xa6, 0x99, 0x8c, 0x82, 0x98, 0x80, 0x00, 0x00, 0x0f, 0xef, 0xdb, 0xbe, 0xa6, 0x99, 0x9c, 0xa2,
  0x98, 0x80, 0x00, 0x18, 0x0f, 0xef, 0xdb, 0xbe, 0xa6, 0x99, 0x9c, 0xa2, 0x98, 0x80, 0x00, 0x18,
  0x0f, 0xef, 0xdb, 0xbe, 0xa2, 0x99, 0x8c, 0xa0, 0x98, 0x80, 0x82, 0x18, 0x0b, 0xef, 0xdb, 0xbe,
  0xa6, 0x99, 0x8c, 0xa2, 0x98, 0x80, 0x82, 0x18, 0x0f, 0xef, 0xdb, 0xbe, 0xe6, 0xd9, 0x9e, 0xa2,
  0x98, 0x80, 0x82, 0x18, 0x0f, 0xef, 0xfb, 0xbf, 0xe6, 0xd9, 0x9e, 0xa6, 0x98, 0x80, 0x82, 0x18,
  0x0f, 0xff, 0xff, 0xfc, 0xef, 0xd9, 0xbe, 0xa6, 0x18,
];

const JIEQI_BASE_DAYS                    = [
  6, 20, 4, 19, 6, 21,
  5, 20, 6, 21, 6, 21,
  7, 23, 8, 23, 8, 23,
  8, 24, 8, 22, 7, 22,
];

export const SOLAR_TERMS = [
  '小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至',
  '小暑', '大暑', '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至',
]         ;

const SOLAR_FESTIVALS                         = {
  '1-1': '元旦节',
  '2-14': '情人节',
  '3-8': '妇女节',
  '3-12': '植树节',
  '4-1': '愚人节',
  '5-1': '劳动节',
  '5-4': '青年节',
  '6-1': '儿童节',
  '7-1': '建党节',
  '8-1': '建军节',
  '9-10': '教师节',
  '10-1': '国庆节',
  '11-1': '万圣节',
  '12-24': '平安夜',
  '12-25': '圣诞节',
};

const LUNAR_FESTIVALS                         = {
  '1-1': '春节',
  '1-15': '元宵节',
  '2-2': '龙抬头',
  '5-5': '端午节',
  '7-7': '七夕节',
  '7-15': '中元节',
  '8-15': '中秋节',
  '9-9': '重阳节',
  '10-1': '寒衣节',
  '12-8': '腊八节',
  '12-30': '除夕',
};

// 2026 年放假/调休（与固件 GUI.c holidays[] 同步；其他年份返回 null，可由 VM 覆盖）
const HOLIDAY_BITS_2026                    = [
  0x0101, 0x0102, 0x0103, 0x1104, 0x120e, 0x020f, 0x0210, 0x0211, 0x0212, 0x0213, 0x0214, 0x0215,
  0x0216, 0x0217, 0x121c, 0x0404, 0x0405, 0x0406, 0x0501, 0x0502, 0x0503, 0x0504, 0x0505, 0x1509,
  0x0613, 0x0614, 0x0615, 0x0919, 0x091a, 0x091b, 0x1914, 0x0a01, 0x0a02, 0x0a03, 0x0a04, 0x0a05,
  0x0a06, 0x0a07, 0x1a0a,
];

function getBits(data        , length        , shift        )         {
  return (data & (((1 << length) - 1) << shift)) >> shift;
}

function solarToDayNumber(year        , month        , day        )         {
  const m = (month + 9) % 12;
  const y = year - Math.floor(m / 10);
  return (
    365 * y +
    Math.floor(y / 4) -
    Math.floor(y / 100) +
    Math.floor(y / 400) +
    Math.floor((m * 306 + 5) / 10) +
    (day - 1)
  );
}

export function solarToLunar(year        , month        , day        )                   {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const baseYear = SOLAR_1_1[0] ;
  let yearIndex = year - baseYear;
  if (yearIndex < 1 || yearIndex >= SOLAR_1_1.length || yearIndex >= LUNAR_MONTH_DAYS.length) {
    return null;
  }
  const solarData = (year << 9) | (month << 5) | day;
  if (SOLAR_1_1[yearIndex]  > solarData) yearIndex -= 1;
  if (yearIndex < 1) return null;

  const solar11 = SOLAR_1_1[yearIndex] ;
  const lunarYear = getBits(solar11, 12, 9);
  const lunarMonth = getBits(solar11, 4, 5);
  const lunarDay = getBits(solar11, 5, 0);
  let offset = solarToDayNumber(year, month, day) - solarToDayNumber(lunarYear, lunarMonth, lunarDay);
  if (offset < 0) return null;

  const days = LUNAR_MONTH_DAYS[yearIndex] ;
  const leap = getBits(days, 4, 13);
  const resultYear = yearIndex + baseYear;
  let lunarM = 1;
  offset += 1;

  for (let i = 0; i < 13; i++) {
    const dm = getBits(days, 1, 12 - i) === 1 ? 30 : 29;
    if (offset > dm) {
      lunarM += 1;
      offset -= dm;
    } else {
      break;
    }
  }
  let isLeap = false;
  if (leap !== 0 && lunarM > leap) {
    if (lunarM === leap + 1) isLeap = true;
    lunarM -= 1;
  }
  if (lunarM < 1 || lunarM > 12 || offset < 1 || offset > 30) return null;
  return { year: resultYear, month: lunarM, day: offset, isLeap };
}

export function ganzhiYear(lunarYear        )         {
  const stem = STEMS[((lunarYear % 10) + 10) % 10] ;
  const branch = BRANCHES[((lunarYear % 12) + 12) % 12] ;
  return `${stem}${branch}`;
}

export function zodiacOf(lunarYear        )         {
  return ZODIAC[((lunarYear % 12) + 12) % 12] ;
}

export function lunarMonthName(month        , isLeap          = false)         {
  const name = LUNAR_MONTH_NAMES[month] ?? '----';
  return `${isLeap ? '闰' : ''}${name}`;
}

export function lunarDayName(day        )         {
  return LUNAR_DAY_NAMES[day] ?? '----';
}

/** 单元格用：初一显示月名，其余显示日名。 */
export function lunarCellLabel(l           )         {
  return l.day === 1 ? lunarMonthName(l.month, l.isLeap) : lunarDayName(l.day);
}

/** 顶栏用：完整月日（如 八月廿九 / 闰六月初一）。 */
export function lunarMonthDayLabel(l           )         {
  return `${lunarMonthName(l.month, l.isLeap)}${lunarDayName(l.day)}`;
}

function jieQiDay(year        , month        , termIndex        )                {
  if (year < 2000 || year > 2050 || month < 1 || month > 12) return null;
  const jq = (month - 1) * 2 + (termIndex % 2);
  const byteIndex = (year - 2000) * 3 + Math.floor(jq / 8);
  const value = YEAR_MONTH_BIT[byteIndex];
  if (value === undefined) return null;
  const bit = ((value << (jq % 8)) & 0x80) !== 0;
  let date = JIEQI_BASE_DAYS[jq] ?? 0;
  if (bit) {
    if ((jq === 1 || jq === 11 || jq === 18 || jq === 21) && year < 2044) date += 1;
    else date -= 1;
  }
  return date;
}

/** 当天是否为节气日；是则返回节气名（如 霜降）。 */
export function solarTermOn(year        , month        , day        )                {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (day < 1 || day > 31) return null;
  const termIndex = (month - 1) * 2 + (day >= 15 ? 1 : 0);
  if (termIndex < 0 || termIndex >= SOLAR_TERMS.length) return null;
  const date = jieQiDay(year, month, termIndex);
  return date === day ? SOLAR_TERMS[termIndex]  : null;
}

/** 下一个节气（严格晚于当天）及相距天数。 */
export function nextSolarTerm(
  year        ,
  month        ,
  day        ,
)                                        {
  if (year < 2000 || year > 2050 || month < 1 || month > 12) return null;
  const now = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(now)) return null;
  let best                                                    = null;
  for (let offsetMonth = -1; offsetMonth <= 2; offsetMonth++) {
    const mIndex = month - 1 + offsetMonth;
    const targetYear = year + Math.floor(mIndex / 12);
    const targetMonth = ((mIndex % 12) + 12) % 12 + 1;
    for (let half = 0; half < 2; half++) {
      const termIndex = (targetMonth - 1) * 2 + half;
      const date = jieQiDay(targetYear, targetMonth, termIndex);
      if (date === null) continue;
      const at = Date.UTC(targetYear, targetMonth - 1, date);
      if (at <= now) continue;
      const days = Math.round((at - now) / 86_400_000);
      if (days > 0 && (!best || at < best.at)) {
        best = { name: SOLAR_TERMS[termIndex] , days, at };
      }
    }
  }
  return best ? { name: best.name, days: best.days } : null;
}

/** 节日：农历节日 → 除夕 → 母亲/父亲/感恩节 → 公历节日 → 节气（清明 → 清明节）。 */
export function festivalOn(year        , month        , day        , lunar                   )                {
  const l = lunar ?? solarToLunar(year, month, day);
  if (l) {
    const lunarKey = `${l.month}-${l.day}`;
    if (LUNAR_FESTIVALS[lunarKey]) return LUNAR_FESTIVALS[lunarKey] ;
    // 除夕：腊月廿九且次日为正月初一
    if (l.month === 12 && l.day === 29) {
      const next = solarToLunarNextDay(year, month, day);
      if (next && next.month === 1 && next.day === 1) return '除夕';
    }
  }
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (month === 5 && weekday === 0 && day >= 8 && day <= 14) return '母亲节';
  if (month === 6 && weekday === 0 && day >= 15 && day <= 21) return '父亲节';
  if (month === 11 && weekday === 4 && day >= 22 && day <= 28) return '感恩节';

  const solarKey = `${month}-${day}`;
  if (SOLAR_FESTIVALS[solarKey]) return SOLAR_FESTIVALS[solarKey] ;
  const term = solarTermOn(year, month, day);
  if (term) return term === '清明' ? '清明节' : term;
  return null;
}

function solarToLunarNextDay(year        , month        , day        )                   {
  const base = new Date(Date.UTC(year, month - 1, day));
  base.setUTCDate(base.getUTCDate() + 1);
  return solarToLunar(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate());
}

/** 2026 年放假/调休（与固件同步）；返回 'rest'（休）、'work'（班）或 null。 */
export function holidayOf(year        , month        , day        )                         {
  if (year !== 2026) return null;
  for (const bits of HOLIDAY_BITS_2026) {
    const m = (bits >> 8) & 0xf;
    const d = bits & 0xff;
    if (m === month && d === day) return (bits >> 12) > 0 ? 'work' : 'rest';
  }
  return null;
}

/** ISO 8601 周数（与固件 strftime("%V") 对齐）。 */
export function weekOfYear(year        , month        , day        )         {
  const date = new Date(Date.UTC(year, month - 1, day));
  const dayNumber = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNumber);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}

export function daysInMonth(year        , month        )         {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
