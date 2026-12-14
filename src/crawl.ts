import { setTimeout as pause } from "node:timers/promises";
import { createSafeTransport, type CrawlResponse, type CrawlTransport } from "./transport.js";
import { normalizeCrawlUrl, isInScope } from "./url-policy.js";
import { parseCrawlPolicy } from "./robots.js";
import { parseSitemapXml, robotsSitemaps, sitemapReference, SITEMAP_LIMITS } from "./sitemap-xml.js";
import { extractHtml } from "./html.js";
import { captureResponseHeaders } from "./evidence.js";
import { pageChecks } from "./checks.js";
import type { Check, CheckStatus, Page, Report } from "./types.js";

export const LIMITS = Object.freeze({ durationMs: 60_000, timeoutMs: 5_000, delayMs: 250, pageBytes: 524_288, robotsBytes: 65_536, links: 200, queue: 500, redirects: 5 });
export interface AuditOptions { maxPages?: number; maxRequests?: number }
// Dependency injection is for deterministic tests; it is not exposed by the CLI.
export interface AuditDependencies { transport?: CrawlTransport; wait?: (ms: number, signal: AbortSignal) => Promise<void> }
export async function audit(input: string, options: AuditOptions = {}, dependencies: AuditDependencies = {}): Promise<Report> {
  const target = normalizeCrawlUrl(input), origin = new URL(target).origin;
  const maxPages = options.maxPages ?? 25, maxRequests = options.maxRequests ?? 100;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 100 || !Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 200)
    throw new Error("maxPages must be 1-100 and maxRequests must be 1-200.");
  const transport = dependencies.transport ?? createSafeTransport();
  const wait = dependencies.wait ?? ((ms, signal) => pause(ms, undefined, { signal }));
  const signal = AbortSignal.timeout(LIMITS.durationMs);
  const stopped = new Set<string>(), pages: Page[] = [], checks: Check[] = [];
  const responses = new Map<string, number>();
  let requests = 0, sitemapRequests = 0, nextRequestAt = 0, halted = false;
  let policy: ReturnType<typeof parseCrawlPolicy> | undefined;
  const add = (ruleId: string, url: string, status: CheckStatus, message: string) => checks.push({ ruleId, url, status, message });
  const stop = (reason: string) => { stopped.add(reason); halted = true; };
  const queued = new Set<string>(), queue: string[] = [];
  const enqueue = (raw: string) => {
    try {
      const url = normalizeCrawlUrl(raw);
      if (!isInScope(url, origin) || queued.has(url)) return;
      if (queued.size >= LIMITS.queue) { stopped.add("URL inventory limit"); return; }
      queued.add(url); queue.push(url);
    } catch { /* Non-web/unsafe references never enter the queue. */ }
  };
  async function requestChain(start: string, kind: "robots" | "page" | "sitemap"): Promise<CrawlResponse | undefined> {
    let current = normalizeCrawlUrl(start);
    const visited = new Set<string>();
    for (let hop = 0; hop <= LIMITS.redirects; hop++) {
      if (halted) return;
      if (signal.aborted) { stop("Duration limit"); return; }
      if (!isInScope(current, origin)) { stopped.add("Off-origin redirect excluded"); return; }
      if (visited.has(current)) { add("HTTP.REDIRECT_LOOP", start, "fail", "Verified redirect loop."); stopped.add("Redirect loop"); return; }
      visited.add(current);
      if (kind !== "robots" && (!policy || policy.isAllowed(current) === false)) {
        add("ROBOTS.CRAWL_RESTRICTION", current, "notice", "Robots policy prevents this request.");
        stopped.add("Robots-disallowed URLs"); return;
      }
      if (requests >= maxRequests) { stop("Request limit"); return; }
      if (kind === "sitemap" && sitemapRequests >= SITEMAP_LIMITS.requests) { stopped.add("Sitemap request limit"); return; }
      try { await wait(Math.max(0, nextRequestAt - Date.now()), signal); }
      catch { stop("Duration limit"); return; }
      if (signal.aborted) { stop("Duration limit"); return; }
      requests++;
      if (kind === "sitemap") sitemapRequests++;
      let response: CrawlResponse;
      try {
        response = await transport(current, { signal, timeoutMs: LIMITS.timeoutMs, maxBodyBytes: kind === "robots" ? LIMITS.robotsBytes : kind === "sitemap" ? SITEMAP_LIMITS.compressedBytes : LIMITS.pageBytes, kind });
      } catch {
        add("HTTP.UNAVAILABLE", current, "not-evaluated", "Request failed, timed out, or was blocked by URL policy.");
        stopped.add("Unverified requests"); return;
      } finally {
        nextRequestAt = Date.now() + Math.max(LIMITS.delayMs, (policy?.getCrawlDelay() ?? 0) * 1000);
      }
      if (response.statusCode === 429) { stop("HTTP 429: crawl stopped"); return; }
      if (response.error) {
        add("HTTP.UNAVAILABLE", current, "not-evaluated", "Response was incomplete or exceeded a transport limit.");
        stopped.add("Incomplete responses"); return;
      }
      responses.set(current, response.statusCode);
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        if (hop === LIMITS.redirects) { stopped.add("Redirect hop limit"); return; }
        try { current = normalizeCrawlUrl(response.headers.location ?? "", current); }
        catch { stopped.add("Unsafe or invalid redirect"); return; }
        if (!response.headers.location) { stopped.add("Missing redirect destination"); return; }
        continue;
      }
      return { ...response, url: current };
    }
  }

  const robotsUrl = `${origin}/robots.txt`;
  const robots = await requestChain(robotsUrl, "robots");
  let robotsBody = "";
  if (robots?.statusCode === 404 || robots?.statusCode === 410) {
    policy = parseCrawlPolicy(robotsUrl, "");
    add("ROBOTS.TXT", robotsUrl, "notice", "robots.txt is absent; no robots restrictions supplied.");
  } else if (robots && robots.statusCode >= 200 && robots.statusCode < 300) {
    try {
      robotsBody = new TextDecoder("utf-8", { fatal: true }).decode(robots.body);
      policy = parseCrawlPolicy(robotsUrl, robotsBody);
      add("ROBOTS.TXT", robotsUrl, "pass", "Robots policy parsed for seo-audit-cli.");
    } catch { stop("Unsupported robots policy"); }
  } else stop("Robots policy unavailable");
  if (!policy) add("ROBOTS.TXT", robotsUrl, "not-evaluated", "Robots policy could not be established; page crawling is disabled.");
  nextRequestAt = Math.max(nextRequestAt, Date.now() + Math.max(LIMITS.delayMs, (policy?.getCrawlDelay() ?? 0) * 1000));
  enqueue(target);
  if (policy && !halted) {
    const documents: { url: string; depth: number }[] = [], documentUrls = new Set<string>(), sitemapPages = new Set<string>();
    const schedule = (raw: string, depth: number) => {
      try {
        const url = sitemapReference(raw, origin);
        if (documentUrls.has(url)) return;
        if (depth > SITEMAP_LIMITS.depth || documentUrls.size >= SITEMAP_LIMITS.documents) { stopped.add("Sitemap inventory limit"); return; }
        documentUrls.add(url); documents.push({ url, depth });
      } catch { add("SITEMAP.REFERENCES", robotsUrl, "notice", "Unsafe, invalid, or off-origin sitemap reference excluded."); }
    };
    const references = robotsSitemaps(robotsBody, 17);
    if (references.length > 16) stopped.add("Robots sitemap reference limit");
    for (const ref of references.slice(0, 16)) schedule(ref, 0);
    if (!references.length) schedule(`${origin}/sitemap.xml`, 0);
    for (let i = 0; i < documents.length && !halted; i++) {
      const doc = documents[i], response = await requestChain(doc.url, "sitemap");
      if (!response) continue;
      if (response.statusCode === 404 || response.statusCode === 410) {
        add("SITEMAP.XML", doc.url, "notice", "Sitemap not found; a sitemap is optional."); continue;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        add("SITEMAP.XML", doc.url, "not-evaluated", "Sitemap could not be retrieved successfully."); stopped.add("Unverified sitemaps"); continue;
      }
      try {
        const xml = parseSitemapXml(response.body, response.headers["content-encoding"] === "gzip", new Date());
        add("SITEMAP.XML", doc.url, "pass", "Sitemap XML parsed within resource limits.");
        add("SITEMAP.DUPLICATES", doc.url, xml.duplicateCount ? "notice" : "pass", "Check duplicate locations in this sitemap document.");
        if (xml.truncated) stopped.add("Sitemap entry limit");
        for (const entry of xml.entries) {
          if (entry.lastmodIssue) add("SITEMAP.LASTMOD", doc.url, "notice", entry.lastmodIssue);
          if (xml.type === "sitemapindex") { schedule(entry.loc, doc.depth + 1); continue; }
          try {
            const url = sitemapReference(entry.loc, origin);
            if (sitemapPages.size >= SITEMAP_LIMITS.entries && !sitemapPages.has(url)) { stopped.add("Sitemap URL limit"); continue; }
            sitemapPages.add(url); enqueue(url);
          } catch { add("SITEMAP.REFERENCES", doc.url, "notice", "Unsafe, invalid, or off-origin page reference excluded."); }
        }
      } catch {
        add("SITEMAP.XML", doc.url, "fail", "Sitemap XML is malformed, unsupported, or exceeds safe parsing limits.");
        stopped.add("Unparsed sitemap");
      }
    }
  }
  for (let i = 0; i < queue.length && !halted; i++) {
    if (pages.length >= maxPages) { stopped.add("Page limit"); break; }
    const url = queue[i], response = await requestChain(url, "page");
    const page: Page = { url, finalUrl: response?.url ?? url, status: "blocked", httpStatus: response?.statusCode };
    pages.push(page);
    if (!response) continue;
    if (response.statusCode < 200 || response.statusCode >= 300) {
      page.status = "error";
      if ([401, 403].includes(response.statusCode)) stopped.add("Access-denied pages");
      add("HTTP.STATUS", url, [401, 403].includes(response.statusCode) ? "not-evaluated" : "fail", `HTTP ${response.statusCode}; access denial does not establish a broken link.`);
      continue;
    }
    if (!/^(text\/html|application\/xhtml\+xml)(;|$)/i.test(response.headers["content-type"] ?? "")) {
      page.status = "non-html"; continue;
    }
    try {
      const headerEvidence = captureResponseHeaders(response.xRobotsTags ?? (response.headers["x-robots-tag"] ? [response.headers["x-robots-tag"]] : []));
      page.robotsHeaders = headerEvidence.xRobotsTags;
      page.headersTruncated = headerEvidence.truncated;
      page.html = extractHtml(response.body, response.url, origin, LIMITS.links, page.robotsHeaders.join(","), response.headers["content-type"]);
      page.status = "ok";
      if (page.html.linksTruncated) stopped.add("HTML link limit");
      for (const next of page.html.follow) enqueue(next);
    } catch { page.status = "error"; stopped.add("HTML extraction failed"); }
  }
  checks.push(...pageChecks(pages, responses));
  if (signal.aborted) stopped.add("Duration limit");
  const summary: Report["summary"] = { pass: 0, fail: 0, notice: 0, "not-evaluated": 0, "not-applicable": 0 };
  for (const check of checks) summary[check.status]++;
  return { version: "0.1.0", target, complete: stopped.size === 0, requests, limits: { maxPages, maxRequests, durationMs: LIMITS.durationMs }, stopped: [...stopped], pages: pages.map(({ url, finalUrl, status, httpStatus }) => ({ url, finalUrl, status, httpStatus })), checks, summary };
}
