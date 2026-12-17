import type { LeaderboardReportFilters } from '@/app/actions/leaderboardActions';

function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Only date controls are accepted in links to the read-only leaderboard.
export function leaderboardQueryFilters(
  query: Record<string, string | string[] | undefined>
): LeaderboardReportFilters {
  const { preset, startDate, endDate } = query;
  if (preset === 'custom' && isDate(startDate) && isDate(endDate) && startDate <= endDate) {
    return { preset, startDate, endDate };
  }
  if (preset === 'daily' || preset === 'weekly' || preset === 'monthly' ||
      preset === 'previousMonth' || preset === 'ytd' || preset === 'allTime') {
    return { preset };
  }
  return { preset: 'monthly' };
}

export function leaderboardRangeHref({ preset = 'monthly', startDate, endDate }: LeaderboardReportFilters) {
  const query = new URLSearchParams({ preset });
  if (preset === 'custom') {
    if (!isDate(startDate) || !isDate(endDate) || startDate > endDate) return null;
    query.set('startDate', startDate);
    query.set('endDate', endDate);
  }
  return '/leaderboard?' + query.toString();
}
