import test from "node:test";
import assert from "node:assert/strict";
import { audit } from "../dist/crawl.js";
import { render } from "../dist/report.js";

const origin = "https://example.com";
const html = (extra = "", body = "") => `<!doctype html><html><head><title>A useful example page title</title><meta name="description" content="A useful example description with sufficient detail for this test page.">${extra}</head><body><h1>Example heading</h1>${body}</body></html>`;
function fixture(routes = {}, options = {}) {
  const calls = [], waits = [];
  const dependencies = {
    wait: async ms => { waits.push(ms); },
    transport: async (url, config) => {
      calls.push({ url, config });
      const route = routes[new URL(url).pathname] ?? (new URL(url).pathname === "/" ? { body: html() } : { status: 404 });
      if (route.throw) throw new Error("sensitive transport diagnostic");
      return { url, statusCode: route.status ?? 200, headers: { "content-type": "text/html", ...route.headers }, body: Buffer.from(route.body ?? ""), bytes: 0, responseTimeMs: 0, xRobotsTags: route.xRobotsTags, error: route.error };
    },
  };
  return { calls, waits, run: (params = {}) => audit(origin + "/", { ...options, ...params }, dependencies) };
}
const ns = "http://www.sitemaps.org/schemas/sitemap/0.9";

test("standalone audit follows links and detects basic SEO failures", async () => {
  const f = fixture({ "/": { body: '<title></title><meta name="description" content=""><link rel="canonical" href="javascript:bad"><script type="application/ld+json">{</script><h2>Early</h2><h1></h1><a href="/missing">Broken</a>' } });
  const report = await f.run();
  assert.equal(report.complete, true);
  for (const id of ["TITLE.REQUIRED", "DESCRIPTION.REQUIRED", "H1.EMPTY", "CANONICAL.INVALID", "STRUCTURED_DATA.SYNTAX", "LINKS.BROKEN"])
    assert.ok(report.checks.some(c => c.ruleId === id && c.status === "fail"), id);
  assert.equal(report.pages.length, 2);
  assert.ok(f.calls.every(c => c.config.timeoutMs === 5000 && c.config.maxBodyBytes <= 524288));
});

test("page and request budgets are hard limits, with incomplete link coverage", async () => {
  const f = fixture({ "/": { body: html("", '<a href="/other">Next</a>') } });
  const report = await f.run({ maxPages: 1 });
  assert.equal(report.pages.length, 1);
  assert.ok(report.stopped.includes("Page limit"));
  assert.ok(report.checks.some(c => c.ruleId === "LINKS.BROKEN" && c.status === "not-evaluated"));
  const limited = fixture();
  const result = await limited.run({ maxRequests: 1 });
  assert.equal(result.requests, 1);
  assert.equal(limited.calls.length, 1);
  assert.equal(result.complete, false);
});

test("robots decisions apply to pages and redirect hops", async () => {
  const f = fixture({
    "/robots.txt": { body: "User-agent: seo-audit-cli\nDisallow: /private\nCrawl-delay: 1" },
    "/": { body: html("", '<a href="/jump">Next</a>') },
    "/jump": { status: 302, headers: { location: "/private" } },
  });
  const report = await f.run();
  assert.ok(!f.calls.some(c => c.url.endsWith("/private")));
  assert.ok(f.waits.some(ms => ms >= 900));
  assert.ok(report.checks.some(c => c.ruleId === "ROBOTS.CRAWL_RESTRICTION"));
});

test("unsafe/off-origin redirects are never requested", async () => {
  for (const location of ["http://127.0.0.1/secret", "https://outside.example/path", "http://169.254.169.254/", "https://name:password@example.com/"]) {
    const f = fixture({ "/": { status: 302, headers: { location } } });
    const report = await f.run();
    assert.ok(f.calls.every(c => new URL(c.url).origin === origin));
    assert.equal(report.complete, false);
  }
});

test("robots unavailable or unsupported fails closed; missing robots permits crawling", async () => {
  for (const route of [{ status: 503 }, { status: 401 }, { body: "User-agent: *\nRequest-rate: 10/1" }, { throw: true }]) {
    const f = fixture({ "/robots.txt": route });
    const report = await f.run();
    assert.equal(report.pages.length, 0);
    assert.equal(report.complete, false);
    assert.ok(report.checks.some(c => c.ruleId === "ROBOTS.TXT" && c.status === "not-evaluated"));
  }
  assert.equal((await fixture().run()).pages.length, 1);
});

test("429 stops the entire crawl; transport failures are not broken-link proof", async () => {
  const limited = fixture({ "/sitemap.xml": { status: 429 } });
  const result = await limited.run();
  assert.equal(limited.calls.length, 2);
  assert.equal(result.complete, false);
  const f = fixture({ "/": { body: html("", '<a href="/failed">Failed</a>') }, "/failed": { throw: true } });
  const report = await f.run();
  assert.ok(report.checks.some(c => c.ruleId === "LINKS.BROKEN" && c.status === "not-evaluated"));
  assert.ok(!JSON.stringify(report).includes("sensitive transport diagnostic"));
});

test("redirect loops and redirect hop caps are bounded", async () => {
  const loop = fixture({ "/": { status: 302, headers: { location: "/again" } }, "/again": { status: 302, headers: { location: "/" } } });
  const report = await loop.run();
  assert.ok(report.checks.some(c => c.ruleId === "HTTP.REDIRECT_LOOP" && c.status === "fail"));
  const routes = {};
  for (let i = 0; i < 8; i++) routes[i ? `/r${i}` : "/"] = { status: 302, headers: { location: `/r${i + 1}` } };
  const f = fixture(routes);
  const capped = await f.run();
  assert.ok(capped.stopped.includes("Redirect hop limit"));
  assert.equal(f.calls.filter(c => c.config.kind === "page").length, 6);
});

test("sitemap indexes discover same-origin pages and report duplicates/lastmod", async () => {
  const f = fixture({
    "/sitemap.xml": { body: `<sitemapindex xmlns="${ns}"><sitemap><loc>${origin}/pages.xml</loc></sitemap></sitemapindex>` },
    "/pages.xml": { body: `<urlset xmlns="${ns}"><url><loc>${origin}/from-sitemap</loc><lastmod>bad</lastmod></url><url><loc>${origin}/from-sitemap</loc></url><url><loc>http://127.0.0.1/</loc></url></urlset>` },
    "/from-sitemap": { body: html() },
  });
  const report = await f.run();
  assert.ok(report.pages.some(p => p.url.endsWith("/from-sitemap")));
  for (const id of ["SITEMAP.DUPLICATES", "SITEMAP.LASTMOD", "SITEMAP.REFERENCES"])
    assert.ok(report.checks.some(c => c.ruleId === id && c.status === "notice"));
  assert.ok(f.calls.every(c => !c.url.includes("127.0.0.1")));
});

test("sitemap requests stay within the independent eight-request budget", async () => {
  const routes = { "/robots.txt": { body: Array.from({ length: 20 }, (_, i) => `Sitemap: ${origin}/map${i}.xml`).join("\n") } };
  const f = fixture(routes);
  const report = await f.run();
  assert.equal(f.calls.filter(c => c.config.kind === "sitemap").length, 8);
  assert.equal(report.complete, false);
  assert.ok(report.pages.length > 0);
});

test("nobody requests external links or unlinked canonical targets", async () => {
  const f = fixture({ "/": { body: html('<link rel="canonical" href="https://outside.example/canonical">', '<a href="https://outside.example/path">External</a>') } });
  const report = await f.run();
  assert.ok(f.calls.every(c => new URL(c.url).origin === origin));
  assert.ok(report.checks.some(c => c.ruleId === "CANONICAL.TARGET_ERROR" && c.status === "not-evaluated"));
});

test("canonical target errors and exact duplicate metadata reuse crawled responses", async () => {
  const f = fixture({ "/": { body: html('<link rel="canonical" href="/missing">', '<a href="/second">Second</a><a href="/missing">Missing</a>') }, "/second": { body: html() } });
  const report = await f.run();
  assert.ok(report.checks.some(c => c.ruleId === "CANONICAL.TARGET_ERROR" && c.status === "fail"));
  assert.ok(report.checks.some(c => c.ruleId === "TITLE.DUPLICATE" && c.status === "notice"));
});

test("X-Robots-Tag scopes and meta directives do not mix different agents", async () => {
  const f = fixture({ "/": { body: html('<meta name="robots" content="index">'), xRobotsTags: ["otherbot: noindex", "googlebot: follow"] } });
  const report = await f.run();
  assert.ok(report.checks.some(c => c.ruleId === "INDEX.CONFLICT" && c.status === "pass"));
  const conflict = fixture({ "/": { body: html('<meta name="robots" content="index">'), xRobotsTags: ["googlebot: noindex"] } });
  assert.ok((await conflict.run()).checks.some(c => c.ruleId === "INDEX.CONFLICT" && c.status === "fail"));
});

test("access denial is not claimed as a broken link", async () => {
  const f = fixture({ "/": { body: html("", '<a href="/denied">Denied</a>') }, "/denied": { status: 403 } });
  const report = await f.run();
  assert.ok(report.checks.some(c => c.ruleId === "LINKS.BROKEN" && c.status === "not-evaluated"));
  assert.equal(report.complete, false);
});

test("reports redact query values, omit captured content, and remain valid JSON", async () => {
  const f = fixture({ "/": { body: html('<script type="application/ld+json">{"secret":"private-content-marker"}</script>', '<a href="/query?token=private-query-marker">Query</a>') } });
  const report = await f.run();
  for (const format of ["text", "json"]) {
    const output = render(report, format);
    assert.ok(!output.includes("private-query-marker"));
    assert.ok(!output.includes("private-content-marker"));
    assert.ok(!output.includes("\u001b"));
  }
  assert.equal(JSON.parse(render(report, "json")).version, "0.1.0");
});

test("link and JSON-LD evidence limits are reported rather than silently passing", async () => {
  const f = fixture({ "/": { body: html('<script type="application/ld+json">{}</script>'.repeat(9), '<a href="/next">Link</a>'.repeat(201)) } }, { maxPages: 1 });
  const report = await f.run();
  assert.ok(report.stopped.includes("HTML link limit"));
  assert.ok(report.checks.some(c => c.ruleId === "STRUCTURED_DATA.SYNTAX" && c.status === "not-evaluated"));
});
