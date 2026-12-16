// 模板注册表（weather / calendar / dashboard / todo / agenda / timetable / datecard / poetry）。

import type { Bitmap } from '../canvas.ts';
import type { WeatherVM } from '../../weather/types.ts';
import { renderWeather, WEATHER_HEIGHT, WEATHER_WIDTH } from './weather.ts';
import { CALENDAR_HEIGHT, CALENDAR_WIDTH, renderCalendar } from './calendar.ts';
import { DASHBOARD_HEIGHT, DASHBOARD_WIDTH, renderDashboard } from './dashboard.ts';
import { TODO_HEIGHT, TODO_WIDTH, renderTodo } from './todo.ts';
import { AGENDA_HEIGHT, AGENDA_WIDTH, renderAgenda } from './agenda.ts';
import { TIMETABLE_HEIGHT, TIMETABLE_WIDTH, renderTimetable } from './timetable.ts';
import { DATECARD_HEIGHT, DATECARD_WIDTH, renderDateCard } from './datecard.ts';
import { POETRY_HEIGHT, POETRY_WIDTH, renderPoetry } from './poetry.ts';
import {
  createSampleAgenda,
  createSampleCalendar,
  createSampleDashboard,
  createSampleDateCard,
  createSamplePoetry,
  createSampleTimetable,
  createSampleTodo,
} from './samples.ts';
import type {
  AgendaVM,
  CalendarVM,
  DashboardVM,
  DateCardVM,
  PoetryVM,
  TimetableVM,
  TodoVM,
} from './types.ts';

export {
  renderWeather,
  WEATHER_HEIGHT,
  WEATHER_WIDTH,
  renderCalendar,
  CALENDAR_HEIGHT,
  CALENDAR_WIDTH,
  renderDashboard,
  DASHBOARD_HEIGHT,
  DASHBOARD_WIDTH,
  renderTodo,
  TODO_HEIGHT,
  TODO_WIDTH,
  renderAgenda,
  AGENDA_HEIGHT,
  AGENDA_WIDTH,
  renderTimetable,
  TIMETABLE_HEIGHT,
  TIMETABLE_WIDTH,
  renderDateCard,
  DATECARD_HEIGHT,
  DATECARD_WIDTH,
  renderPoetry,
  POETRY_HEIGHT,
  POETRY_WIDTH,
};

export const TEMPLATE_NAMES = [
  'weather',
  'calendar',
  'dashboard',
  'todo',
  'agenda',
  'timetable',
  'datecard',
  'poetry',
] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];

export type TemplateData =
  | CalendarVM
  | DashboardVM
  | TodoVM
  | AgendaVM
  | TimetableVM
  | DateCardVM
  | PoetryVM
  | null;

export interface RenderTemplateInput {
  template: TemplateName;
  weather: WeatherVM;
  now?: Date;
  /** 模板专属 VM；省略时使用 samples.ts 的示例数据（按 now 计算） */
  data?: TemplateData;
}

export function renderTemplate(input: RenderTemplateInput): Bitmap {
  const now = input.now ?? input.weather?.updatedAt ?? new Date();
  const weather = input.weather ?? null;
  switch (input.template) {
    case 'weather':
      return renderWeather(input.weather, { now: input.now });
    case 'calendar':
      return renderCalendar((input.data as CalendarVM | null) ?? createSampleCalendar(now), { now });
    case 'dashboard':
      return renderDashboard(
        (input.data as DashboardVM | null) ?? createSampleDashboard(now),
        weather,
        { now },
      );
    case 'todo':
      return renderTodo((input.data as TodoVM | null) ?? createSampleTodo(now), { now });
    case 'agenda':
      return renderAgenda((input.data as AgendaVM | null) ?? createSampleAgenda(now), { now });
    case 'timetable':
      return renderTimetable((input.data as TimetableVM | null) ?? createSampleTimetable(now), {
        now,
      });
    case 'datecard':
      return renderDateCard((input.data as DateCardVM | null) ?? createSampleDateCard(now), weather, {
        now,
      });
    case 'poetry':
      return renderPoetry((input.data as PoetryVM | null) ?? createSamplePoetry(now), { now });
    default:
      throw new Error(`未知模板: ${String((input as { template?: unknown }).template)}`);
  }
}
