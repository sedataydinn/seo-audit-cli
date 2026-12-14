import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
const fallbacks = JSON.parse(fs.readFileSync(path.join(root, "licenses/upstream.json"), "utf8"));
const allowed = new Set(["MIT", "BSD-2-Clause", "ISC", "Apache-2.0"]);
let count = 0;
let output = "# Third-party notices\n\nGenerated from the exact dependency lockfile, including development tools.\nThird-party code retains its own license; the project's MIT license does not replace these notices.\n\n";
for (const [location, entry] of Object.entries(lock.packages).sort(([a], [b]) => a.localeCompare(b, "en"))) {
  if (!location) continue;
  if (!location.startsWith("node_modules/") || location.includes("..")) throw new Error("Unexpected dependency path");
  const dir = path.join(root, location);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  if (pkg.version !== entry.version || !allowed.has(pkg.license) || pkg.license !== entry.license) throw new Error(`Unapproved or mismatched license: ${pkg.name}`);
  const names = fs.readdirSync(dir).filter(name => /^(licen[sc]e|copying|notice|copyrightnotice|thirdpartynotice)/i.test(name) && fs.statSync(path.join(dir, name)).isFile()).sort();
  const id = `${pkg.name}@${pkg.version}`;
  const fallback = fallbacks[id];
  if (!names.length && !fallback) throw new Error(`Missing license text: ${id}`);
  output += `## ${id}\n\nLicense: ${pkg.license}\n\n`;
  if (names.length) {
    for (const name of names) output += `### ${name}\n\n\`\`\`text\n${fs.readFileSync(path.join(dir, name), "utf8").trim().replaceAll("\r\n", "\n")}\n\`\`\`\n\n`;
  } else {
    output += `Upstream notice: ${fallback.source}\n\n\`\`\`text\n${fs.readFileSync(path.join(root, "licenses", fallback.file), "utf8").trim().replaceAll("\r\n", "\n")}\n\`\`\`\n\n`;
  }
  count++;
}
const target = path.join(root, "THIRD_PARTY_NOTICES.md");
if (process.argv.includes("--check")) {
  if (!fs.existsSync(target) || fs.readFileSync(target, "utf8") !== output) throw new Error("Notices are stale. Run node scripts/licenses.mjs and review the changes.");
} else fs.writeFileSync(target, output);
console.log(`Verified licenses and notices for ${count} dependency instances.`);
