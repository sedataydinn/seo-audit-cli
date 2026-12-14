import { load } from "cheerio";
import { decodeBuffer } from "encoding-sniffer";
import { inspectJsonLd } from "./jsonld.js";
import { isInScope, normalizeCrawlUrl } from "./url-policy.js";
import { validateAuditUrl } from "./url.js";
import { collectSeoEvidence } from "./evidence.js";

export function extractHtml(
  body: Buffer,
  finalUrl: string,
  origin: string,
  maxLinks: number,
  headerRobots = "",
  contentType = "",
) {
  const charset = /charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType)?.[1];
  // Decode once with the same sniffing/transport precedence formerly used by loadBuffer.
  const source = decodeBuffer(body, {
    defaultEncoding: "utf-8",
    transportLayerEncodingLabel: charset,
  });
  const $ = load(source, { sourceCodeLocationInfo: true });
  const metadataRobots = $("meta[name]")
    .toArray()
    .filter((node) =>
      /^(robots|seo-audit-cli)$/i.test($(node).attr("name") ?? ""),
    )
    .map((node) => $(node).attr("content") ?? "")
    .join(",");
  const nofollow = /\b(nofollow|none)\b/i.test(
    headerRobots + "," + metadataRobots,
  );
  const internal = new Set<string>(),
    external = new Set<string>(),
    follow = new Set<string>();
  let base = finalUrl;
  try {
    base = validateAuditUrl(
      new URL($("base[href]").first().attr("href") ?? finalUrl, finalUrl).href,
    );
  } catch {
    /* Ignore invalid base URLs. */
  }
  const occurrences = new Map<string, number>();
  const anchors = $("a[href]").toArray();
  for (const node of anchors.slice(0, maxLinks)) {
    try {
      const evidenceUrl = new URL(
        validateAuditUrl(new URL($(node).attr("href") ?? "", base).href),
      );
      evidenceUrl.hostname = evidenceUrl.hostname.replace(/\.$/, "");
      const url = evidenceUrl.href;
      if (isInScope(url, origin)) {
        internal.add(url);
        occurrences.set(url, (occurrences.get(url) ?? 0) + 1);
        if (!nofollow && !/\bnofollow\b/i.test($(node).attr("rel") ?? ""))
          follow.add(normalizeCrawlUrl(url));
      } else external.add(url);
    } catch {
      /* Non-web and unsafe destinations are never queued. */
    }
  }
  const title =
    $("title").first().text().replace(/\s+/g, " ").trim().slice(0, 1000) ||
    undefined;
  const scripts = $('script[type="application/ld+json" i]').toArray()
    .filter(node => !$(node).parents("template").length);
  return {
    title,
    jsonLd: {
      count: scripts.length,
      blocks: scripts.slice(0, 8).map(node => inspectJsonLd($(node).text())),
      truncated: scripts.length > 8,
    },
    internal: [...internal],
    htmlLinkEvidence: {
      version: 1,
      sourceUrl: finalUrl,
      totalAnchors: anchors.length,
      inspectedAnchors: Math.min(anchors.length, maxLinks),
      truncated: anchors.length > maxLinks,
      destinations: [...occurrences].map(([url, count]) => ({ url, count })),
    },
    external: [...external],
    follow: [...follow],
    nofollow,
    linksTruncated: anchors.length > maxLinks,
    seoEvidence: collectSeoEvidence(
      $,
      finalUrl,
      base,
    ),
  };
}
