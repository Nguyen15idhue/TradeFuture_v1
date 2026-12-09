export type SessionName = 'ASIA' | 'EU' | 'US' | 'OFF';

export interface SessionInfo {
  session: SessionName;
  utcHour: number;
  cryptoLiquid: boolean;
  tradfiOpen: boolean;
  weekend: boolean;
  holiday: boolean;
  holidaysStale: boolean;
}

export const SESSION_VERSION = '2026-12-09';
/** The holiday set is versioned; years outside it must not be treated as normal trading days. */
export const HOLIDAY_YEAR = 2026;

/** US cash-market holidays (UTC dates) for 2026. */
export const US_HOLIDAYS_2026 = new Set([
  '2026-01-01',
  '2026-01-19',
  '2026-02-16',
  '2026-04-03',
  '2026-05-25',
  '2026-06-19',
  '2026-07-03',
  '2026-09-07',
  '2026-11-26',
  '2026-12-25'
]);

const dateKey = (date: Date): string =>
  `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;

export function sessionAt(ts: number, holidays: Set<string> = US_HOLIDAYS_2026): SessionInfo {
  const date = new Date(ts);
  const hour = date.getUTCHours() + date.getUTCMinutes() / 60;
  const weekend = date.getUTCDay() === 0 || date.getUTCDay() === 6;
  const holidaysStale = date.getUTCFullYear() !== HOLIDAY_YEAR;
  const holiday = holidays.has(dateKey(date));

  let session: SessionName = 'OFF';
  if (hour >= 13.5 && hour < 21) session = 'US';
  else if (hour >= 7 && hour < 16) session = 'EU';
  else if (hour >= 0 && hour < 8) session = 'ASIA';

  // Fail safe: an unversioned year has no reliable holiday list, so TradFi stays closed.
  const tradfiOpen = !weekend && !holiday && !holidaysStale && hour >= 14.5 && hour < 21;
  return { session, utcHour: hour, cryptoLiquid: session !== 'OFF', tradfiOpen, weekend, holiday, holidaysStale };
}

export function isTradFiOpen(ts: number, holidays: Set<string> = US_HOLIDAYS_2026): boolean {
  return sessionAt(ts, holidays).tradfiOpen;
}

export class SessionCalendar {
  readonly version = SESSION_VERSION;

  constructor(readonly holidays: Set<string> = US_HOLIDAYS_2026) {}

  at(ts: number): SessionInfo {
    return sessionAt(ts, this.holidays);
  }

  tradFiOpen(ts: number): boolean {
    return isTradFiOpen(ts, this.holidays);
  }
}
