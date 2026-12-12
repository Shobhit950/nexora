import { z } from 'zod';

export const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Use a local time in HH:mm format.');
const timezone = z.string().max(100).regex(/^(?:(?:UTC|GMT)|[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)+)$/i)
  .refine(value => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Use a valid IANA timezone.');

export const scheduleConfigSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('interval'),
    every: z.number().int().min(1),
    unit: z.enum(['minutes', 'hours']),
  }).refine(({ every, unit }) => every <= (unit === 'minutes' ? 1440 : 168), {
    path: ['every'], message: 'Use up to 1,440 minutes or 168 hours.',
  }),
  z.strictObject({ mode: z.literal('daily'), time: localTime, timezone }),
  z.strictObject({ mode: z.literal('weekly'), time: localTime, timezone, weekday: z.enum(weekdays) }),
]);

export type ScheduleConfig = z.infer<typeof scheduleConfigSchema>;

export function scheduleTimezone(config: ScheduleConfig) {
  return config.mode === 'interval' ? 'UTC' : config.timezone;
}
