import { sql } from 'drizzle-orm';
import { db } from '../config/db';
import type { ExecutionAnalyticsPeriod, ExecutionAnalyticsResponse } from '../db/execution-history.types';
import { executions } from '../db/schema';

const hoursByPeriod: Record<ExecutionAnalyticsPeriod, number> = { '24h': 24, '7d': 168, '30d': 720, '90d': 2160 };
type AnalyticsRow = Pick<ExecutionAnalyticsResponse, 'metrics' | 'buckets'>;

export async function getExecutionAnalytics(userId: string, period: ExecutionAnalyticsPeriod): Promise<ExecutionAnalyticsResponse> {
  const resolution = period === '24h' ? 'hour' : 'day';
  const end = Date.now();
  const from = new Date(end - hoursByPeriod[period] * 3_600_000).toISOString();
  const to = new Date(end).toISOString();
  // Filter the exact rolling window first, then group and fill gaps on the UTC calendar.
  const { rows: [row] } = await db.execute<AnalyticsRow>(sql`
    with grouped as (
      select date_trunc(${resolution}, started_at at time zone 'UTC') as start,
        count(*) as total,
        count(*) filter (where status = 'success') as successful,
        count(*) filter (where status = 'failed') as failed,
        count(*) filter (where status = 'cancelled') as cancelled,
        sum(duration_ms) as duration_sum
      from ${executions}
      where user_id = ${userId} and started_at >= ${from}::timestamptz and started_at < ${to}::timestamptz
      group by 1
    ), timeline as (
      select bucket.start, coalesce(grouped.total, 0) as total,
        coalesce(grouped.successful, 0) as successful, coalesce(grouped.failed, 0) as failed,
        coalesce(grouped.cancelled, 0) as cancelled, grouped.duration_sum
      from generate_series(
        date_trunc(${resolution}, ${from}::timestamptz at time zone 'UTC'),
        date_trunc(${resolution}, (${to}::timestamptz - interval '1 millisecond') at time zone 'UTC'),
        ${'1 ' + resolution}::interval
      ) as bucket(start)
      left join grouped using (start)
    )
    select json_build_object(
      'total', sum(total), 'successful', sum(successful), 'failed', sum(failed), 'cancelled', sum(cancelled),
      'successRate', sum(successful)::double precision / nullif(sum(total), 0),
      'averageDurationMs', sum(duration_sum) / nullif(sum(total), 0)
    ) as metrics,
    json_agg(json_build_object(
      'start', to_char(start, 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'total', total, 'successful', successful, 'failed', failed, 'cancelled', cancelled
    ) order by start) as buckets
    from timeline
  `);
  if (!row) throw new Error('Execution analytics returned no row');
  return { period, resolution, timezone: 'UTC', from, to, ...row };
}
