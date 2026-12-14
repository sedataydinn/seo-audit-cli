#!/usr/bin/env node
import { parseArgs } from "node:util";
import { audit } from "./crawl.js";
import { render } from "./report.js";

const help = `SEO Audit CLI v0.1.0
Usage: seo-audit <http(s)-url> [--max-pages 25] [--max-requests 100] [--format text|json]
Limits: 1-100 pages, 1-200 requests, 60 seconds, same-origin crawling.
Exit codes: 0 no failed checks, 1 failed checks, 2 invalid input or incomplete crawl.
`;
try {
  const { values, positionals } = parseArgs({ allowPositionals: true, strict: true, options: {
    "max-pages": { type: "string", default: "25" }, "max-requests": { type: "string", default: "100" },
    format: { type: "string", default: "text" }, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
  } });
  if (values.help) process.stdout.write(help);
  else if (values.version) process.stdout.write("0.1.0\n");
  else {
    if (positionals.length !== 1 || !["text", "json"].includes(values.format!)) throw new Error("arguments");
    const report = await audit(positionals[0], { maxPages: Number(values["max-pages"]), maxRequests: Number(values["max-requests"]) });
    process.stdout.write(render(report, values.format as "text" | "json"));
    process.exitCode = !report.complete ? 2 : report.summary.fail ? 1 : 0;
  }
} catch {
  // Do not echo untrusted arguments, credential-bearing URLs or network errors.
  process.stderr.write("Audit could not start. Use --help and a public HTTP(S) URL without credentials.\n");
  process.exitCode = 2;
}
