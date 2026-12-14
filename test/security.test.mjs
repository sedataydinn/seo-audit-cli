import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { normalizeCrawlUrl, pinDestination, isPublicAddress } from "../dist/url-policy.js";
import { createSafeTransport } from "../dist/transport.js";
import { parseCrawlPolicy } from "../dist/robots.js";
import { parseSitemapXml } from "../dist/sitemap-xml.js";
import { inspectJsonLd } from "../dist/jsonld.js";
import { safeText } from "../dist/report.js";
import { extractHtml } from "../dist/html.js";

test("URL policy blocks private addresses, unusual ports and credentials", () => {
  for (const url of ["http://127.0.0.1/", "http://2130706433/", "http://0x7f000001/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://169.254.169.254/", "http://localhost/", "http://example.internal/", "https://example.com:8443/", "https://u:p@example.com/", "file:///etc/passwd", "https://example.com\\@127.0.0.1/"])
    assert.throws(() => normalizeCrawlUrl(url), url);
  assert.equal(normalizeCrawlUrl("/a#fragment", "https://example.com/"), "https://example.com/a");
  assert.equal(isPublicAddress("168.63.129.16"), false);
});

test("DNS rejects mixed public/private answers and mapped/transition IPv6", async () => {
  await assert.rejects(pinDestination("https://example.com/", async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.1", family: 4 }]));
  for (const address of ["::ffff:93.184.216.34", "2002:5db8:d822::", "2001:db8::1", "fc00::1", "fe80::1"]) assert.equal(isPublicAddress(address), false);
  const pin = await pinDestination("https://example.com/", async () => [{ address: "93.184.216.34", family: 4 }]);
  pin.lookup("example.com", {}, (error, address, family) => { assert.equal(error, null); assert.equal(address, "93.184.216.34"); assert.equal(family, 4); });
});

test("transport pins DNS, caps bytes, does not follow redirects, and ignores environment proxies", async () => {
  const original = http.request, previousProxy = process.env.HTTP_PROXY;
  let resolves = 0, mode = "oversized";
  process.env.HTTP_PROXY = "http://127.0.0.1:9";
  http.request = (url, options) => {
    assert.equal(url.hostname, "example.com");
    assert.deepEqual(options.agent.options.proxyEnv, {});
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.headers["Accept-Encoding"], "identity");
    options.lookup(url.hostname, {}, (_err, address) => assert.equal(address, "93.184.216.34"));
    const req = new EventEmitter();
    req.destroy = error => { if (error) req.emit("error", error); return req; };
    req.end = () => queueMicrotask(() => {
      const res = Readable.from([Buffer.alloc(20)]);
      res.statusCode = mode === "redirect" ? 302 : 200;
      res.headers = { "content-type": "text/html", ...(mode === "redirect" ? { location: "http://127.0.0.1/" } : {}) };
      res.rawHeaders = [];
      req.emit("response", res);
    });
    return req;
  };
  try {
    const transport = createSafeTransport(async () => { resolves++; return [{ address: "93.184.216.34", family: 4 }]; });
    const options = { signal: AbortSignal.timeout(1000), timeoutMs: 500, maxBodyBytes: 10, kind: "page" };
    assert.match((await transport("http://example.com/", options)).error, /byte limit/);
    mode = "redirect";
    const redirect = await transport("http://example.com/", options);
    assert.equal(redirect.statusCode, 302);
    assert.equal(redirect.bytes, 0);
    assert.equal(resolves, 2);
  } finally { http.request = original; if (previousProxy === undefined) delete process.env.HTTP_PROXY; else process.env.HTTP_PROXY = previousProxy; }
});

test("sitemap XML rejects external entities, invalid namespaces and gzip bombs", () => {
  const parse = input => parseSitemapXml(Buffer.from(input), false, new Date("2026-01-01"));
  assert.throws(() => parse('<!DOCTYPE x [<!ENTITY a SYSTEM "file:///secret">]><x/>'));
  assert.throws(() => parse('<urlset xmlns="https://wrong.example/"/>'));
  assert.throws(() => parseSitemapXml(gzipSync(Buffer.alloc(600000, 32)), true, new Date()), /decompressed|byte limit/);
  assert.throws(() => parse('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>&unknown;</loc></url></urlset>'));
});

test("JSON-LD is inspected without executing code or resolving contexts", () => {
  assert.equal(inspectJsonLd('{"@context":"http://127.0.0.1/","@type":"Thing"}').state, "OBSERVED");
  assert.equal(inspectJsonLd('{invalid}').state, "MALFORMED");
  assert.equal(inspectJsonLd("[".repeat(17) + "0" + "]".repeat(17)).state, "LIMITED");
  assert.equal(inspectJsonLd('"' + "x".repeat(17000) + '"').state, "LIMITED");
});

test("HTML honors encoding/base URLs and excludes unsafe URLs and inert metadata", () => {
  const result = extractHtml(Buffer.from('<template><title>Inert</title></template><title>Real</title><base href="/base/"><h1>Heading</h1><a href="a#fragment">Link</a><a href="http://127.0.0.1/">Private</a><script>throw Error("must not run")</script>'), "https://example.com/", "https://example.com", 200);
  assert.equal(result.seoEvidence.title.count, 1);
  assert.deepEqual(result.follow, ["https://example.com/base/a"]);
  assert.equal(result.external.length, 1); // Collected, but never fetched by the crawler.
  assert.equal(safeText("ok\u001b[31m\u202eevil"), "ok[31mevil");
});

test("robots matching decodes unreserved escapes and rejects excessive complexity", () => {
  const policy = parseCrawlPolicy("https://example.com/robots.txt", "User-agent: *\nDisallow: /private\nAllow: /private/public");
  assert.equal(policy.isAllowed("https://example.com/%70rivate"), false);
  assert.equal(policy.isAllowed("https://example.com/private/public"), true);
  assert.throws(() => parseCrawlPolicy("https://example.com/robots.txt", "x\n".repeat(4001)));
});

test("CLI version/help and invalid-input exit codes work without leaking arguments", () => {
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const run = args => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 5000 });
  assert.equal(run(["--version"]).stdout.trim(), "0.1.0");
  assert.equal(run(["--help"]).status, 0);
  for (const args of [[], ["https://name:secret-marker@example.com/"], ["http://127.0.0.1/"], ["https://example.com/", "--max-pages", "101"], ["https://example.com/", "--format", "xml"], ["--unknown", "secret-marker"]]) {
    const result = run(args);
    assert.equal(result.status, 2);
    assert.ok(!(result.stdout + result.stderr).includes("secret-marker"));
  }
});
