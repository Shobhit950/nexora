import type { ScheduleConfig } from '../../services/workflowApi';

export const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
export const weekdayLabel = (day: typeof weekdays[number]) => day[0].toUpperCase() + day.slice(1);

export type ScheduleDraft = Exclude<ScheduleConfig, { mode: 'interval' }> |
  { mode: 'interval'; every: string; unit: 'minutes' | 'hours' };
export type ScheduleField = 'mode' | 'every' | 'unit' | 'time' | 'timezone' | 'weekday';

export function scheduleDraft(config: ScheduleConfig): ScheduleDraft {
  return config.mode === 'interval' ? { ...config, every: String(config.every) } : config;
}

export function defaultSchedule(mode: ScheduleConfig['mode'] = 'interval', previous?: ScheduleDraft): ScheduleDraft {
  if (mode === 'interval') return { mode, every: '15', unit: 'minutes' };
  const calendar = previous && previous.mode !== 'interval' ? previous : { time: '09:00', timezone: 'UTC' };
  const { time, timezone } = calendar;
  return mode === 'daily' ? { mode, time, timezone } : { mode, time, timezone, weekday: 'monday' };
}

function validTimezone(value: string): boolean {
  if (typeof value !== 'string' || value.length > 100 ||
      !/^(?:(?:UTC|GMT)|[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)+)$/i.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function prepareSchedule(draft: ScheduleDraft): { config?: ScheduleConfig; errors: Partial<Record<ScheduleField, string>> } {
  if (draft.mode === 'interval') {
    if (draft.unit !== 'minutes' && draft.unit !== 'hours') return { errors: { unit: 'Choose minutes or hours.' } };
    const every = Number(draft.every);
    const max = draft.unit === 'minutes' ? 1440 : 168;
    if (!/^\d+$/.test(draft.every) || every < 1 || every > max) {
      return { errors: { every: `Enter a whole number from 1 to ${max.toLocaleString()}.` } };
    }
    return { config: { mode: 'interval', every, unit: draft.unit }, errors: {} };
  }
  if (draft.mode !== 'daily' && draft.mode !== 'weekly') return { errors: { mode: 'Choose Interval, Daily, or Weekly.' } };
  const errors: Partial<Record<ScheduleField, string>> = {};
  const { time, timezone } = draft;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) errors.time = 'Enter a time in HH:mm format.';
  if (!validTimezone(timezone)) errors.timezone = 'Choose a valid IANA timezone, such as Asia/Kolkata.';
  if (draft.mode === 'weekly' && !weekdays.includes(draft.weekday)) errors.weekday = 'Choose a weekday.';
  if (Object.keys(errors).length) return { errors };
  const config = draft.mode === 'weekly' ? { mode: draft.mode, time, timezone, weekday: draft.weekday }
    : { mode: draft.mode, time, timezone };
  return { config, errors };
}

export function isScheduleConfig(value: Record<string, unknown>): value is ScheduleConfig {
  const keys = (...fields: string[]) => Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
  if (value.mode === 'interval') {
    return keys('mode', 'every', 'unit') && typeof value.every === 'number' && Number.isInteger(value.every) &&
      (value.unit === 'minutes' || value.unit === 'hours') && value.every >= 1 &&
      value.every <= (value.unit === 'minutes' ? 1440 : 168);
  }
  if (typeof value.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.time) ||
    typeof value.timezone !== 'string' || !validTimezone(value.timezone)) return false;
  if (value.mode === 'daily') return keys('mode', 'time', 'timezone');
  return value.mode === 'weekly' && keys('mode', 'time', 'timezone', 'weekday') && weekdays.some(day => day === value.weekday);
}

export function scheduleSummary(config: ScheduleConfig) {
  if (config.mode === 'interval') return `Every ${config.every} ${config.every === 1 ? config.unit.slice(0, -1) : config.unit}`;
  const frequency = config.mode === 'weekly' ? `Every ${weekdayLabel(config.weekday)}` : 'Every day';
  return `${frequency} at ${config.time} (${config.timezone})`;
}
