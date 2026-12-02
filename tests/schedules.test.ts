import { describe, it, expect } from "vitest";
import { scheduleSlotKey, localParts } from "../src/server/tasks/schedules";

describe("schedules", () => {
  it("gives every cron run inside one interval the same slot", () => {
    const s = { type: "gmail.sync", everyMinutes: 3 };
    const a = scheduleSlotKey(s, new Date("2026-12-02T15:00:10Z"), "America/New_York");
    const b = scheduleSlotKey(s, new Date("2026-12-02T15:02:50Z"), "America/New_York");
    const c = scheduleSlotKey(s, new Date("2026-12-02T15:03:00Z"), "America/New_York");
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });

  it("runs daily schedules once the local time has passed, keyed by local date", () => {
    const s = { type: "bids.followups", dailyAt: "07:00" };
    // 11:30 UTC = 06:30 in Boston (EST): not yet
    expect(scheduleSlotKey(s, new Date("2026-12-02T11:30:00Z"), "America/New_York")).toBeNull();
    // 12:05 UTC = 07:05 EST
    expect(scheduleSlotKey(s, new Date("2026-12-02T12:05:00Z"), "America/New_York")).toBe(
      "sched:bids.followups:2026-12-02",
    );
    // 03:00 UTC Dec 3 is still Dec 2 locally
    expect(scheduleSlotKey(s, new Date("2026-12-03T03:00:00Z"), "America/New_York")).toBe(
      "sched:bids.followups:2026-12-02",
    );
  });

  it("formats local parts with a 24-hour clock", () => {
    expect(localParts(new Date("2026-07-01T04:05:00Z"), "America/New_York")).toEqual({
      date: "2026-07-01",
      time: "00:05",
    });
  });
});
