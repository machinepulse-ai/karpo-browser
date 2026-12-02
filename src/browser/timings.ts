/**
 * Where a browser's time went, for whoever records a task: its settles by what they followed (how many, how long, how
 * each ended) and its page captures. Kept on the connection, so every tab of the browser adds to the same record.
 */

/** The settles that followed one kind of thing. */
export interface SettleTimes {
  count: number;
  ms: number;
  /** How many ended each way (tab.ts SettleEnd). */
  ends: Record<string, number>;
}

/** A browser's timings as a plain record. */
export interface TimingsRecord {
  settles: Record<string, SettleTimes>;
  captures: { count: number; ms: number };
}

export class Timings {
  private readonly settles = new Map<string, SettleTimes>();
  private readonly captures = { count: 0, ms: 0 };

  /** A settle after `kind` (an action, an open, a wait) took `ms` and ended `end`. */
  settled(kind: string, ms: number, end: string): void {
    const times = this.settles.get(kind) ?? { count: 0, ms: 0, ends: {} };
    times.count++;
    times.ms += ms;
    times.ends[end] = (times.ends[end] ?? 0) + 1;
    this.settles.set(kind, times);
  }

  /** A capture of the page took `ms`. */
  captured(ms: number): void {
    this.captures.count++;
    this.captures.ms += ms;
  }

  record(): TimingsRecord {
    const settles: Record<string, SettleTimes> = {};
    for (const [kind, times] of this.settles) {
      settles[kind] = { count: times.count, ms: times.ms, ends: { ...times.ends } };
    }
    return { settles, captures: { ...this.captures } };
  }
}

/** Computes the incremental timings elapsed between two snapshots taken on the same browser connection. */
export function diffTimings(before: TimingsRecord, after: TimingsRecord): TimingsRecord {
  const settles: Record<string, SettleTimes> = {};
  for (const [kind, cur] of Object.entries(after.settles)) {
    const prev = before.settles[kind];
    const count = cur.count - (prev?.count ?? 0);
    if (count <= 0) continue;
    const ends: Record<string, number> = {};
    for (const [end, value] of Object.entries(cur.ends)) {
      const delta = value - (prev?.ends[end] ?? 0);
      if (delta > 0) ends[end] = delta;
    }
    settles[kind] = { count, ms: Math.max(0, cur.ms - (prev?.ms ?? 0)), ends };
  }
  return {
    settles,
    captures: {
      count: Math.max(0, after.captures.count - before.captures.count),
      ms: Math.max(0, after.captures.ms - before.captures.ms),
    },
  };
}
