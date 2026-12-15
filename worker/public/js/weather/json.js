// WeatherVM ↔ JSON（Time 以 epoch ms 传递；Worker /api/weather 与浏览器共用）。

                                                                         

                                    
             
               
                           
 

                                   
             
                 
              
              
 

                                
               
                    
                 
               
                   
                      
                     
                      
                              
                   
                   
                              
                            
                   
 

export function serializeWeatherVM(vm           )                {
  return {
    city: vm.city,
    updatedAt: vm.updatedAt.getTime(),
    skycon: vm.skycon,
    temp: vm.temp,
    apparent: vm.apparent,
    humidityPct: vm.humidityPct,
    windDirDeg: vm.windDirDeg,
    windSpeedMs: vm.windSpeedMs,
    precipNowPct: vm.precipNowPct,
    todayMin: vm.todayMin,
    todayMax: vm.todayMax,
    hourly: vm.hourly.map((h) => ({ at: h.at.getTime(), temp: h.temp, precipPct: h.precipPct })),
    daily: vm.daily.map((d) => ({ at: d.at.getTime(), skycon: d.skycon, min: d.min, max: d.max })),
    keypoint: vm.keypoint,
  };
}

function isObject(v         )                               {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v         , field        , fallback         )         {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (fallback !== undefined) return fallback;
  throw new TypeError(`${field} 必须是有限数字`);
}

function str(v         , fallback         = '')         {
  return typeof v === 'string' ? v : fallback;
}

function nullablePct(v         )                {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.max(0, Math.min(100, Math.round(v)));
}

function dateOf(v         , fallback      )       {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const d = new Date(v);
    if (Number.isFinite(d.getTime())) return d;
  }
  return fallback;
}

/** 反序列化 /api/weather 返回的 weather 对象；容忍多余字段，缺失的数组用空数组。 */
export function deserializeWeatherVM(raw         , fallbackNow       = new Date())            {
  if (!isObject(raw)) throw new TypeError('weather 必须是对象');

  const hourlyRaw = Array.isArray(raw.hourly) ? raw.hourly : [];
  const hourly                  = [];
  for (const item of hourlyRaw) {
    if (!isObject(item)) continue;
    const at = dateOf(item.at, fallbackNow);
    const temp = typeof item.temp === 'number' && Number.isFinite(item.temp) ? item.temp : null;
    if (temp === null) continue;
    const h                = { at, temp, precipPct: nullablePct(item.precipPct) };
    hourly.push(h);
  }

  const dailyRaw = Array.isArray(raw.daily) ? raw.daily : [];
  const daily                 = [];
  for (const item of dailyRaw) {
    if (!isObject(item)) continue;
    const min = typeof item.min === 'number' && Number.isFinite(item.min) ? item.min : null;
    const max = typeof item.max === 'number' && Number.isFinite(item.max) ? item.max : null;
    if (min === null || max === null) continue;
    daily.push({
      at: dateOf(item.at, fallbackNow),
      skycon: str(item.skycon, 'UNKNOWN'),
      min,
      max,
    });
  }

  return {
    city: str(raw.city).trim() || '未知',
    updatedAt: dateOf(raw.updatedAt, fallbackNow),
    skycon: str(raw.skycon, 'UNKNOWN'),
    temp: num(raw.temp, 'temp', 0),
    apparent: num(raw.apparent, 'apparent', num(raw.temp, 'temp', 0)),
    humidityPct: num(raw.humidityPct, 'humidityPct', 0),
    windDirDeg: num(raw.windDirDeg, 'windDirDeg', 0),
    windSpeedMs: num(raw.windSpeedMs, 'windSpeedMs', 0),
    precipNowPct: nullablePct(raw.precipNowPct),
    todayMin: num(raw.todayMin, 'todayMin', 0),
    todayMax: num(raw.todayMax, 'todayMax', 0),
    hourly,
    daily,
    keypoint: str(raw.keypoint),
  };
}
