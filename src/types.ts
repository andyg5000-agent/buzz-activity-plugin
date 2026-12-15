export interface Event {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  content: string;
  tags: string[][];
}

/** One community the viewer has joined, as the app knows it. */
export interface Community {
  /** `https://host` — what navigation targets and relay snapshots use. */
  origin: string;
  /** `wss://host` — what the relay list and the CLI use. */
  relayUrl: string;
  name: string;
}

/** A thread worth showing in the index, already resolved to display text. */
export interface Item {
  origin: string;
  channelId: string;
  channelName: string;
  rootId: string;
  messageId: string;
  preview: string;
  author: string;
  at: number;
  unread: number;
  mentioned: boolean;
  /** The viewer has posted in this thread. */
  mine: boolean;
}

/** Everything the index knows about one community, live or restored from disk. */
export interface Slice {
  origin: string;
  items: Item[];
  /** Epoch seconds when this slice was gathered. */
  at: number;
  /** How the slice was produced, so the UI can show what is live. */
  source: "session" | "cli" | "cache";
  error?: string;
}

export function rootOf(event: Event): string {
  const marked = event.tags.find((tag) => tag[0] === "e" && tag[3] === "root")?.[1];
  return marked ?? event.tags.find((tag) => tag[0] === "e" && tag[1])?.[1] ?? event.id;
}

export function channelOf(event: Event): string | undefined {
  return event.tags.find((tag) => tag[0] === "h")?.[1];
}

/** Markdown and nostr refs read badly in a dense list; flatten to one line. */
export function plain(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/nostr:\S+/g, "")
    .replace(/[*_~`>]+/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function hostOf(origin: string): string {
  return origin.replace(/^[a-z]+:\/\//, "").replace(/\/$/, "");
}

/** The relay list speaks `wss://`, navigation speaks `https://`. */
export function originOf(relayUrl: string): string {
  return `https://${hostOf(relayUrl)}`;
}
