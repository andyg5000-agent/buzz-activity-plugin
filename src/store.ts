import type { Item, Slice } from "./types";

const KEY = "blueoi.buzz-activity.v1";
/** Enough to fill a long page per community without bloating localStorage. */
const PER_COMMUNITY = 60;

type Stored = Record<string, Slice>;

function read(viewer: string): Stored {
  try {
    const raw = localStorage.getItem(`${KEY}:${viewer}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Stored) : {};
  } catch {
    return {};
  }
}

function write(viewer: string, value: Stored): void {
  try {
    localStorage.setItem(`${KEY}:${viewer}`, JSON.stringify(value));
  } catch {
    // A full quota is not worth failing the page over.
  }
}

/** Every community's last known slice, each marked with how fresh it is. */
export function slices(viewer: string): Slice[] {
  return Object.values(read(viewer)).map((slice) => ({ ...slice, source: "cache" as const }));
}

export function save(viewer: string, slice: Slice): void {
  const stored = read(viewer);
  stored[slice.origin] = { ...slice, items: slice.items.slice(0, PER_COMMUNITY) };
  write(viewer, stored);
}

export function forget(viewer: string, origin: string): void {
  const stored = read(viewer);
  delete stored[origin];
  write(viewer, stored);
}

/**
 * A live slice always wins over the cached copy of the same community; otherwise
 * the newest gather wins, so a CLI refresh does not lose to a stale cache entry.
 */
export function merge(slices: Slice[]): Slice[] {
  const byOrigin = new Map<string, Slice>();
  const rank = { session: 2, cli: 1, cache: 0 } as const;
  for (const slice of slices) {
    const existing = byOrigin.get(slice.origin);
    if (!existing || rank[slice.source] > rank[existing.source] || (rank[slice.source] === rank[existing.source] && slice.at > existing.at)) {
      byOrigin.set(slice.origin, slice);
    }
  }
  return [...byOrigin.values()];
}

export function flatten(slices: Slice[]): Item[] {
  return slices.flatMap((slice) => slice.items).sort((a, b) => b.at - a.at);
}
