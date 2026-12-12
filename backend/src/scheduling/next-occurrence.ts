import { scheduleConfigSchema, weekdays } from './schedule-config';

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;

function utcLocalTime(formatter: Intl.DateTimeFormat, instant: number) {
  const fields = new Map(formatter.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  const date = new Date(0);
  date.setUTCFullYear(fields.get('year')!, fields.get('month')! - 1, fields.get('day')!);
  return date.setUTCHours(fields.get('hour')!, fields.get('minute')!, fields.get('second')!);
}

function resolveLocalTime(formatter: Intl.DateTimeFormat, wallTime: number) {
  // Sample the offsets on both sides of the local time. Round-tripping rejects
  // gaps and detects folds, including transitions with fractional-hour offsets.
  const offsets = new Set<number>();
  for (let hour = -36; hour <= 36; hour += 6) {
    const sample = wallTime + hour * hourMs;
    offsets.add(utcLocalTime(formatter, sample) - sample);
  }
  const matches = [...offsets].map(offset => wallTime - offset)
    .filter(candidate => utcLocalTime(formatter, candidate) === wallTime);
  return Math.min(...matches);
}

/** Return the first occurrence strictly after reference. Interval anchors preserve cadence across missed runs. */
export function nextOccurrence(value: unknown, reference: Date, intervalAnchor: Date = reference): Date {
  const config = scheduleConfigSchema.parse(value);
  const after = reference.getTime();
  const anchor = intervalAnchor.getTime();
  if (!Number.isFinite(after) || !Number.isFinite(anchor)) throw new RangeError('Invalid scheduling timestamp.');

  if (config.mode === 'interval') {
    const interval = config.every * (config.unit === 'minutes' ? minuteMs : hourMs);
    const result = new Date(anchor + Math.max(0, Math.floor((after - anchor) / interval) + 1) * interval);
    if (!Number.isFinite(result.getTime())) throw new RangeError('Next interval is outside the supported date range.');
    return result;
  }

  const formatter = new Intl.DateTimeFormat('en', {
    timeZone: config.timezone, calendar: 'iso8601', numberingSystem: 'latn', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const [hour = 0, minute = 0] = config.time.split(':').map(Number);
  const localDate = new Date(utcLocalTime(formatter, after));
  const firstWallTime = localDate.setUTCHours(hour, minute, 0, 0);
  const weekday = config.mode === 'weekly' ? (weekdays.indexOf(config.weekday) + 1) % 7 : undefined;
  for (let day = 0; day <= 21; day++) {
    const wallTime = firstWallTime + day * dayMs;
    if (weekday !== undefined && new Date(wallTime).getUTCDay() !== weekday) continue;
    const instant = resolveLocalTime(formatter, wallTime);
    if (Number.isFinite(instant) && instant > after) return new Date(instant);
  }
  throw new RangeError('Unable to resolve a future calendar occurrence.');
}
