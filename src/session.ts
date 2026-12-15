import { channelOf, plain, rootOf, type Event, type Item } from "./types";

const KIND_MESSAGE = 9;
/** `session.read` caps a single filter well below this; keep requests modest. */
const READ_LIMIT = 300;
/** How far back "things I'm working on" looks. */
const MINE_WINDOW_SECONDS = 21 * 24 * 60 * 60;

interface InboxItem {
  /** `<channelId>:<rootId>` — the only place the inbox states the thread root. */
  id?: string;
  channelId?: string;
  messageId?: string;
  latestMessageId?: string;
  authorId?: string;
  createdAt?: number;
  preview?: string;
  mentioned?: boolean;
  messageIds?: string[];
}

export interface Session {
  read(filters: unknown[], options?: { signal?: AbortSignal }): Promise<Event[]>;
  channels: {
    ensureList(): void;
    list(): { status: string; channels: any[] };
    subscribeList(listener: () => void): () => void;
  };
  profiles: {
    snapshot(): Map<string, { name?: string }>;
    ensure(pubkeys: string[], priority?: string): Promise<unknown>;
  };
  unread?: {
    ensure?(): void;
    refresh?(): Promise<unknown> | unknown;
    inbox?(): { freshness?: string; items?: InboxItem[] } | undefined;
  };
}

function channelNames(session: Session): Map<string, string> {
  const names = new Map<string, string>();
  try {
    session.channels.ensureList();
    for (const channel of session.channels.list().channels ?? []) {
      if (channel?.id && channel?.name && !channel.huddle && channel.channelType !== "system") {
        names.set(channel.id, channel.name);
      }
    }
  } catch {
    // An unready channel list just means rows fall back to the channel id.
  }
  return names;
}

async function authorNames(session: Session, pubkeys: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(pubkeys)].filter(Boolean);
  if (unique.length) await session.profiles.ensure(unique).catch(() => undefined);
  const snapshot = session.profiles.snapshot();
  const names = new Map<string, string>();
  for (const pubkey of unique) names.set(pubkey, snapshot.get(pubkey)?.name || `${pubkey.slice(0, 8)}…`);
  return names;
}

/** Unread activity the app has already decided is worth your attention. */
function fromInbox(session: Session): InboxItem[] {
  try {
    session.unread?.ensure?.();
    return session.unread?.inbox?.()?.items ?? [];
  } catch {
    return [];
  }
}

/**
 * Threads the viewer has written in recently. This is the "things I'm working on"
 * half: unread alone misses every thread you are driving and have already read.
 */
async function fromMyMessages(session: Session, viewer: string, since: number): Promise<Event[]> {
  try {
    return await session.read([{ kinds: [KIND_MESSAGE], authors: [viewer], since, limit: READ_LIMIT }]);
  } catch {
    return [];
  }
}

/** Root messages carry the thread's subject; replies alone leave rows unlabelled. */
async function rootsById(session: Session, ids: string[]): Promise<Map<string, Event>> {
  const unique = [...new Set(ids)].filter(Boolean);
  const found = new Map<string, Event>();
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50);
    try {
      for (const event of await session.read([{ ids: batch, limit: batch.length }])) found.set(event.id, event);
    } catch {
      // A failed batch only costs those rows their subject line.
    }
  }
  return found;
}

export async function collect(session: Session, origin: string, viewer: string): Promise<Item[]> {
  const now = Math.floor(Date.now() / 1000);
  const channels = channelNames(session);
  const inbox = fromInbox(session);
  const mine = await fromMyMessages(session, viewer, now - MINE_WINDOW_SECONDS);

  const byRoot = new Map<string, Item>();
  const wantRoots: string[] = [];

  for (const entry of inbox) {
    const channelId = entry.channelId;
    const messageId = entry.latestMessageId ?? entry.messageId;
    if (!channelId || !messageId) continue;
    // Without the root from `id`, a thread shows up twice: once from the inbox
    // and once from the viewer's own messages in the same thread.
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
      mine: false,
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
      mine: true,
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
      author: names.get(item.author) ?? item.author,
    };
  });
  return items.sort((a, b) => b.at - a.at);
}
