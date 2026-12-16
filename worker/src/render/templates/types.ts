// 其余模板的数据模型（与数据源解耦；默认由 samples.ts 生成示例，后续可接真实数据源）。

export interface CalendarCellVM {
  /** 公历日 1..31 */
  day: number;
  /** 农历日名（如 廿九；初一显示月名） */
  lunar?: string;
  /** 节日 / 节气名（优先于农历显示） */
  festival?: string;
  isToday?: boolean;
  /** 放假（休） */
  isRest?: boolean;
  /** 调休上班（班） */
  isWork?: boolean;
}

export interface CalendarVM {
  year: number;
  month: number; // 1..12
  /** 农历年干支，如 丙午年 */
  lunarYear: string;
  /** 生肖，如 马 */
  zodiac: string;
  /** 农历月日，如 八月廿九 */
  lunarDate: string;
  weekOfYear: number;
  cells: CalendarCellVM[];
}

export interface DashboardNoteVM {
  author: string;
  when: string;
  text: string;
}

export interface DashboardScheduleVM {
  time?: string | null;
  allDay?: boolean;
  title: string;
  location?: string;
}

export interface DashboardTodoVM {
  text: string;
  tag?: string;
  done?: boolean;
}

export interface DashboardVM {
  /** 左列大日号下的农历日期（如 八月廿九），缺省留空 */
  lunarDate?: string;
  note?: DashboardNoteVM | null;
  schedule: DashboardScheduleVM[];
  todos: DashboardTodoVM[];
}

export interface TodoItemVM {
  text: string;
  done?: boolean;
}

export interface TodoGroupVM {
  name: string;
  items: TodoItemVM[];
}

export interface TodoVM {
  groups: TodoGroupVM[];
}

export interface AgendaItemVM {
  time?: string | null;
  allDay?: boolean;
  title: string;
  location?: string;
}

export interface AgendaDayVM {
  date: Date;
  items: AgendaItemVM[];
}

export interface AgendaVM {
  days: AgendaDayVM[];
}

export interface TimetablePeriodVM {
  time: string;
  subjects: (string | null)[];
  /** 与 subjects 对齐；true 时该格显示「休」（红字） */
  rest?: boolean[];
}

export interface TimetableVM {
  days: string[];
  periods: TimetablePeriodVM[];
  /** 今天在 days 中的下标（表头红底高亮） */
  todayIndex: number;
  /** 当前正在上的课（红底白字） */
  highlight?: { day: number; period: number } | null;
}

export interface DateCardVM {
  /** 干支年（不含「年」），如 丙午 */
  lunarYear: string;
  zodiac: string;
  lunarDate: string;
  weekOfYear: number;
  /** 下一个节气名与相距天数 */
  nextTerm: { name: string; days: number };
}

export interface PoetryVM {
  title: string;
  dynasty: string;
  author: string;
  lines: string[];
  /** 印章文字（默认作者名） */
  seal?: string;
}
