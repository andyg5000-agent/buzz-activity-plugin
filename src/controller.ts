import * as cli from "./cli";
import { listCommunities } from "./communities";
import { collect as collectSession, type Session } from "./session";
import { flatten, forget, merge, save, slices as cachedSlices } from "./store";
import type { Community, Item, Slice } from "./types";

/** Re-gather the active community no more often than this. */
const REFRESH_MS = 60_000;

export interface Connection {
  status: string;
  session?: Session;
  origin?: string;
  viewer?: string;
  scope?: string;
  generation?: number;
}

export interface State {
  viewer: string | null;
  activeOrigin: string | null;
  communities: Community[];
  slices: Slice[];
  items: Item[];
  paired: string[];
  busy: string[];
  loading: boolean;
  error: string | null;
}

const EMPTY: State = {
  viewer: null,
  activeOrigin: null,
  communities: [],
  slices: [],
  items: [],
  paired: [],
  busy: [],
  loading: true,
  error: null,
};

export class Controller {
  private state: State = EMPTY;
  private listeners = new Set<() => void>();
  private lastGather = 0;
  private gathering = false;

  constructor(
    private readonly deps: {
      host: cli.Host;
      connection: () => Connection;
    },
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): State => this.state;

  private set(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    if (patch.slices) this.state.items = flatten(patch.slices);
    for (const listener of this.listeners) listener();
  }

  /** Called on every relay snapshot change; cheap unless the scope actually moved. */
  onConnectionChanged(): void {
    const connection = this.deps.connection();
    if (connection.status !== "ready" || !connection.viewer) return;
    if (connection.origin !== this.state.activeOrigin) this.lastGather = 0;
    void this.refresh(false);
  }

  async refresh(force: boolean): Promise<void> {
    const connection = this.deps.connection();
    if (connection.status !== "ready" || !connection.session || !connection.viewer || !connection.origin) {
      this.set({ loading: false, error: "Waiting for a community connection." });
      return;
    }
    if (this.gathering) return;
    if (!force && Date.now() - this.lastGather < REFRESH_MS) return;
    this.gathering = true;
    const viewer = connection.viewer;
    const origin = connection.origin;

    try {
      const communities = await listCommunities(viewer, origin);
      const restored = cachedSlices(viewer);
      this.set({ viewer, activeOrigin: origin, communities, slices: merge(restored), loading: true, error: null });

      const live: Slice = {
        origin,
        at: Math.floor(Date.now() / 1000),
        source: "session",
        items: await collectSession(connection.session, origin, viewer),
      };
      save(viewer, live);
      this.lastGather = Date.now();
      this.set({ slices: merge([live, ...restored]), loading: false });

      const pairings = await cli.paired(this.deps.host).catch(() => []);
      this.set({ paired: pairings });
      for (const community of communities) {
        if (community.origin === origin) continue;
        if (!pairings.some((relay) => relay === community.relayUrl)) continue;
        await this.refreshViaCli(community, viewer);
      }
    } catch (error) {
      this.set({ loading: false, error: String((error as Error)?.message ?? error) });
    } finally {
      this.gathering = false;
    }
  }

  /** Pull one community through the paired CLI and fold it into the index. */
  async refreshViaCli(community: Community, viewer: string): Promise<void> {
    this.set({ busy: [...this.state.busy, community.origin] });
    try {
      const result = await cli.collect(this.deps.host, community.relayUrl, community.origin, viewer);
      const at = Math.floor(Date.now() / 1000);
      const slice: Slice =
        "items" in result
          ? { origin: community.origin, at, source: "cli", items: result.items }
          : { origin: community.origin, at, source: "cli", items: [], error: result.error };
      if ("items" in result) save(viewer, slice);
      this.set({ slices: merge([slice, ...this.state.slices]) });
    } finally {
      this.set({ busy: this.state.busy.filter((origin) => origin !== community.origin) });
    }
  }

  /**
   * Hand the pairing request to the running Buzz desktop. The viewer approves it
   * in Buzz; only then can the CLI read that community as them.
   */
  async connect(community: Community): Promise<string> {
    const viewer = this.state.viewer;
    if (!viewer) return "No viewer yet.";
    this.set({ busy: [...this.state.busy, community.origin] });
    try {
      const outcome = await cli.pair(this.deps.host, community.relayUrl);
      if (!outcome.ok) return outcome.message;
      this.set({ paired: [...this.state.paired, community.relayUrl] });
    } finally {
      this.set({ busy: this.state.busy.filter((origin) => origin !== community.origin) });
    }
    await this.refreshViaCli(community, viewer);
    return "";
  }

  drop(origin: string): void {
    if (!this.state.viewer) return;
    forget(this.state.viewer, origin);
    this.set({ slices: this.state.slices.filter((slice) => slice.origin !== origin) });
  }
}
