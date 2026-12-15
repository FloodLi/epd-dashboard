// 模板注册表（Phase 1 只有 weather；后续模板在此登记）。

import type { Bitmap } from '../canvas.ts';
import type { WeatherVM } from '../../weather/types.ts';
import { renderWeather, WEATHER_HEIGHT, WEATHER_WIDTH } from './weather.ts';

export { renderWeather, WEATHER_HEIGHT, WEATHER_WIDTH };

export const TEMPLATE_NAMES = ['weather'] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];

export interface RenderTemplateInput {
  template: TemplateName;
  weather: WeatherVM;
  now?: Date;
}

export function renderTemplate(input: RenderTemplateInput): Bitmap {
  switch (input.template) {
    case 'weather':
      return renderWeather(input.weather, { now: input.now });
    default:
      throw new Error(`未知模板: ${String((input as { template?: unknown }).template)}`);
  }
}
