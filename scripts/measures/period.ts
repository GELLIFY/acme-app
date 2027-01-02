import type { Period } from "./github";

const day = 24 * 60 * 60 * 1000;
/** The day of a date, in UTC like everything here: 2027-01-31. */
export const dayOf = (date: Date) => date.toISOString().slice(0, 10);

function parseDay(text: string): Date {
  const date = new Date(`${text}T00:00:00Z`);
  // JavaScript takes the 31st of February for a day in March
  if (
    !/^\d{4}-\d\d-\d\d$/.test(text) ||
    Number.isNaN(date.getTime()) ||
    dayOf(date) !== text
  ) {
    throw new Error(`Not a day: ${text}. Write it like 2027-01-31`);
  }
  return date;
}

/** From and to are whole days and both count. Without them, the last seven full days. */
export function choosePeriod(now: Date, from?: string, to?: string): Period {
  const today = parseDay(dayOf(now));
  const last = to ? parseDay(to) : new Date(today.getTime() - day);
  const first = from ? parseDay(from) : new Date(last.getTime() - 6 * day);
  if (last > today) throw new Error(`${dayOf(last)} is in the future`);
  if (first > last) {
    throw new Error(`${dayOf(first)} comes after ${dayOf(last)}`);
  }
  return { from: first, end: new Date(last.getTime() + day) };
}

export const lastDay = ({ end }: Period) => dayOf(new Date(end.getTime() - 1));
