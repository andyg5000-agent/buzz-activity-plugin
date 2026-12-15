// Built from src/ by build.mjs. Edit the TypeScript, then run npm run build.

// src/types.ts
function rootOf(event) {
  const marked = event.tags.find((tag) => tag[0] === "e" && tag[3] === "root")?.[1];
  return marked ?? event.tags.find((tag) => tag[0] === "e" && tag[1])?.[1] ?? event.id;
}
function channelOf(event) {
  return event.tags.find((tag) => tag[0] === "h")?.[1];
}
function plain(text) {
  return text.replace(/```[\s\S]*?```/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/nostr:\S+/g, "").replace(/[*_~`>]+/g, "").replace(/^#+\s*/gm, "").replace(/\s+/g, " ").trim();
}
function hostOf(origin) {
  return origin.replace(/^[a-z]+:\/\//, "").replace(/\/$/, "");
}
function originOf(relayUrl) {
  return `https://${hostOf(relayUrl)}`;
}

// src/cli.ts
async function run(host, id, args) {
  let stdout = "";
  let stderr = "";
  const process = await host.spawn(id, {
    args,
    onStdout: (data) => {
      stdout += data;
    },
    onStderr: (data) => {
      stderr = (stderr + data).slice(-2e3);
    }
  });
  await process.end("");
  return { code: await process.exited, stdout, stderr };
}
function parse(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}
function reason(result) {
  const parsed = parse(result.stderr);
  const message = parsed?.message;
  if (typeof message === "string") return message;
  return result.stderr.trim() || `buzz exited ${result.code}`;
}
function isUnpaired(result) {
  return result.code === 3 && /no credentials for/.test(result.stderr);
}
async function pair(host, relayUrl) {
  const result = await run(host, "buzz", ["auth", "desktop", "pair", "--relay", relayUrl]);
  if (result.code === 0) return { ok: true, message: "paired" };
  return { ok: false, message: reason(result) };
}
async function paired(host) {
  const result = await run(host, "buzz", ["auth", "desktop", "list"]);
  const rows = parse(result.stdout);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => Array.isArray(row?.relays) ? row.relays : row?.relay ? [row.relay] : []);
}
async function collect(host, relayUrl, origin, viewer, limit = 80) {
  const feed = await run(host, "buzz", [
    "--relay",
    relayUrl,
    "feed",
    "get",
    "--limit",
    String(limit),
    "--types",
    "mentions,needs_action,activity"
  ]);
  if (feed.code !== 0) return { error: reason(feed), unpaired: isUnpaired(feed) };
  const events = parse(feed.stdout);
  if (!Array.isArray(events)) return { error: "buzz feed get returned no JSON", unpaired: false };
  const channels = /* @__PURE__ */ new Map();
  const list = await run(host, "buzz", ["--format", "compact", "--relay", relayUrl, "channels", "list", "--limit", "200"]);
  for (const row of parse(list.stdout) ?? []) {
    if (row?.channel_id && row?.name) channels.set(row.channel_id, row.name);
  }
  const byRoot = /* @__PURE__ */ new Map();
  for (const event of events) {
    const channelId = channelOf(event);
    if (!channelId) continue;
    const rootId = event.thread_root ?? event.reply_to ?? event.id;
    const key = `${channelId}:${rootId}`;
    const mentioned = event.tags.some((tag) => tag[0] === "p" && tag[1] === viewer);
    const existing = byRoot.get(key);
    if (existing) {
      existing.mentioned ||= mentioned;
      existing.mine ||= event.pubkey === viewer;
      existing.unread += 1;
      if (event.created_at > existing.at) {
        existing.at = event.created_at;
        existing.messageId = event.id;
      }
      continue;
    }
    byRoot.set(key, {
      origin,
      channelId,
      channelName: channels.get(channelId) ?? channelId.slice(0, 8),
      rootId,
      messageId: event.id,
      preview: plain(event.content) || rootId.slice(0, 8),
      author: `${event.pubkey.slice(0, 8)}\u2026`,
      at: event.created_at,
      unread: 1,
      mentioned,
      mine: event.pubkey === viewer
    });
  }
  return { items: [...byRoot.values()].sort((a, b) => b.at - a.at) };
}

// src/communities.ts
async function joined(viewer) {
  const invoke = globalThis.window?.__TAURI_INTERNALS__?.invoke;
  if (typeof invoke !== "function") return [];
  const rows = await invoke("legacy_communities", {});
  if (!Array.isArray(rows)) return [];
  const mine = rows.filter(
    (row) => typeof row?.relayUrl === "string" && (!row.pubkey || row.pubkey === viewer)
  );
  return mine.map((row) => ({
    origin: originOf(row.relayUrl),
    relayUrl: row.relayUrl,
    name: cachedName(row.relayUrl, viewer) ?? hostOf(row.relayUrl)
  }));
}
function cachedName(relayUrl, viewer) {
  for (const origin of [originOf(relayUrl), relayUrl]) {
    try {
      const name = localStorage.getItem(`buzz-community-name.v1:${JSON.stringify([origin, viewer])}`);
      if (name) return name;
    } catch {
    }
  }
  return null;
}
function visited(viewer) {
  const found = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i) ?? "";
      if (!key.startsWith("buzz-view.v1:")) continue;
      let scope;
      try {
        scope = JSON.parse(key.slice("buzz-view.v1:".length));
      } catch {
        continue;
      }
      if (!Array.isArray(scope) || typeof scope[0] !== "string") continue;
      const stored = scope[0];
      if (!stored.startsWith("https://") || !stored.endsWith(`:${viewer}`)) continue;
      const bare = stored.slice(0, stored.lastIndexOf(":"));
      if (found.some((c) => c.origin === bare)) continue;
      found.push({
        origin: bare,
        relayUrl: `wss://${hostOf(bare)}`,
        name: cachedName(bare, viewer) ?? hostOf(bare)
      });
    }
  } catch {
  }
  return found;
}
async function listCommunities(viewer, active) {
  const byOrigin = /* @__PURE__ */ new Map();
  for (const community of [...await joined(viewer).catch(() => []), ...visited(viewer)]) {
    const existing = byOrigin.get(community.origin);
    if (!existing || existing.name === hostOf(existing.origin) && community.name !== hostOf(community.origin)) {
      byOrigin.set(community.origin, community);
    }
  }
  if (active && !byOrigin.has(active)) {
    byOrigin.set(active, { origin: active, relayUrl: `wss://${hostOf(active)}`, name: hostOf(active) });
  }
  return [...byOrigin.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// src/session.ts
var KIND_MESSAGE = 9;
var READ_LIMIT = 300;
var MINE_WINDOW_SECONDS = 21 * 24 * 60 * 60;
function channelNames(session) {
  const names = /* @__PURE__ */ new Map();
  try {
    session.channels.ensureList();
    for (const channel of session.channels.list().channels ?? []) {
      if (channel?.id && channel?.name && !channel.huddle && channel.channelType !== "system") {
        names.set(channel.id, channel.name);
      }
    }
  } catch {
  }
  return names;
}
async function authorNames(session, pubkeys) {
  const unique = [...new Set(pubkeys)].filter(Boolean);
  if (unique.length) await session.profiles.ensure(unique).catch(() => void 0);
  const snapshot = session.profiles.snapshot();
  const names = /* @__PURE__ */ new Map();
  for (const pubkey of unique) names.set(pubkey, snapshot.get(pubkey)?.name || `${pubkey.slice(0, 8)}\u2026`);
  return names;
}
function fromInbox(session) {
  try {
    session.unread?.ensure?.();
    return session.unread?.inbox?.()?.items ?? [];
  } catch {
    return [];
  }
}
async function fromMyMessages(session, viewer, since) {
  try {
    return await session.read([{ kinds: [KIND_MESSAGE], authors: [viewer], since, limit: READ_LIMIT }]);
  } catch {
    return [];
  }
}
async function rootsById(session, ids) {
  const unique = [...new Set(ids)].filter(Boolean);
  const found = /* @__PURE__ */ new Map();
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50);
    try {
      for (const event of await session.read([{ ids: batch, limit: batch.length }])) found.set(event.id, event);
    } catch {
    }
  }
  return found;
}
async function collect2(session, origin, viewer) {
  const now = Math.floor(Date.now() / 1e3);
  const channels = channelNames(session);
  const inbox = fromInbox(session);
  const mine = await fromMyMessages(session, viewer, now - MINE_WINDOW_SECONDS);
  const byRoot = /* @__PURE__ */ new Map();
  const wantRoots = [];
  for (const entry of inbox) {
    const channelId = entry.channelId;
    const messageId = entry.latestMessageId ?? entry.messageId;
    if (!channelId || !messageId) continue;
    const rootId = entry.id?.startsWith(`${channelId}:`) ? entry.id.slice(channelId.length + 1) : messageId;
    wantRoots.push(rootId);
    byRoot.set(`${channelId}:${rootId}`, {
      origin,
      channelId,
      channelName: channels.get(channelId) ?? channelId.slice(0, 8),
      rootId,
      messageId,
      preview: plain(entry.preview ?? ""),
      author: entry.authorId ?? "",
      at: entry.createdAt ?? 0,
      unread: entry.messageIds?.length ?? 1,
      mentioned: !!entry.mentioned,
      mine: false
    });
  }
  for (const event of mine) {
    const channelId = channelOf(event);
    if (!channelId) continue;
    const rootId = rootOf(event);
    const key = `${channelId}:${rootId}`;
    const existing = byRoot.get(key);
    if (existing) {
      existing.mine = true;
      if (event.created_at > existing.at) existing.at = event.created_at;
      continue;
    }
    wantRoots.push(rootId);
    byRoot.set(key, {
      origin,
      channelId,
      channelName: channels.get(channelId) ?? channelId.slice(0, 8),
      rootId,
      messageId: event.id,
      preview: plain(event.content),
      author: viewer,
      at: event.created_at,
      unread: 0,
      mentioned: false,
      mine: true
    });
  }
  const roots = await rootsById(session, wantRoots);
  const names = await authorNames(session, [...byRoot.values()].map((item) => item.author));
  const items = [...byRoot.values()].map((item) => {
    const root = roots.get(item.rootId);
    const subject = root ? plain(root.content) : "";
    return {
      ...item,
      preview: subject || item.preview || item.rootId.slice(0, 8),
      author: names.get(item.author) ?? item.author
    };
  });
  return items.sort((a, b) => b.at - a.at);
}

// src/store.ts
var KEY = "blueoi.buzz-activity.v1";
var PER_COMMUNITY = 60;
function read(viewer) {
  try {
    const raw = localStorage.getItem(`${KEY}:${viewer}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function write(viewer, value) {
  try {
    localStorage.setItem(`${KEY}:${viewer}`, JSON.stringify(value));
  } catch {
  }
}
function slices(viewer) {
  return Object.values(read(viewer)).map((slice) => ({ ...slice, source: "cache" }));
}
function save(viewer, slice) {
  const stored = read(viewer);
  stored[slice.origin] = { ...slice, items: slice.items.slice(0, PER_COMMUNITY) };
  write(viewer, stored);
}
function forget(viewer, origin) {
  const stored = read(viewer);
  delete stored[origin];
  write(viewer, stored);
}
function merge(slices2) {
  const byOrigin = /* @__PURE__ */ new Map();
  const rank = { session: 2, cli: 1, cache: 0 };
  for (const slice of slices2) {
    const existing = byOrigin.get(slice.origin);
    if (!existing || rank[slice.source] > rank[existing.source] || rank[slice.source] === rank[existing.source] && slice.at > existing.at) {
      byOrigin.set(slice.origin, slice);
    }
  }
  return [...byOrigin.values()];
}
function flatten(slices2) {
  return slices2.flatMap((slice) => slice.items).sort((a, b) => b.at - a.at);
}

// src/controller.ts
var REFRESH_MS = 6e4;
var EMPTY = {
  viewer: null,
  activeOrigin: null,
  communities: [],
  slices: [],
  items: [],
  paired: [],
  busy: [],
  loading: true,
  error: null
};
var Controller = class {
  constructor(deps) {
    this.deps = deps;
  }
  state = EMPTY;
  listeners = /* @__PURE__ */ new Set();
  lastGather = 0;
  gathering = false;
  subscribe = (listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.state;
  set(patch) {
    this.state = { ...this.state, ...patch };
    if (patch.slices) this.state.items = flatten(patch.slices);
    for (const listener of this.listeners) listener();
  }
  /** Called on every relay snapshot change; cheap unless the scope actually moved. */
  onConnectionChanged() {
    const connection = this.deps.connection();
    if (connection.status !== "ready" || !connection.viewer) return;
    if (connection.origin !== this.state.activeOrigin) this.lastGather = 0;
    void this.refresh(false);
  }
  async refresh(force) {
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
      const restored = slices(viewer);
      this.set({ viewer, activeOrigin: origin, communities, slices: merge(restored), loading: true, error: null });
      const live = {
        origin,
        at: Math.floor(Date.now() / 1e3),
        source: "session",
        items: await collect2(connection.session, origin, viewer)
      };
      save(viewer, live);
      this.lastGather = Date.now();
      this.set({ slices: merge([live, ...restored]), loading: false });
      const pairings = await paired(this.deps.host).catch(() => []);
      this.set({ paired: pairings });
      for (const community of communities) {
        if (community.origin === origin) continue;
        if (!pairings.some((relay) => relay === community.relayUrl)) continue;
        await this.refreshViaCli(community, viewer);
      }
    } catch (error) {
      this.set({ loading: false, error: String(error?.message ?? error) });
    } finally {
      this.gathering = false;
    }
  }
  /** Pull one community through the paired CLI and fold it into the index. */
  async refreshViaCli(community, viewer) {
    this.set({ busy: [...this.state.busy, community.origin] });
    try {
      const result = await collect(this.deps.host, community.relayUrl, community.origin, viewer);
      const at = Math.floor(Date.now() / 1e3);
      const slice = "items" in result ? { origin: community.origin, at, source: "cli", items: result.items } : { origin: community.origin, at, source: "cli", items: [], error: result.error };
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
  async connect(community) {
    const viewer = this.state.viewer;
    if (!viewer) return "No viewer yet.";
    this.set({ busy: [...this.state.busy, community.origin] });
    try {
      const outcome = await pair(this.deps.host, community.relayUrl);
      if (!outcome.ok) return outcome.message;
      this.set({ paired: [...this.state.paired, community.relayUrl] });
    } finally {
      this.set({ busy: this.state.busy.filter((origin) => origin !== community.origin) });
    }
    await this.refreshViaCli(community, viewer);
    return "";
  }
  drop(origin) {
    if (!this.state.viewer) return;
    forget(this.state.viewer, origin);
    this.set({ slices: this.state.slices.filter((slice) => slice.origin !== origin) });
  }
};

// src/ui.ts
var FILTERS = [
  { id: "all", label: "All" },
  { id: "mine", label: "Working on" },
  { id: "mentions", label: "Mentions" },
  { id: "unread", label: "Unread" }
];
var VIEW_KEY = "blueoi.buzz-activity.view";
var CSS = `
.ba-root{display:flex;flex-direction:column;height:100%;min-height:0}
.ba-bar{display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;padding:var(--space-2) var(--space-panel-inset)}
.ba-spacer{flex:1}
.ba-chip{display:inline-flex;align-items:center;gap:var(--space-1);padding:var(--space-1) var(--space-3);border:1px solid var(--border-standard);border-radius:var(--radius-pill);background:var(--surface-inset);cursor:pointer;font:inherit;color:inherit}
.ba-chip[data-active]{border-color:var(--affordance-accent-prominent);background:var(--surface-control-selected)}
.ba-chip[disabled]{opacity:.5;cursor:default}
.ba-list{flex:1;min-height:0;overflow:auto;padding:0 var(--space-panel-inset) var(--space-4)}
.ba-row{display:flex;gap:var(--space-3);align-items:flex-start;width:100%;text-align:left;padding:var(--space-3);border:0;border-bottom:1px solid var(--border-subtle);background:none;color:inherit;font:inherit;cursor:pointer}
.ba-row:hover{background:var(--surface-inset)}
.ba-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:var(--space-1)}
.ba-row-top{display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap}
.ba-subject{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ba-dot{width:.5rem;height:.5rem;border-radius:50%;flex:none;background:var(--affordance-accent-prominent)}
.ba-badge{padding:0 var(--space-2);border-radius:var(--radius-pill);background:var(--surface-inset);border:1px solid var(--border-subtle)}
.ba-badge[data-tone=mention]{border-color:var(--affordance-accent-prominent);color:var(--affordance-accent-prominent)}
.ba-empty{padding:var(--space-6) var(--space-panel-inset);text-align:center}
.ba-sources{display:flex;flex-direction:column;gap:var(--space-2);padding:var(--space-3) var(--space-panel-inset);border-bottom:1px solid var(--border-subtle)}
.ba-source{display:flex;align-items:center;gap:var(--space-3);flex-wrap:wrap}
.ba-source-name{min-width:12rem}
.ba-error{color:var(--text-danger)}
`;
function ago(seconds) {
  const delta = Math.max(0, Math.floor(Date.now() / 1e3) - seconds);
  if (delta < 60) return "now";
  if (delta < 3600) return `${Math.floor(delta / 60)}m`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h`;
  return `${Math.floor(delta / 86400)}d`;
}
function matches(item, filter) {
  if (filter === "mine") return item.mine;
  if (filter === "mentions") return item.mentioned;
  if (filter === "unread") return item.unread > 0;
  return true;
}
function createUi(deps) {
  const { React, controller, relayService, navigation } = deps;
  const h = React.createElement;
  const { Fragment, useEffect, useMemo, useState, useSyncExternalStore } = React;
  const loadView = () => {
    try {
      const raw = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}");
      return {
        filter: FILTERS.some((f) => f.id === raw.filter) ? raw.filter : "all",
        origin: typeof raw.origin === "string" ? raw.origin : null,
        sources: !!raw.sources
      };
    } catch {
      return { filter: "all", origin: null, sources: false };
    }
  };
  const saveView = (value) => {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(value));
    } catch {
    }
  };
  const useActivity = () => useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const useConnection = () => useSyncExternalStore(relayService.subscribe, relayService.snapshot, relayService.snapshot);
  const Row = ({ item, community }) => {
    const open = () => {
      const viewer = controller.snapshot().viewer;
      if (!viewer) return;
      void navigation.open({
        version: 1,
        kind: "conversation",
        scope: { communityOrigin: item.origin, viewer },
        channelId: item.channelId,
        threadRootId: item.rootId,
        messageId: item.messageId
      });
    };
    return h(
      "button",
      { type: "button", className: "ba-row", onClick: open },
      item.unread > 0 ? h("span", { className: "ba-dot", "aria-hidden": true }) : h("span", { style: { width: ".5rem", flex: "none" } }),
      h(
        "div",
        { className: "ba-row-main" },
        h(
          "div",
          { className: "ba-row-top text-caption text-subtle" },
          h("span", null, community?.name ?? hostOf(item.origin)),
          h("span", null, "\xB7"),
          h("span", null, `#${item.channelName}`),
          item.mentioned ? h("span", { className: "ba-badge", "data-tone": "mention" }, "mention") : null,
          item.mine ? h("span", { className: "ba-badge" }, "yours") : null,
          item.unread > 1 ? h("span", { className: "ba-badge" }, `${item.unread} new`) : null
        ),
        h("div", { className: "ba-subject" }, item.preview),
        h("div", { className: "text-caption text-subtle" }, `${item.author} \xB7 ${ago(item.at)}`)
      )
    );
  };
  const Sources = ({ state }) => h(
    "div",
    { className: "ba-sources" },
    state.communities.map((community) => {
      const slice = state.slices.find((entry) => entry.origin === community.origin);
      const busy = state.busy.includes(community.origin);
      const isActive = community.origin === state.activeOrigin;
      const isPaired = state.paired.includes(community.relayUrl);
      const how = isActive ? "live (active community)" : isPaired ? "live (paired CLI)" : slice ? `cached ${ago(slice.at)} ago` : "not seen yet";
      return h(
        "div",
        { className: "ba-source", key: community.origin },
        h("span", { className: "ba-source-name" }, community.name),
        h("span", { className: "text-caption text-subtle" }, how),
        slice?.error ? h("span", { className: "text-caption ba-error" }, slice.error) : null,
        h("span", { className: "ba-spacer" }),
        !isActive && !isPaired ? h(
          "button",
          {
            type: "button",
            className: "ba-chip",
            disabled: busy,
            onClick: () => void controller.connect(community),
            title: "Asks Buzz to let the bundled CLI read this community as you. Approve the prompt in Buzz."
          },
          busy ? "Waiting for approval\u2026" : "Make live"
        ) : null,
        slice && !isActive ? h("button", { type: "button", className: "ba-chip", onClick: () => controller.drop(community.origin) }, "Clear") : null
      );
    })
  );
  const Page = () => {
    const state = useActivity();
    const connection = useConnection();
    const [view, setView] = useState(loadView);
    useEffect(() => {
      controller.onConnectionChanged();
    }, [connection.scope, connection.generation, connection.status]);
    useEffect(() => {
      const timer = setInterval(() => void controller.refresh(false), 6e4);
      return () => clearInterval(timer);
    }, []);
    const update = (patch) => {
      const next = { ...view, ...patch };
      setView(next);
      saveView(next);
    };
    const byOrigin = useMemo(
      () => new Map(state.communities.map((community) => [community.origin, community])),
      [state.communities]
    );
    const shown = useMemo(
      () => state.items.filter(
        (item) => matches(item, view.filter) && (!view.origin || item.origin === view.origin)
      ),
      [state.items, view.filter, view.origin]
    );
    return h(
      "div",
      { className: "ba-root" },
      h("style", null, CSS),
      h(
        "div",
        { className: "ba-bar" },
        FILTERS.map(
          (filter) => h(
            "button",
            {
              type: "button",
              key: filter.id,
              className: "ba-chip",
              "data-active": view.filter === filter.id ? "" : void 0,
              onClick: () => update({ filter: filter.id })
            },
            filter.label
          )
        ),
        h("span", { className: "ba-spacer" }),
        h(
          "select",
          {
            className: "ba-chip",
            value: view.origin ?? "",
            onChange: (event) => update({ origin: event.target.value || null })
          },
          h("option", { value: "" }, "Every community"),
          state.communities.map(
            (community) => h("option", { key: community.origin, value: community.origin }, community.name)
          )
        ),
        h(
          "button",
          { type: "button", className: "ba-chip", onClick: () => update({ sources: !view.sources }) },
          view.sources ? "Hide sources" : "Sources"
        ),
        h(
          "button",
          { type: "button", className: "ba-chip", disabled: state.loading, onClick: () => void controller.refresh(true) },
          state.loading ? "Refreshing\u2026" : "Refresh"
        )
      ),
      view.sources ? h(Sources, { state }) : null,
      state.error ? h("div", { className: "ba-empty ba-error" }, state.error) : null,
      h(
        "div",
        { className: "ba-list" },
        shown.length === 0 && !state.loading ? h(
          "div",
          { className: "ba-empty text-subtle" },
          "Nothing here yet. Open a community once and it joins the index, or use Sources to make it live."
        ) : shown.map(
          (item) => h(Row, { key: `${item.origin}:${item.channelId}:${item.rootId}`, item, community: byOrigin.get(item.origin) })
        )
      )
    );
  };
  void Fragment;
  return { Page };
}

// src/index.ts
var inject = ["react", "pages", "relay", "navigation", "host"];
function apply(ctx) {
  const connection = () => {
    const snapshot = ctx.relay.snapshot();
    return {
      status: snapshot?.status,
      session: snapshot?.session,
      origin: snapshot?.origin,
      viewer: snapshot?.viewer,
      scope: snapshot?.scope,
      generation: snapshot?.generation
    };
  };
  const controller = new Controller({ host: ctx.host, connection });
  ctx.effect(() => ctx.relay.subscribe(() => controller.onConnectionChanged()), "buzz-activity relay sync");
  const { Page } = createUi({
    React: ctx.react,
    controller,
    relayService: ctx.relay,
    navigation: ctx.navigation
  });
  ctx.pages.register({ id: "main", title: "Index", primary: true, layout: "workspace", component: Page });
  if (false) {
    setTimeout(() => void dumpState(ctx, controller).catch(() => void 0), 2e4);
  }
}
export {
  apply,
  inject
};
