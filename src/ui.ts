import type { Controller, Connection, State } from "./controller";
import { hostOf, type Community, type Item } from "./types";

export type Filter = "all" | "mine" | "mentions" | "unread";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "mine", label: "Working on" },
  { id: "mentions", label: "Mentions" },
  { id: "unread", label: "Unread" },
];

const VIEW_KEY = "blueoi.buzz-activity.view";

const CSS = `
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

function ago(seconds: number): string {
  const delta = Math.max(0, Math.floor(Date.now() / 1000) - seconds);
  if (delta < 60) return "now";
  if (delta < 3600) return `${Math.floor(delta / 60)}m`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h`;
  return `${Math.floor(delta / 86400)}d`;
}

function matches(item: Item, filter: Filter): boolean {
  if (filter === "mine") return item.mine;
  if (filter === "mentions") return item.mentioned;
  if (filter === "unread") return item.unread > 0;
  return true;
}

export interface UiDeps {
  React: any;
  controller: Controller;
  relayService: { subscribe(listener: () => void): () => void; snapshot(): Connection };
  navigation: { open(target: unknown): Promise<{ status: string } | undefined> };
}

export function createUi(deps: UiDeps) {
  const { React, controller, relayService, navigation } = deps;
  const h = React.createElement;
  const { Fragment, useEffect, useMemo, useState, useSyncExternalStore } = React;

  const loadView = (): { filter: Filter; origin: string | null; sources: boolean } => {
    try {
      const raw = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}");
      return {
        filter: FILTERS.some((f) => f.id === raw.filter) ? raw.filter : "all",
        origin: typeof raw.origin === "string" ? raw.origin : null,
        sources: !!raw.sources,
      };
    } catch {
      return { filter: "all", origin: null, sources: false };
    }
  };

  const saveView = (value: { filter: Filter; origin: string | null; sources: boolean }) => {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(value));
    } catch {
      // view preference is not worth failing over
    }
  };

  const useActivity = (): State =>
    useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const useConnection = (): Connection =>
    useSyncExternalStore(relayService.subscribe, relayService.snapshot, relayService.snapshot);

  const Row = ({ item, community }: { item: Item; community: Community | undefined }) => {
    const open = () => {
      const viewer = controller.snapshot().viewer;
      if (!viewer) return;
      void navigation.open({
        version: 1,
        kind: "conversation",
        scope: { communityOrigin: item.origin, viewer },
        channelId: item.channelId,
        threadRootId: item.rootId,
        messageId: item.messageId,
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
          h("span", null, "·"),
          h("span", null, `#${item.channelName}`),
          item.mentioned ? h("span", { className: "ba-badge", "data-tone": "mention" }, "mention") : null,
          item.mine ? h("span", { className: "ba-badge" }, "yours") : null,
          item.unread > 1 ? h("span", { className: "ba-badge" }, `${item.unread} new`) : null,
        ),
        h("div", { className: "ba-subject" }, item.preview),
        h("div", { className: "text-caption text-subtle" }, `${item.author} · ${ago(item.at)}`),
      ),
    );
  };

  const Sources = ({ state }: { state: State }) =>
    h(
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
          !isActive && !isPaired
            ? h(
                "button",
                {
                  type: "button",
                  className: "ba-chip",
                  disabled: busy,
                  onClick: () => void controller.connect(community),
                  title: "Asks Buzz to let the bundled CLI read this community as you. Approve the prompt in Buzz.",
                },
                busy ? "Waiting for approval…" : "Make live",
              )
            : null,
          slice && !isActive
            ? h("button", { type: "button", className: "ba-chip", onClick: () => controller.drop(community.origin) }, "Clear")
            : null,
        );
      }),
    );

  const Page = () => {
    const state = useActivity();
    const connection = useConnection();
    const [view, setView] = useState(loadView);

    useEffect(() => {
      controller.onConnectionChanged();
    }, [connection.scope, connection.generation, connection.status]);

    useEffect(() => {
      const timer = setInterval(() => void controller.refresh(false), 60_000);
      return () => clearInterval(timer);
    }, []);

    const update = (patch: Partial<typeof view>) => {
      const next = { ...view, ...patch };
      setView(next);
      saveView(next);
    };

    const byOrigin = useMemo(
      () => new Map(state.communities.map((community) => [community.origin, community])),
      [state.communities],
    );

    const shown: Item[] = useMemo(
      () =>
        state.items.filter(
          (item) => matches(item, view.filter) && (!view.origin || item.origin === view.origin),
        ),
      [state.items, view.filter, view.origin],
    );

    return h(
      "div",
      { className: "ba-root" },
      h("style", null, CSS),
      h(
        "div",
        { className: "ba-bar" },
        FILTERS.map((filter) =>
          h(
            "button",
            {
              type: "button",
              key: filter.id,
              className: "ba-chip",
              "data-active": view.filter === filter.id ? "" : undefined,
              onClick: () => update({ filter: filter.id }),
            },
            filter.label,
          ),
        ),
        h("span", { className: "ba-spacer" }),
        h(
          "select",
          {
            className: "ba-chip",
            value: view.origin ?? "",
            onChange: (event: any) => update({ origin: event.target.value || null }),
          },
          h("option", { value: "" }, "Every community"),
          state.communities.map((community) =>
            h("option", { key: community.origin, value: community.origin }, community.name),
          ),
        ),
        h(
          "button",
          { type: "button", className: "ba-chip", onClick: () => update({ sources: !view.sources }) },
          view.sources ? "Hide sources" : "Sources",
        ),
        h(
          "button",
          { type: "button", className: "ba-chip", disabled: state.loading, onClick: () => void controller.refresh(true) },
          state.loading ? "Refreshing…" : "Refresh",
        ),
      ),
      view.sources ? h(Sources, { state }) : null,
      state.error ? h("div", { className: "ba-empty ba-error" }, state.error) : null,
      h(
        "div",
        { className: "ba-list" },
        shown.length === 0 && !state.loading
          ? h(
              "div",
              { className: "ba-empty text-subtle" },
              "Nothing here yet. Open a community once and it joins the index, or use Sources to make it live.",
            )
          : shown.map((item) =>
              h(Row, { key: `${item.origin}:${item.channelId}:${item.rootId}`, item, community: byOrigin.get(item.origin) }),
            ),
      ),
    );
  };

  void Fragment;
  return { Page };
}
