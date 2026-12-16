// 模板注册表（weather / calendar / dashboard / todo / agenda / timetable / datecard / poetry）。

                                           
                                                        
import { renderWeather, WEATHER_HEIGHT, WEATHER_WIDTH } from './weather.js';
import { CALENDAR_HEIGHT, CALENDAR_WIDTH, renderCalendar } from './calendar.js';
import { DASHBOARD_HEIGHT, DASHBOARD_WIDTH, renderDashboard } from './dashboard.js';
import { TODO_HEIGHT, TODO_WIDTH, renderTodo } from './todo.js';
import { AGENDA_HEIGHT, AGENDA_WIDTH, renderAgenda } from './agenda.js';
import { TIMETABLE_HEIGHT, TIMETABLE_WIDTH, renderTimetable } from './timetable.js';
import { DATECARD_HEIGHT, DATECARD_WIDTH, renderDateCard } from './datecard.js';
import { POETRY_HEIGHT, POETRY_WIDTH, renderPoetry } from './poetry.js';
import {
  createSampleAgenda,
  createSampleCalendar,
  createSampleDashboard,
  createSampleDateCard,
  createSamplePoetry,
  createSampleTimetable,
  createSampleTodo,
} from './samples.js';
             
           
             
              
             
           
              
         
                    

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
]         ;
                                                           

                          
              
               
          
            
               
              
            
         

                                      
                         
                     
             
                                                 
                      
 

export function renderTemplate(input                     )         {
  const now = input.now ?? input.weather?.updatedAt ?? new Date();
  const weather = input.weather ?? null;
  switch (input.template) {
    case 'weather':
      return renderWeather(input.weather, { now: input.now });
    case 'calendar':
      return renderCalendar((input.data                     ) ?? createSampleCalendar(now), { now });
    case 'dashboard':
      return renderDashboard(
        (input.data                      ) ?? createSampleDashboard(now),
        weather,
        { now },
      );
    case 'todo':
      return renderTodo((input.data                 ) ?? createSampleTodo(now), { now });
    case 'agenda':
      return renderAgenda((input.data                   ) ?? createSampleAgenda(now), { now });
    case 'timetable':
      return renderTimetable((input.data                      ) ?? createSampleTimetable(now), {
        now,
      });
    case 'datecard':
      return renderDateCard((input.data                     ) ?? createSampleDateCard(now), weather, {
        now,
      });
    case 'poetry':
      return renderPoetry((input.data                   ) ?? createSamplePoetry(now), { now });
    default:
      throw new Error(`未知模板: ${String((input                          ).template)}`);
  }
}
