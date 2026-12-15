// 模板注册表（Phase 1 只有 weather；后续模板在此登记）。

                                           
                                                        
import { renderWeather, WEATHER_HEIGHT, WEATHER_WIDTH } from './weather.js';

export { renderWeather, WEATHER_HEIGHT, WEATHER_WIDTH };

export const TEMPLATE_NAMES = ['weather']         ;
                                                           

                                      
                         
                     
             
 

export function renderTemplate(input                     )         {
  switch (input.template) {
    case 'weather':
      return renderWeather(input.weather, { now: input.now });
    default:
      throw new Error(`未知模板: ${String((input                          ).template)}`);
  }
}
