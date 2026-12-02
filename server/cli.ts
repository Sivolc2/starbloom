#!/usr/bin/env node
// starbloom [vault] [--port N] [--host H] [--open]
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { startServer } from "./server.ts";

const USAGE = "Usage: starbloom [vaultDir=.] [--port 4517] [--host 127.0.0.1] [--open] [--allow-vault-plugins]";

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

let dir = ".";
let port = 4517;
let host = "127.0.0.1";
let open = false;
let allowVaultPlugins = false;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const value = () => args[++i] ?? fail(`${a} needs a value\n${USAGE}`);
  if (a === "--port") port = Number(value());
  else if (a.startsWith("--port=")) port = Number(a.slice(7));
  else if (a === "--host") host = value();
  else if (a.startsWith("--host=")) host = a.slice(7);
  else if (a === "--open") open = true;
  else if (a === "--allow-vault-plugins") allowVaultPlugins = true;
  else if (a === "-h" || a === "--help") { console.log(USAGE); process.exit(0); }
  else if (a.startsWith("-")) fail(`Unknown option ${a}\n${USAGE}`);
  else dir = a;
}
if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`Bad port\n${USAGE}`);

const root = path.resolve(dir);
if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) fail(`Not a directory: ${root}`);

try {
  const running = await startServer({ root, port, host, allowVaultPlugins });
  console.log(`Starbloom serving ${running.vault.root}\n${running.url}`);
  if (allowVaultPlugins) console.log("Vault plugins are ENABLED: JavaScript in .starbloom/plugins will run with full access to this vault.");
  if (open) {
    const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
    const argv = process.platform === "win32" ? ["/c", "start", "", running.url] : [running.url];
    spawn(cmd, argv, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  }
  const stop = () => { running.close().then(() => process.exit(0)); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} catch (e) {
  fail(`Could not start Starbloom: ${(e as Error).message}`);
}
