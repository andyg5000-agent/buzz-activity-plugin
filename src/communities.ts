import { hostOf, originOf, type Community } from "./types";

/**
 * The injected relay service only ever exposes the active community, so the list
 * of joined communities comes from the app's own `legacy_communities` command.
 * It is the one community-wide call the plugin ACL allows.
 */
async function joined(viewer: string): Promise<Community[]> {
  const invoke = (globalThis as any).window?.__TAURI_INTERNALS__?.invoke;
  if (typeof invoke !== "function") return [];
  const rows: unknown = await invoke("legacy_communities", {});
  if (!Array.isArray(rows)) return [];
  const mine = rows.filter(
    (row: any) => typeof row?.relayUrl === "string" && (!row.pubkey || row.pubkey === viewer),
  );
  return mine.map((row: any) => ({
    origin: originOf(row.relayUrl),
    relayUrl: row.relayUrl,
    name: cachedName(row.relayUrl, viewer) ?? hostOf(row.relayUrl),
  }));
}

/** Buzz caches each community's display name under a key keyed by origin + viewer. */
function cachedName(relayUrl: string, viewer: string): string | null {
  for (const origin of [originOf(relayUrl), relayUrl]) {
    try {
      const name = localStorage.getItem(`buzz-community-name.v1:${JSON.stringify([origin, viewer])}`);
      if (name) return name;
    } catch {
      // localStorage can be unavailable; the host falls back to the hostname
    }
  }
  return null;
}

/**
 * Communities the viewer has actually opened in this install. `legacy_communities`
 * misses federated ones, so navigation history fills the gap.
 */
function visited(viewer: string): Community[] {
  const found: Community[] = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i) ?? "";
      if (!key.startsWith("buzz-view.v1:")) continue;
      let scope: unknown;
      try {
        scope = JSON.parse(key.slice("buzz-view.v1:".length));
      } catch {
        continue;
      }
      if (!Array.isArray(scope) || typeof scope[0] !== "string") continue;
      // These keys hold the scope string — `https://host:<viewer>` — not a bare origin.
      const stored = scope[0];
      if (!stored.startsWith("https://") || !stored.endsWith(`:${viewer}`)) continue;
      const bare = stored.slice(0, stored.lastIndexOf(":"));
      if (found.some((c) => c.origin === bare)) continue;
      found.push({
        origin: bare,
        relayUrl: `wss://${hostOf(bare)}`,
        name: cachedName(bare, viewer) ?? hostOf(bare),
      });
    }
  } catch {
    // ignore
  }
  return found;
}

export async function listCommunities(viewer: string, active?: string): Promise<Community[]> {
  const byOrigin = new Map<string, Community>();
  for (const community of [...(await joined(viewer).catch(() => [])), ...visited(viewer)]) {
    const existing = byOrigin.get(community.origin);
    // Prefer whichever entry resolved a real name over a bare hostname.
    if (!existing || (existing.name === hostOf(existing.origin) && community.name !== hostOf(community.origin))) {
      byOrigin.set(community.origin, community);
    }
  }
  if (active && !byOrigin.has(active)) {
    byOrigin.set(active, { origin: active, relayUrl: `wss://${hostOf(active)}`, name: hostOf(active) });
  }
  return [...byOrigin.values()].sort((a, b) => a.name.localeCompare(b.name));
}
