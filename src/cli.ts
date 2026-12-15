import { channelOf, plain, type Event, type Item } from "./types";

export interface HostProcess {
  end(data?: string): Promise<void>;
  kill(): Promise<void>;
  exited: Promise<number | null>;
}

export interface Host {
  spawn(
    id: string,
    options?: { args?: string[]; onStdout?: (data: string) => void; onStderr?: (data: string) => void },
  ): Promise<HostProcess>;
}

interface FeedEvent extends Event {
  reply_to?: string;
  thread_root?: string;
}

export interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

async function run(host: Host, id: string, args: string[]): Promise<Run> {
  let stdout = "";
  let stderr = "";
  const process = await host.spawn(id, {
    args,
    onStdout: (data) => {
      stdout += data;
    },
    onStderr: (data) => {
      stderr = (stderr + data).slice(-2000);
    },
  });
  await process.end("");
  return { code: await process.exited, stdout, stderr };
}

function parse(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

/** The CLI reports failures as one JSON object on stderr. */
function reason(result: Run): string {
  const parsed = parse(result.stderr);
  const message = (parsed as any)?.message;
  if (typeof message === "string") return message;
  return result.stderr.trim() || `buzz exited ${result.code}`;
}

export function isUnpaired(result: Run): boolean {
  return result.code === 3 && /no credentials for/.test(result.stderr);
}

/** Ask the running Buzz desktop to let this CLI act as the viewer on one relay. */
export async function pair(host: Host, relayUrl: string): Promise<{ ok: boolean; message: string }> {
  const result = await run(host, "buzz", ["auth", "desktop", "pair", "--relay", relayUrl]);
  if (result.code === 0) return { ok: true, message: "paired" };
  return { ok: false, message: reason(result) };
}

export async function paired(host: Host): Promise<string[]> {
  const result = await run(host, "buzz", ["auth", "desktop", "list"]);
  const rows = parse(result.stdout);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: any) => (Array.isArray(row?.relays) ? row.relays : row?.relay ? [row.relay] : []));
}

/**
 * Read one community through the paired CLI. Used for every community except the
 * active one, which the injected session already serves live.
 */
export async function collect(
  host: Host,
  relayUrl: string,
  origin: string,
  viewer: string,
  limit = 80,
): Promise<{ items: Item[] } | { error: string; unpaired: boolean }> {
  const feed = await run(host, "buzz", [
    "--relay",
    relayUrl,
    "feed",
    "get",
    "--limit",
    String(limit),
    "--types",
    "mentions,needs_action,activity",
  ]);
  if (feed.code !== 0) return { error: reason(feed), unpaired: isUnpaired(feed) };

  const events = parse(feed.stdout);
  if (!Array.isArray(events)) return { error: "buzz feed get returned no JSON", unpaired: false };

  const channels = new Map<string, string>();
  const list = await run(host, "buzz", ["--format", "compact", "--relay", relayUrl, "channels", "list", "--limit", "200"]);
  for (const row of (parse(list.stdout) as any[]) ?? []) {
    if (row?.channel_id && row?.name) channels.set(row.channel_id, row.name);
  }

  const byRoot = new Map<string, Item>();
  for (const event of events as FeedEvent[]) {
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
      author: `${event.pubkey.slice(0, 8)}…`,
      at: event.created_at,
      unread: 1,
      mentioned,
      mine: event.pubkey === viewer,
    });
  }
  return { items: [...byRoot.values()].sort((a, b) => b.at - a.at) };
}
