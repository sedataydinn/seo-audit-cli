import type { Check, CheckStatus, Page } from "./types.js";
import { normalizeCrawlUrl } from "./url-policy.js";

// Basic predicates adapted from the existing technical SEO checks. No scoring.
export function pageChecks(pages: Page[], responses: Map<string, number>): Check[] {
  const checks: Check[] = [];
  const add = (p: Page, ruleId: string, status: CheckStatus, message: string) =>
    checks.push({ ruleId, url: p.url, status, message });
  for (const p of pages) {
    if (!p.html) {
      add(p, "PAGE.HTML", "not-evaluated", "HTML unavailable, blocked, or unsupported.");
      continue;
    }
    const e = p.html.seoEvidence;
    for (const [key, min, max] of [["title", 15, 60], ["description", 50, 160]] as const) {
      const data = e[key], prefix = key.toUpperCase(), first = data.items[0];
      add(p, `${prefix}.REQUIRED`, !data.count || first?.length === 0 ? "fail" : !first ? "not-evaluated" : "pass", `Check for a nonempty ${key}.`);
      add(p, `${prefix}.MULTIPLE`, data.count > 1 ? "fail" : "pass", `Check for multiple ${key} elements.`);
      add(p, `${prefix}.LENGTH`, !first?.length ? "not-applicable" : first.length < min || first.length > max ? "notice" : "pass", `Suggested ${key} length: ${min}-${max} Unicode code points; this is not a search-engine limit.`);
      const comparable = pages.filter(other => {
        const value = other.html?.seoEvidence[key];
        return value?.count === 1 && value.items[0]?.length && !value.truncated;
      });
      const same = comparable.filter(other => other.html!.seoEvidence[key].items[0].text.normalize("NFC").toLowerCase() === first?.text.normalize("NFC").toLowerCase());
      add(p, `${prefix}.DUPLICATE`, !first?.length || data.count !== 1 || data.truncated || comparable.length < 2 ? "not-evaluated" : same.length > 1 ? "notice" : "pass", "Exact duplicate comparison covers only comparable crawled HTML pages.");
    }
    add(p, "H1.MISSING", !e.h1.count ? "fail" : "pass", "Check for a descriptive main heading.");
    add(p, "H1.MULTIPLE", e.h1.count > 1 ? "notice" : "pass", "Multiple H1s require contextual review; they are not automatically invalid HTML.");
    add(p, "H1.EMPTY", e.h1.emptyCount ? "fail" : "pass", "Check for empty H1 headings.");
    add(p, "HEADINGS.STRUCTURE", e.headings.h2BeforeH1 ? "notice" : "pass", "Check whether an H2 precedes the first H1; no H2 is required.");
    add(p, "CANONICAL.MULTIPLE", e.canonical.count > 1 ? "fail" : "pass", "Check for conflicting canonical declarations.");
    const canonicalIncomplete = e.canonical.truncated || e.canonical.items.some(i => i.limited);
    add(p, "CANONICAL.INVALID", e.canonical.items.some(i => i.invalid) ? "fail" : canonicalIncomplete ? "not-evaluated" : !e.canonical.count ? "not-applicable" : "pass", "Canonical URLs must be valid HTTP(S) references without credentials; absence alone is not a failure.");
    const canonicalUrls = e.canonical.items.flatMap(i => i.url ? [i.url] : []);
    add(p, "CANONICAL.DIFFERENT", canonicalUrls.some(url => url !== e.documentUrl) ? "notice" : canonicalIncomplete ? "not-evaluated" : !canonicalUrls.length ? "not-applicable" : "pass", "A different canonical is a consolidation preference, not automatically an error.");
    const statusOf = (url: string) => {
      try { return responses.get(normalizeCrawlUrl(url)); } catch { return undefined; }
    };
    const verifiedError = (url: string) => {
      const status = statusOf(url);
      return status !== undefined && status >= 400 && status <= 599 && ![401, 403, 429].includes(status);
    };
    add(p, "CANONICAL.TARGET_ERROR", canonicalUrls.some(verifiedError) ? "fail" : !e.canonical.count ? "not-applicable" : canonicalIncomplete || e.canonical.items.some(i => i.invalid) || canonicalUrls.some(url => statusOf(url) === undefined || [401, 403, 429].includes(statusOf(url)!)) ? "not-evaluated" : "pass", "Canonical availability uses saved responses only; blocked or unvisited targets are unverified.");
    add(p, "LINKS.BROKEN", p.html.internal.some(verifiedError) ? "fail" : p.html.linksTruncated || p.html.internal.some(url => statusOf(url) === undefined || [401, 403, 429].includes(statusOf(url)!)) ? "not-evaluated" : "pass", "Internal link errors require verified HTTP responses; external links are not requested.");
    add(p, "LINKS.REDIRECT", p.html.internal.some(url => { const n = statusOf(url); return n !== undefined && n >= 300 && n < 400; }) ? "notice" : p.html.linksTruncated || p.html.internal.some(url => statusOf(url) === undefined) ? "not-evaluated" : "pass", "Check internal links against saved redirect responses.");
    // Preserve per-line X-Robots-Tag agent scopes and ignore unrelated directives.
    const tokens = new Set<string>();
    const addTokens = (value: string) => {
      for (const token of value.toLowerCase().split(/[\s,]+/)) {
        if (["index", "noindex", "follow", "nofollow"].includes(token)) tokens.add(token);
        if (token === "none") { tokens.add("noindex"); tokens.add("nofollow"); }
        if (token === "all") { tokens.add("index"); tokens.add("follow"); }
      }
    };
    for (const meta of e.metaRobots.items) if (["robots", "googlebot"].includes(meta.agent) && !meta.truncated) addTokens(meta.content);
    for (const line of p.robotsHeaders ?? []) {
      let scope = "";
      for (const part of line.split(",")) {
        const match = /^\s*([a-z][a-z0-9_-]*)\s*:\s*(.*)$/i.exec(part);
        if (match && ["max-snippet", "max-image-preview", "max-video-preview", "unavailable_after"].includes(match[1].toLowerCase())) continue;
        if (match) scope = match[1].toLowerCase();
        if (!scope || scope === "googlebot") addTokens(match ? match[2] : part);
      }
    }
    const directivesIncomplete = e.metaRobots.truncated || p.headersTruncated;
    add(p, "INDEX.NOINDEX", tokens.has("noindex") ? "notice" : directivesIncomplete ? "not-evaluated" : "pass", "Applicable noindex is an intent observation for googlebot, not an SEO failure.");
    add(p, "INDEX.CONFLICT", tokens.has("index") && tokens.has("noindex") || tokens.has("follow") && tokens.has("nofollow") ? "fail" : directivesIncomplete ? "not-evaluated" : "pass", "Check conflicting generic/googlebot meta and HTTP indexing directives.");
    const json = p.html.jsonLd;
    add(p, "STRUCTURED_DATA.SYNTAX", json.blocks.some(b => b.state === "MALFORMED") ? "fail" : !json.count ? "not-applicable" : json.truncated || json.blocks.some(b => b.state === "LIMITED") ? "not-evaluated" : json.blocks.some(b => b.state === "STRUCTURE_REVIEW") ? "notice" : "pass", "JSON-LD syntax/basic structure only; no context fetching, schema validation, or rich-result eligibility claim.");
  }
  return checks;
}
