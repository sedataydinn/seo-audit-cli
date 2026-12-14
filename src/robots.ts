import { createRequire } from "node:module";
import { CrawlPolicyError } from "./url-policy.js";
import { USER_AGENT } from "./config.js";

// The upstream CommonJS declaration is not callable under NodeNext resolution.
const robotsParser = createRequire(import.meta.url)("robots-parser") as
  (url: string, body: string) => { isAllowed(url: string, agent: string): boolean | undefined };

/** RFC 9309 comparison decodes percent-encoded unreserved ASCII, never reserved separators. */
export function robotsComparison(value: string) {
  return value.replace(/%([0-9a-f]{2})/gi, (encoded, hex: string) => {
    const character = String.fromCharCode(parseInt(hex, 16));
    return /[a-z0-9._~-]/i.test(character) ? character : encoded.toUpperCase();
  });
}

export function parseCrawlPolicy(
  url: string,
  body: string,
  agent = USER_AGENT,
) {
  const groups: { agents: string[]; lines: [string, string][] }[] = [];
  let group = { agents: [] as string[], lines: [] as [string, string][] };
  const source = body.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  if (source.length > 4000)
    throw new CrawlPolicyError("robots.txt is too complex; crawl denied.");
  for (const line of source) {
    if (line.length > 4096)
      throw new CrawlPolicyError("robots.txt directive exceeds safe length.");
    const match = /^\s*([^:#]+)\s*:\s*(.*)$/.exec(line.split("#", 1)[0]);
    if (!match) continue;
    const key = match[1].trim().toLowerCase(),
      value = match[2].trim();
    if (key === "user-agent") {
      // Ancillary records (for example Sitemap) must not split consecutive agent declarations.
      if (
        group.lines.some(([directive]) =>
          ["allow", "disallow", "crawl-delay", "request-rate"].includes(
            directive,
          ),
        )
      ) {
        groups.push(group);
        group = { agents: [], lines: [] };
      }
      group.agents.push(value.toLowerCase());
    } else if (group.agents.length) group.lines.push([key, value]);
  }
  groups.push(group);
  const token = agent.split("/", 1)[0].toLowerCase();
  const specific = groups.filter((item) => item.agents.includes(token));
  const selected = specific.length
    ? specific
    : groups.filter((item) => item.agents.includes("*"));
  const rules = selected.flatMap((item) => item.lines);
  if (rules.length > 256)
    throw new CrawlPolicyError(
      "robots.txt has too many applicable directives; crawl denied.",
    );
  let crawlDelay: number | undefined;
  const normalized = ["User-agent: *"];
  for (const [key, value] of rules) {
    if (key === "crawl-delay") {
      if (!/^\d+(?:\.\d+)?$/.test(value) || Number(value) > 30)
        throw new CrawlPolicyError(
          "robots.txt requests an unsupported crawl delay; crawl denied.",
        );
      crawlDelay = Math.max(crawlDelay ?? 0, Number(value));
    } else if (key === "request-rate") {
      throw new CrawlPolicyError(
        "robots.txt request-rate requires manual scheduling; crawl stopped.",
      );
    } else if (key === "allow" || key === "disallow") {
      if (value.length > 512 || (value.match(/\*/g)?.length ?? 0) > 8)
        throw new CrawlPolicyError(
          "robots.txt rule exceeds safe complexity; crawl denied.",
        );
      normalized.push(`${key}: ${robotsComparison(value)}`);
    }
  }
  const parser = robotsParser(url, normalized.join("\n"));
  return {
    getCrawlDelay: () => crawlDelay,
    isAllowed: (target: string) =>
      parser.isAllowed(robotsComparison(target), "*"),
  };
}
