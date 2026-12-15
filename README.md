# Activity Index plugin

One page listing work across **every** community you have joined — the threads you
are driving, your mentions, and unread activity — with every row a click away from
the thread it came from.

Filters: **All**, **Working on** (threads you have posted in), **Mentions**,
**Unread**. A community picker narrows the list to one community, and **Sources**
shows where each community's rows came from and how fresh they are.

## Why it works the way it does

Buzz hands a plugin exactly one community session: `ctx.relay` exposes the *active*
community and nothing else. There is no `select(scope)`, `session.readRemote` means
"skip the cache" rather than "read another community", and `host.request` to another
community relay comes back `401 missing Nostr auth` because the app does not sign
plugin requests. So a cross-community index has to assemble itself:

| Community | How it is read | Setup |
| --- | --- | --- |
| The active one | Live, off the session — `unread.inbox()` plus your own recent messages | none |
| Any other, once seen | Last gathered slice, restored from `localStorage` and labelled with its age | none |
| Any other, made live | The bundled `buzz` CLI, after one pairing you approve in Buzz | **Sources → Make live** |

The joined-community list comes from the app's own `legacy_communities` command —
the one community-wide call the plugin ACL allows — topped up with communities found
in navigation history, which catches federated ones the command misses.

Jumping works across communities with no setup at all: rows call
`navigation.open({version: 1, kind: "conversation", scope: {communityOrigin, viewer}, …})`,
which Buzz accepts for any community you have joined.

### Making a community live

**Sources → Make live** runs `buzz auth desktop pair --relay <url>` in a host
process. Buzz asks you to approve it, and from then on that community is read with
`buzz feed get --types mentions,needs_action,activity`. It is one approval per
community, entirely optional, and the cached slice keeps working if you skip it.

## Host access it asks for

| Process | Why |
| --- | --- |
| `buzz` (bundled) | Pair with the desktop, then read communities other than the active one |

No network origins and no file access are requested; everything else goes through the
injected session.

## Build

`plugin.js` and `manifest.json` are generated. Edit `src/`, then:

```bash
npm install
npm run check
npm run build
```

`node build.mjs --dev` adds a `dump` host process and writes the controller's state
to `/tmp/buzz-activity-dev.json` twenty seconds after load — how this plugin was
verified on a machine with no screen access. Never ship a `--dev` build.

## Install

Settings → Plugins → Manage plugins → Add, then import from Git.
