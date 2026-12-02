import type { Config } from "../config";

/**
 * Recurring work. Each cron run asks every schedule for the current "slot";
 * the slot becomes the task's dedupe key, so a slot is queued exactly once no
 * matter how many cron runs see it (or how late one runs).
 */
export type Schedule =
  | { type: string; everyMinutes: number; enabled?: (c: Config) => boolean; payload?: Record<string, unknown> }
  | { type: string; dailyAt: string; enabled?: (c: Config) => boolean; payload?: Record<string, unknown> };

/** Local date (YYYY-MM-DD) and time (HH:MM) in a time zone. */
export function localParts(now: Date, timeZone: string): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** The dedupe key for this schedule's current slot, or null if nothing is due yet. */
export function scheduleSlotKey(s: Schedule, now: Date, timeZone: string): string | null {
  if ("everyMinutes" in s) {
    const slot = Math.floor(now.getTime() / (s.everyMinutes * 60_000));
    return `sched:${s.type}:${slot}`;
  }
  const { date, time } = localParts(now, timeZone);
  return time >= s.dailyAt ? `sched:${s.type}:${date}` : null;
}

/**
 * Phase 0 ships housekeeping only. Later phases add, for example:
 *   { type: "gmail.sync",        everyMinutes: 3,  enabled: c => googleWorkspace }
 *   { type: "tracker.sync",      everyMinutes: 15, enabled: c => googleWorkspace }
 *   { type: "bids.followups",    dailyAt: "07:00" }
 *   { type: "vendors.coiCheck",  dailyAt: "07:00", enabled: c => jobtread }
 */
export const schedules: Schedule[] = [{ type: "system.prune", dailyAt: "03:00" }];
