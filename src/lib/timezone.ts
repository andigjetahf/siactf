import { config } from '../config';

export function getLocalDateString(date = new Date(), timeZone = config.timezone): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Returns the UTC Date boundaries [start, end) for the current calendar day in `timeZone`.
 */
export function getLocalDayBounds(date = new Date(), timeZone = config.timezone): {
  dateStr: string;
  startUtc: Date;
  endUtc: Date;
} {
  const dateStr = getLocalDateString(date, timeZone);
  const [y, m, d] = dateStr.split('-').map(Number);

  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const resolveMidnight = (year: number, month: number, day: number, targetStr: string): Date => {
    const approx = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
    const parts = fmt.formatToParts(approx);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const localHour = get('hour') % 24;
    const localMinute = get('minute');
    const localDayStr = `${get('year')}-${String(get('month')).padStart(2, '0')}-${String(
      get('day')
    ).padStart(2, '0')}`;

    let diffMinutes = localHour * 60 + localMinute;
    if (localDayStr < targetStr) {
      diffMinutes -= 24 * 60;
    } else if (localDayStr > targetStr) {
      diffMinutes += 24 * 60;
    }
    return new Date(approx.getTime() - diffMinutes * 60 * 1000);
  };

  const tomorrowRef = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
  const tomorrowStr = getLocalDateString(tomorrowRef, timeZone);

  const startUtc = resolveMidnight(y, m, d, dateStr);
  const endUtc = resolveMidnight(y, m, d + 1, tomorrowStr);

  return { dateStr, startUtc, endUtc };
}
