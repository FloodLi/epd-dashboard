// 本地示例天气数据（无彩云 token / 请求失败时回退；版式预览与测试共用）。

import type { DailyWeather, HourlyWeather, WeatherVM } from './types.ts';

export function createSampleWeather(city: string = '北京', now: Date = new Date()): WeatherVM {
  const base = now.getTime();
  const hourly: HourlyWeather[] = Array.from({ length: 18 }, (_, i) => {
    const temp = 20 - Math.min(i, 8) + Math.max(0, i - 10);
    return {
      at: new Date(base + i * 3_600_000),
      temp,
      precipPct: i < 3 ? 20 : 0,
    };
  });
  const skycons = ['CLEAR_DAY', 'PARTLY_CLOUDY_DAY', 'CLOUDY', 'LIGHT_RAIN'];
  const daily: DailyWeather[] = Array.from({ length: 4 }, (_, i) => ({
    at: new Date(base + i * 86_400_000),
    skycon: skycons[i] ?? 'CLOUDY',
    min: 14 + i,
    max: 26 + i,
  }));
  return {
    city,
    updatedAt: new Date(base),
    skycon: 'CLEAR_DAY',
    temp: 20,
    apparent: 17,
    humidityPct: 29,
    windDirDeg: 225,
    windSpeedMs: 2.2,
    precipNowPct: 20,
    todayMin: 14,
    todayMax: 26,
    hourly,
    daily,
    keypoint: '',
  };
}
