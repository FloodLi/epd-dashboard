// 5.83"（648×480）三色天气版式（同构渲染：Worker 与浏览器预览共用，不依赖 DOM / Node）。
// 版式坐标与降级规则见 Doc/PLAN-Worker.md §4。

import { Bitmap, BLACK, RED, WHITE,          } from '../canvas.js';
import { drawIcon,               } from '../icons.js';
                                                        

export const WEATHER_WIDTH = 648;
export const WEATHER_HEIGHT = 480;

const TZ_OFFSET_MS = 8 * 3600 * 1000; // 中国标准时间（UTC+8，无夏令时）
const WEEK_BY_INDEX = ['日', '一', '二', '三', '四', '五', '六']         ;
const WIND_DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北']         ;

/** 0~12 级蒲福风级阈值（m/s 上限，最后一级 ≥ 32.7）。 */
const BEAUFORT_UPPER = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7]         ;

                             
               
                 
 

const SKYCON_MAP                             = {
  CLEAR_DAY: { text: '晴', icon: 'sun' },
  CLEAR_NIGHT: { text: '晴', icon: 'moon' },
  PARTLY_CLOUDY_DAY: { text: '多云', icon: 'cloudSun' },
  PARTLY_CLOUDY_NIGHT: { text: '多云', icon: 'cloudMoon' },
  CLOUDY: { text: '阴', icon: 'cloud' },
  LIGHT_RAIN: { text: '小雨', icon: 'rain' },
  MODERATE_RAIN: { text: '中雨', icon: 'rain' },
  HEAVY_RAIN: { text: '大雨', icon: 'rain' },
  STORM_RAIN: { text: '暴雨', icon: 'thunder' },
  LIGHT_SNOW: { text: '小雪', icon: 'snow' },
  MODERATE_SNOW: { text: '中雪', icon: 'snow' },
  HEAVY_SNOW: { text: '大雪', icon: 'snow' },
  STORM_SNOW: { text: '暴雪', icon: 'snow' },
  FOG: { text: '雾', icon: 'fog' },
  HAZE: { text: '霾', icon: 'fog' },
  DUST: { text: '浮尘', icon: 'fog' },
  SAND: { text: '沙尘', icon: 'fog' },
  WIND: { text: '大风', icon: 'wind' },
};

export function describeSkycon(skycon                           )             {
  return SKYCON_MAP[skycon ?? ''] ?? { text: '—', icon: 'cloud' };
}

export function windDirectionLabel(deg        )         {
  const d = Number.isFinite(deg) ? ((deg % 360) + 360) % 360 : 0;
  return WIND_DIRS[Math.round(d / 45) % 8] ;
}

export function beaufortLevel(speedMs        )         {
  if (!Number.isFinite(speedMs) || speedMs < 0) return 0;
  let level = 0;
  while (level < BEAUFORT_UPPER.length && speedMs >= BEAUFORT_UPPER[level] ) level++;
  return level;
}

export function describeWind(deg        , speedMs        )         {
  return `${windDirectionLabel(deg)}风 ${beaufortLevel(speedMs)}级`;
}

                    
               
                
              
                          
               
                 
 

function cstParts(date      )           {
  const safe = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date(0);
  const t = new Date(safe.getTime() + TZ_OFFSET_MS);
  return {
    year: t.getUTCFullYear(),
    month: t.getUTCMonth() + 1,
    day: t.getUTCDate(),
    weekday: t.getUTCDay(),
    hour: t.getUTCHours(),
    minute: t.getUTCMinutes(),
  };
}

function pad2(n        )         {
  return n < 10 ? `0${n}` : String(n);
}

function fontSize(px        )         {
  return px / 16; // glyphs.ts 的基础字高为 16px
}

/** X 轴刻度/标签：现在 + 之后每 4 小时的整点下标（共 6 个）。 */
function xLabelIndices(n        )           {
  if (n <= 0) return [];
  return [0, 1, 5, 9, 13, 17].filter((i) => i < n);
}

/** 数据点/温度标签：每 4 小时一个（0,4,8,12,16），再补最后一个点（若未包含）。 */
function markerIndices(n        )           {
  if (n <= 0) return [];
  if (n === 1) return [0];
  const picked = [0, 4, 8, 12, 16].filter((i) => i < n);
  if (picked[picked.length - 1] !== n - 1) picked.push(n - 1);
  return picked;
}

                                       
                               
             
 

/** 绘制 2px 粗折线段（x 方向增量，y 方向叠加一行）。 */
function thickLine(
  bmp        ,
  x0        ,
  y0        ,
  x1        ,
  y1        ,
  ink     ,
)       {
  bmp.line(x0, y0, x1, y1, ink);
  bmp.line(x0, y0 + 1, x1, y1 + 1, ink);
}

/**
 * 渲染 5.83" 天气页。
 * 缺降水概率：隐藏「降水」行与逐时柱。
 * 右上角电量区（x≈576..642，y 8..38）留白，由 nRF52811 固件本地读取电压并绘制。
 */
export function renderWeather(vm           , opt                       = {})         {
  const bmp = new Bitmap(WEATHER_WIDTH, WEATHER_HEIGHT, WHITE);
  const now = opt.now ?? vm.updatedAt ?? new Date();
  const nowParts = cstParts(now);

  // ── 顶栏（y 8..38） ────────────────────────────────────────────────
  bmp.hline(12, 635, 44, BLACK);

  const city = (vm.city ?? '').trim() || '未知';
  const cityW = bmp.text(city, 18, 10, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(20),
  });

  const updatedX = Math.max(96, 19 + cityW + 10);
  bmp.text(`更新于 ${pad2(nowParts.hour)}:${pad2(nowParts.minute)}`, Math.min(updatedX, 380), 14, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(12),
  });

  bmp.text(`${nowParts.month}月${nowParts.day}日`, 430, 10, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(16),
  });

  const weekdayText = `星期${WEEK_BY_INDEX[nowParts.weekday]}`;
  const weekdayX = 528; // 右侧 x≈576..642 留白，交给 nRF52811 固件本地绘制电量
  bmp.text(weekdayText, weekdayX, 10, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(16),
  });

  // ── 主体：左大温度 + 右 3 天预报（y 56..250） ───────────────────────
  const sky = describeSkycon(vm.skycon);
  drawIcon(bmp, sky.icon, 20, 62, { scale: 3 }); // 28×28 → 84×84

  const tempStr = String(Math.round(vm.temp));
  const tempW = bmp.text(tempStr, 122, 58, {
    font: 'num16',
    ink: BLACK,
    scale: 4,
  });
  bmp.text('℃', Math.max(232, 122 + tempW + 12), 104, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(18),
  });

  bmp.text(sky.text, 150, 168, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(20),
  });
  bmp.text(`${Math.round(vm.todayMin)}~${Math.round(vm.todayMax)}℃`, 268, 176, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(14),
  });

  bmp.text(`体感 ${Math.round(vm.apparent)}℃`, 150, 204, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(14),
  });
  bmp.text(`湿度 ${Math.round(vm.humidityPct)}%`, 300, 204, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(14),
  });
  bmp.text(describeWind(vm.windDirDeg, vm.windSpeedMs), 150, 230, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(14),
  });
  if (vm.precipNowPct !== null && vm.precipNowPct !== undefined) {
    bmp.text(`降水 ${Math.round(vm.precipNowPct)}%`, 300, 230, {
      font: 'cn16',
      ink: BLACK,
      scale: fontSize(14),
    });
  }

  const forecast = vm.daily.slice(1, 4);
  for (let i = 0; i < forecast.length; i++) {
    const day = forecast[i] ;
    const rowY = 56 + i * 52;
    const dp = cstParts(day.at);
    const label = i === 0 ? '明天' : i === 1 ? '后天' : `周${WEEK_BY_INDEX[dp.weekday]}`;

    bmp.text(label, 400, rowY, {
      font: 'cn16',
      ink: BLACK,
      scale: fontSize(14),
    });

    const daySky = describeSkycon(day.skycon);
    drawIcon(bmp, daySky.icon, 452, rowY - 3, { scale: 1 });

    bmp.text(`${Math.round(day.min)}~${Math.round(day.max)}℃`, 492, rowY, {
      font: 'cn16',
      ink: BLACK,
      scale: fontSize(14),
    });

    if (i < forecast.length - 1) {
      bmp.dashedHLine(398, 630, 82 + i * 52, BLACK, 2, 3);
    }
  }

  // ── 分隔线 + 图例（y 258..276） ────────────────────────────────────
  bmp.hline(12, 635, 258, BLACK);

  drawIcon(bmp, 'arrow', 470, 270, { scale: 1 });
  bmp.text('气温(℃)', 492, 264, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(12),
  });

  bmp.fillRect(556, 267, 12, 10, RED);
  bmp.vline(559, 268, 275, WHITE);
  bmp.vline(564, 268, 275, WHITE);
  bmp.text('降水概率(%)', 574, 264, {
    font: 'cn16',
    ink: BLACK,
    scale: fontSize(12),
  });

  // ── 逐时折线图（X 40..620，Y_TOP 285 / Y_BOT 410） ──────────────────
  const hourly = vm.hourly.filter((h) => Number.isFinite(h.temp)).slice(0, 18);
  const X0 = 40;
  const X1 = 620;
  const Y_TOP = 285;
  const Y_BOT = 410;

  if (hourly.length === 0) {
    bmp.text('暂无数据', 324, 340, {
      font: 'cn16',
      ink: BLACK,
      align: 'center',
      scale: fontSize(16),
    });
    return bmp;
  }

  const temps = hourly.map((h) => h.temp);
  const tMin = Math.min(...temps);
  const tMax = Math.max(...temps);
  const tLo = Math.floor((tMin - 1) / 5) * 5;
  let tHi = Math.ceil((tMax + 1) / 5) * 5;
  if (tHi <= tLo) tHi = tLo + 5;
  const span = tHi - tLo;

  const n = hourly.length;
  const yOf = (t        )         =>
    Math.round(Y_BOT - ((t - tLo) / span) * (Y_BOT - Y_TOP));
  const xOf = (idx        )         =>
    n <= 1 ? Math.round((X0 + X1) / 2) : Math.round(X0 + (idx / (n - 1)) * (X1 - X0));

  // 降水概率柱：仅当当前降水概率可用（非 null）时绘制；0% 不画柱
  if (vm.precipNowPct !== null && vm.precipNowPct !== undefined) {
    for (let i = 0; i < n; i++) {
      const pct = hourly[i] .precipPct;
      if (pct === null || pct === undefined || pct <= 0) continue;
      const barH = Math.max(1, Math.round((Math.min(100, pct) / 100) * 110));
      const x = xOf(i);
      bmp.fillRect(x - 1, Y_BOT - barH, 3, barH, RED);
    }
  }

  // 温度折线（2px 黑）
  if (n >= 2) {
    for (let i = 0; i + 1 < n; i++) {
      thickLine(bmp, xOf(i), yOf(hourly[i] .temp), xOf(i + 1), yOf(hourly[i + 1] .temp), BLACK);
    }
  }

  // X 轴基线 + 刻度
  bmp.hline(X0, X1, 428, BLACK);
  const xIndices = xLabelIndices(n);
  for (const idx of xIndices) {
    const x = xOf(idx);
    bmp.vline(x, 428, 434, BLACK);
  }

  // 数据点（5×5 实心）+ 上方温度标签（现在为红色，其余黑色）
  const pointIndices = markerIndices(n);
  for (const idx of pointIndices) {
    const x = xOf(idx);
    const y = yOf(hourly[idx] .temp);
    const ink      = idx === 0 ? RED : BLACK;
    bmp.fillRect(x - 2, y - 2, 5, 5, ink);
    const label = `${Math.round(hourly[idx] .temp)}°`;
    bmp.text(label, x, Math.max(278, y - 18), {
      font: 'cn16',
      ink,
      align: 'center',
      scale: fontSize(12),
    });
  }

  // X 轴标签：现在（红）+ 整点小时
  for (const idx of xIndices) {
    if (idx === 0) {
      bmp.text('现在', 24, 440, {
        font: 'cn16',
        ink: RED,
        scale: fontSize(12),
      });
    } else {
      const hp = cstParts(hourly[idx] .at);
      bmp.text(`${hp.hour}时`, xOf(idx), 440, {
        font: 'cn16',
        ink: BLACK,
        align: 'center',
        scale: fontSize(12),
      });
    }
  }

  return bmp;
}
