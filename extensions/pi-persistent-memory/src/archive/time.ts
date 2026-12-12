const SQLITE_UTC_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?$/;
const ISO_UTC_OR_OFFSET_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|z|([+-])(\d{2}):?(\d{2}))$/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function validateCalendarParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  if (hour < 0 || hour > 23) return false;
  if (minute < 0 || minute > 59) return false;
  if (second < 0 || second > 59) return false;
  return true;
}

export function formatEpochMsToSqliteUtc(epochMs: number): string {
  if (!Number.isFinite(epochMs)) {
    throw new Error('invalid_timestamp: Timestamp epoch value is not finite');
  }
  const d = new Date(Math.floor(epochMs / 1000) * 1000);
  return `${pad4(d.getUTCFullYear())}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

export interface ParsedUtcTimestamp {
  sqliteUtc: string;
  epochMs: number;
}

export function tryParseUtcTimestamp(input: unknown): ParsedUtcTimestamp | null {
  if (typeof input !== 'string') return null;
  if (input.length === 0 || input.trim() !== input) return null;

  const sqliteMatch = SQLITE_UTC_RE.exec(input);
  if (sqliteMatch) {
    const year = Number(sqliteMatch[1]);
    const month = Number(sqliteMatch[2]);
    const day = Number(sqliteMatch[3]);
    const hour = Number(sqliteMatch[4]);
    const minute = Number(sqliteMatch[5]);
    const second = Number(sqliteMatch[6]);
    const frac = sqliteMatch[7];

    if (!validateCalendarParts(year, month, day, hour, minute, second)) {
      return null;
    }

    const ms = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0;
    const epochMs = Date.UTC(year, month - 1, day, hour, minute, second, ms);
    return {
      sqliteUtc: formatEpochMsToSqliteUtc(epochMs),
      epochMs,
    };
  }

  const isoMatch = ISO_UTC_OR_OFFSET_RE.exec(input);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const hour = Number(isoMatch[4]);
    const minute = Number(isoMatch[5]);
    const second = Number(isoMatch[6]);
    const frac = isoMatch[7];
    const tz = isoMatch[8];

    if (!validateCalendarParts(year, month, day, hour, minute, second)) {
      return null;
    }

    let offsetMs = 0;
    if (tz !== 'Z' && tz !== 'z') {
      const sign = isoMatch[9] === '+' ? 1 : -1;
      const offHour = Number(isoMatch[10]);
      const offMin = Number(isoMatch[11]);
      if (offHour < 0 || offHour > 23 || offMin < 0 || offMin > 59) {
        return null;
      }
      offsetMs = sign * (offHour * 60 + offMin) * 60_000;
    }

    const ms = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0;
    const epochMs = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMs;
    return {
      sqliteUtc: formatEpochMsToSqliteUtc(epochMs),
      epochMs,
    };
  }

  return null;
}

export function parseUtcTimestamp(input: unknown, fieldName: string): ParsedUtcTimestamp {
  const parsed = tryParseUtcTimestamp(input);
  if (!parsed) {
    throw new Error(
      `invalid_timestamp: '${fieldName}' must be a valid UTC ISO-8601 (with Z or offset) or SQLite UTC ('YYYY-MM-DD HH:MM:SS') timestamp`,
    );
  }
  return parsed;
}

export function normalizeUtcTimestamp(input: unknown, fieldName: string): string {
  return parseUtcTimestamp(input, fieldName).sqliteUtc;
}
