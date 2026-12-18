// 其余模板的示例数据 VM（无外部数据源时用于预览 / 测试；纯计算，同构）。
// 与真实数据源解耦：后续接入 D1 / 第三方数据时只需替换 VM 生成。

import { localParts } from './layout.ts';
import {
  daysInMonth,
  festivalOn,
  ganzhiYear,
  holidayOf,
  lunarCellLabel,
  lunarMonthDayLabel,
  nextSolarTerm,
  solarToLunar,
  weekOfYear,
  zodiacOf,
} from './lunar.ts';
import type {
  AgendaVM,
  CalendarCellVM,
  CalendarVM,
  DashboardVM,
  DateCardVM,
  PoetryVM,
  TimetablePeriodVM,
  TimetableVM,
  TodoVM,
} from './types.ts';

const DAY_MS = 86_400_000;

function shiftDate(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export function createSampleCalendar(now: Date = new Date()): CalendarVM {
  const p = localParts(now);
  const todayLunar = solarToLunar(p.year, p.month, p.day);
  const lunarYear = todayLunar?.year ?? p.year;
  const total = daysInMonth(p.year, p.month);
  const cells: CalendarCellVM[] = [];
  for (let d = 1; d <= total; d++) {
    const l = solarToLunar(p.year, p.month, d);
    const festival = festivalOn(p.year, p.month, d, l);
    const holiday = holidayOf(p.year, p.month, d);
    cells.push({
      day: d,
      lunar: l ? lunarCellLabel(l) : undefined,
      festival: festival ?? undefined,
      isToday: d === p.day,
      isRest: holiday === 'rest',
      isWork: holiday === 'work',
    });
  }
  return {
    year: p.year,
    month: p.month,
    lunarYear: ganzhiYear(lunarYear),
    zodiac: zodiacOf(lunarYear),
    lunarDate: todayLunar ? lunarMonthDayLabel(todayLunar) : '',
    weekOfYear: weekOfYear(p.year, p.month, p.day),
    cells,
  };
}

export function createSampleDashboard(now: Date = new Date()): DashboardVM {
  const p = localParts(now);
  const todayLunar = solarToLunar(p.year, p.month, p.day);
  return {
    lunarDate: todayLunar ? lunarMonthDayLabel(todayLunar) : '',
    note: {
      author: '妈妈',
      when: '今天 8:30',
      text: '晚上加班，冰箱里有饺子，热一下再吃。作业写完早点睡！',
    },
    schedule: [
      { allDay: true, title: '牙医复诊', location: '口腔医院' },
      { time: '16:00', title: '家长会', location: '学校' },
    ],
    todos: [
      { tag: '小明', text: '数学练习册 第12-13页' },
      { tag: '小明', text: '英语听写 Unit 3 单词' },
      { tag: '小红', text: '读绘本 20 分钟' },
      { tag: '家务', text: '周六大扫除' },
      { tag: '家务', text: '交物业费' },
    ],
  };
}

export function createSampleTodo(_now: Date = new Date()): TodoVM {
  return {
    groups: [
      {
        name: '小明',
        items: [
          { text: '数学练习册 第12-13页', done: false },
          { text: '英语听写 Unit 3 单词', done: false },
          { text: '背诵《静夜思》', done: true },
        ],
      },
      {
        name: '小红',
        items: [
          { text: '读绘本 20 分钟', done: false },
          { text: '练琴 30 分钟', done: true },
        ],
      },
      {
        name: '家务',
        items: [
          { text: '周六四大扫除', done: false },
          { text: '交物业费', done: false },
        ],
      },
    ],
  };
}

export function createSampleAgenda(now: Date = new Date()): AgendaVM {
  return {
    days: [
      {
        date: now,
        items: [
          { allDay: true, title: '牙医复诊', location: '口腔医院' },
          { time: '16:00', title: '家长会', location: '学校' },
        ],
      },
      {
        date: shiftDate(now, 1),
        items: [{ time: '9:00', title: '爬山', location: '香山' }],
      },
      {
        date: shiftDate(now, 3),
        items: [
          { time: '7:50', title: '升旗仪式' },
          { time: '19:30', title: '钢琴课' },
        ],
      },
    ],
  };
}

export function createSampleTimetable(now: Date = new Date()): TimetableVM {
  const p = localParts(now);
  const todayIndex = p.weekday >= 1 && p.weekday <= 5 ? p.weekday - 1 : -1;
  const restRow = (): boolean[] => [true, true, true, false, false];
  const subjects = (thu: string, fri: string): (string | null)[] => [null, null, null, thu, fri];

  const periods: TimetablePeriodVM[] = [
    { time: '08:00', subjects: subjects('数学', '英语') },
    { time: '08:50', subjects: subjects('语文', '语文') },
    { time: '10:00', subjects: subjects('体育', '数学') },
    { time: '10:50', subjects: subjects('英语', '科学'), rest: restRow() },
    { time: '14:00', subjects: subjects('美术', '体育') },
    { time: '14:50', subjects: subjects('道法', '音乐') },
    { time: '15:40', subjects: subjects('信息', '社团') },
  ];
  return {
    days: ['周一', '周二', '周三', '周四', '周五'],
    periods,
    todayIndex,
    highlight: { day: todayIndex, period: 2 },
  };
}

export function createSampleDateCard(now: Date = new Date()): DateCardVM {
  const p = localParts(now);
  const l = solarToLunar(p.year, p.month, p.day);
  const lunarYear = l?.year ?? p.year;
  const term = nextSolarTerm(p.year, p.month, p.day);
  return {
    lunarYear: ganzhiYear(lunarYear),
    zodiac: zodiacOf(lunarYear),
    lunarDate: l ? lunarMonthDayLabel(l) : '',
    weekOfYear: weekOfYear(p.year, p.month, p.day),
    nextTerm: term ?? { name: '', days: 0 },
  };
}

export function createSamplePoetry(_now: Date = new Date()): PoetryVM {
  return {
    title: '回乡偶书',
    dynasty: '唐',
    author: '贺知章',
    lines: [
      '少小离家老大回',
      '乡音无改鬓毛衰',
      '儿童相见不相识',
      '笑问客从何处来',
    ],
    seal: '贺知章',
  };
}
