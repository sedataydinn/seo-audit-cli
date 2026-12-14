import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
if (!process.env.npm_execpath) throw new Error("Run through npm run check:package.");
const [pack] = JSON.parse(execFileSync(process.execPath, [process.env.npm_execpath, "pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" }));
const required = ["dist/cli.js", "package.json", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "SECURITY.md"];
for (const name of required) if (!pack.files.some(file => file.path === name)) throw new Error(`Missing package file: ${name}`);
for (const file of pack.files) {
  if (!/^(dist\/[a-z-]+\.(js|d\.ts)|licenses\/[a-zA-Z.-]+\.(txt|json)|package\.json|README\.md|LICENSE|THIRD_PARTY_NOTICES\.md|SECURITY\.md)$/.test(file.path)) throw new Error(`Unexpected package file: ${file.path}`);
}
const forbidden = /(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?:api[_-]?key|client[_-]?secret|password)\s*[:=]\s*["'][^"'\s]{16,}["']|@prisma\/client|@\/modules\/|contentIntelligence|process\.env\.(?:DATABASE|CLOUDFLARE|GSC|GOOGLE|AUTH)|wrangler\.(?:json|toml)|C:\\Users\\|\/Users\/|\/home\/)/;
let scanned = 0;
function scan(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (["node_modules", ".git"].includes(entry.name)) continue;
    const absolute = path.join(directory, entry.name);
    const relative = path.relative(root, absolute).replaceAll("\\", "/");
    if (entry.isDirectory()) { scan(absolute); continue; }
    if (/^(?:\.env(?:\.|$)|.*\.(?:db|sqlite|pem|key|p12|tgz)$)/i.test(entry.name)) throw new Error(`Forbidden file: ${relative}`);
    // This script contains the exclusion patterns being checked.
    if (relative === "scripts/verify-package.mjs") continue;
    if (forbidden.test(fs.readFileSync(absolute, "utf8"))) throw new Error(`Sensitive or excluded content: ${relative}`);
    scanned++;
  }
}
scan(root);
const cli = fs.readFileSync(path.join(root, "dist/cli.js"), "utf8");
if (!cli.startsWith("#!/usr/bin/env node\n")) throw new Error("CLI shebang is missing or has incompatible line endings.");
if (pack.name !== pkg.name || pack.version !== "0.1.0" || pkg.license !== "MIT") throw new Error("Unexpected release metadata.");
console.log(`Verified ${pack.files.length} allowlisted package files and scanned ${scanned} project files; no sensitive-content pattern matches.`);
