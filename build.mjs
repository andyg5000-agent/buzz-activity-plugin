import { build } from "esbuild";
import { writeFileSync } from "node:fs";

// `node build.mjs --dev` adds a process that writes the controller's state to a
// file, so the page can be verified on a machine with no screen access.
const dev = process.argv.includes("--dev");

const manifest = {
  id: "blueoi.buzz-activity",
  name: "Activity Index",
  apiVersion: 1,
  description:
    "One page across every community you have joined: the threads you are working on, your mentions, and unread activity, each one a click away from the thread it came from.",
  discovery: { category: "productivity", tags: ["tasks", "messaging"] },
  updates: { defaultEnabled: true },
  host: {
    processes: [
      // The injected relay service only serves the active community. Reading any
      // other community as the viewer means the bundled CLI and a one-time pairing.
      { id: "buzz", program: "buzz", bundled: true },
      ...(dev ? [{ id: "dump", program: "sh", args: ["-c", "cat > /tmp/buzz-activity-dev.json", "buzz-activity-dump"] }] : []),
    ],
  },
};

await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  outfile: "plugin.js",
  define: { __ACTIVITY_DEV__: String(dev) },
  banner: { js: "// Built from src/ by build.mjs. Edit the TypeScript, then run npm run build." },
});
writeFileSync("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
