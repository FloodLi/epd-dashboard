// 天气数据的领域模型（与彩云原始 JSON 解耦，供模板渲染与测试共用）。

export interface HourlyWeather {
  /** 该整点对应的时刻（Date，绝对时间）。 */
  at: Date;
  /** 气温（℃）。 */
  temp: number;
  /** 降水概率（0~100 的整数）；字段缺失时为 null（模板不画该小时柱子）。 */
  precipPct: number | null;
}

export interface DailyWeather {
  /** 当天日期（取当地正午，避免跨时区变日期）。 */
  at: Date;
  skycon: string;
  min: number;
  max: number;
}

export interface WeatherVM {
  city: string;
  updatedAt: Date;
  skycon: string;
  /** realtime.temperature */
  temp: number;
  /** realtime.apparent_temperature */
  apparent: number;
  /** 0~100 整数 */
  humidityPct: number;
  /** 风向角度：0 = 北，顺时针 */
  windDirDeg: number;
  /** 风速 m/s */
  windSpeedMs: number;
  /** 当前降水概率；降级链全部不可用时为 null */
  precipNowPct: number | null;
  todayMin: number;
  todayMax: number;
  /** 最多 18 条（now .. now+17h） */
  hourly: HourlyWeather[];
  /** 最多 4 条（今天 + 3 天） */
  daily: DailyWeather[];
  keypoint: string;
}
