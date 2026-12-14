# ForceUpLabs SEO Audit CLI

A small, standalone SEO audit CLI. It runs locally with free, open-source
dependencies and requires no accounts, API keys, paid APIs, or subscriptions.

Version: **0.1.0**. Requires **Node.js 22.12 or later** and npm.

## Run from source

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js https://example.com
```

```sh
# Limit the crawl and emit machine-readable JSON.
node dist/cli.js https://example.com --max-pages 10 --max-requests 40 --format json

# Save the report; exit codes still describe the result.
node dist/cli.js https://example.com --format json > audit.json

node dist/cli.js --help
```

The executable name is `seo-audit` when installed from a local package.

## Checks and output

- Titles and meta descriptions: missing/empty, multiple, suggested lengths, exact duplicates.
- Headings: missing/empty/multiple H1s and H2s before H1.
- Canonical references: invalid/multiple/different targets and known HTTP errors.
- robots.txt: crawler permissions and crawl delays; generic/googlebot meta and HTTP indexing directives.
- Sitemaps: discovery from robots.txt or `/sitemap.xml`, indexes, XML/gzip, duplicate URLs and `lastmod` observations.
- Structured data: JSON-LD syntax and small structural checks.
- Internal links: verified HTTP errors and redirects among requested URLs.

JSON contains `version`, `target`, `complete`, `requests`, `limits`, `stopped`,
`pages`, `checks`, and `summary`. Each check has a `ruleId`, `url`, `status`, and
`message`. Statuses are `pass`, `fail`, `notice`, `not-evaluated`, or
`not-applicable`. Text output lists failures, notices, and unevaluated checks.
There is no overall score. Lengths, heading structure, noindex and canonical
preferences need contextual review; they are not ranking guarantees.

Exit codes: **0** = completed crawl with no failed checks; **1** = completed
crawl with failed checks; **2** = invalid input or a partial/blocked crawl.
For partial crawls, inspect the report even if some checks failed. Individual
checks may be unevaluated in a completed crawl, such as an unfetched canonical.

## Bounds and limitations

Default: 25 page attempts and 100 HTTP requests. Flags permit 1–100 pages and
1–200 requests. Requests include robots, sitemap documents, and redirect hops.
The crawl lasts at most 60 seconds of network scheduling, with 5-second request
timeouts, sequential requests, a minimum 250 ms delay, and longer robots delays.
HTTP 429 stops the run. Redirects remain on the original origin and stop after
five hops. HTTP/HTTPS origin changes are excluded.

Only public HTTP(S) destinations on standard ports are accepted. Each connection
uses validated, pinned DNS; private/reserved addresses, credential URLs, proxy
environment variables, and unsafe redirect targets are blocked. robots.txt
failure fails closed; a missing robots.txt (404/410) permits crawling.

HTML is capped at 512 KiB, robots.txt at 64 KiB, links at 200 per page, and the
URL inventory at 500. Sitemaps allow eight requests, 16 documents, index depth
three, 500 URLs, 256 KiB compressed and 512 KiB decoded per document. XML entities
and DTDs are rejected. JSON-LD allows eight blocks, 16 KiB per block, and bounded
nesting/traversal. Reaching crawl limits makes coverage partial.

External links are not requested. Canonicals are checked against saved
responses without extra fetches. Unvisited, access-denied, timed-out, or
rate-limited targets are not claimed to be broken. JavaScript is not executed;
this is served-HTML analysis, not browser rendering. Compressed page bodies are
rejected; sitemap gzip is supported. JSON-LD contexts are never fetched, and
schema semantics, Microdata, RDFa, and rich-result eligibility are not validated.
Query values are redacted in reports; captured page text and JSON-LD samples
are not included. URL paths can still contain sensitive information.

## Development

```sh
npm test
npm run check:licenses
npm run check:release
```

Tests use synthetic fixtures without network access or databases. CI checks
Node.js 22 and 24, licenses, dependencies, and package contents. The pinned
`css-what` override selects the patched selector parser; rerun tests and license
checks when updating it. After a deliberate dependency update, regenerate
notices with `node scripts/licenses.mjs` and review them.

MIT licensed. Dependency licenses and copyright notices are preserved in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). See
[CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
