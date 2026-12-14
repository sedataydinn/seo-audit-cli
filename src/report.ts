import type { Report } from "./types.js";

export function safeText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");
}
export function displayUrl(value: string): string {
  const url = new URL(value);
  // Reports do not expose query values, including signed URLs and customer identifiers.
  if (url.search) url.search = "?[redacted]";
  url.hash = "";
  return safeText(url.href);
}
export function render(report: Report, format: "text" | "json"): string {
  const output = { ...report, target: displayUrl(report.target), pages: report.pages.map(p => ({ ...p, url: displayUrl(p.url), finalUrl: displayUrl(p.finalUrl) })), checks: report.checks.map(c => ({ ...c, url: displayUrl(c.url), message: safeText(c.message) })) };
  if (format === "json") return JSON.stringify(output, null, 2) + "\n";
  return [
    `SEO Audit CLI v${output.version}: ${output.target}`,
    `${output.pages.length} pages, ${output.requests} requests; ${output.complete ? "crawl finished" : "partial crawl"}`,
    `Checks: ${output.summary.fail} fail, ${output.summary.notice} notice, ${output.summary.pass} pass, ${output.summary["not-evaluated"]} not evaluated`,
    ...output.stopped.map(reason => `LIMIT: ${safeText(reason)}`),
    ...output.checks.filter(c => c.status !== "pass" && c.status !== "not-applicable").map(c => `[${c.status}] ${c.ruleId} ${c.url}: ${c.message}`),
    "",
  ].join("\n");
}
