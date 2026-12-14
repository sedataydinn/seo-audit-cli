import type { CheerioAPI } from "cheerio";
import { validateAuditUrl } from "./url.js";

export const SEO_EVIDENCE_VERSION = 1;
export const MAX_SEO_BYTES = 65536;
type TextItem = { text: string; length: number };
export type TextInventory = {
  count: number;
  emptyCount: number;
  items: TextItem[];
  truncated: boolean;
};
export type Reference = {
  raw: string;
  url: string | null;
  invalid: boolean;
  limited: boolean;
  reason: string | null;
};
export interface SeoEvidence {
  version: 1;
  documentUrl: string;
  title: TextInventory;
  description: TextInventory;
  h1: TextInventory;
  h2: TextInventory;
  headings: { firstLevel: number | null; h2BeforeH1: number };
  lang: string | null;
  metaRobots: {
    count: number;
    items: { agent: string; content: string; truncated: boolean }[];
    truncated: boolean;
  };
  canonical: { count: number; items: Reference[]; truncated: boolean };
  hreflang: {
    count: number;
    items: (Reference & { lang: string })[];
    truncated: boolean;
  };
  images: {
    count: number;
    missingAlt: number;
    emptyAlt: number;
    items: { src: string | null; alt: string | null; hasAlt: boolean }[];
    truncated: boolean;
  };
  truncated: boolean;
}
const clean = (text: string) => text.replace(/\s+/g, " ").trim();
export function reference(raw: string | undefined, base: string): Reference {
  const value = raw?.trim() ?? "";
  if (value.length > 2048)
    return {
      raw: value.slice(0, 2048),
      url: null,
      invalid: false,
      limited: true,
      reason: "Reference exceeds evidence limit",
    };
  try {
    if (!value) throw new Error("Missing or empty reference");
    const url = new URL(validateAuditUrl(new URL(value, base).href));
    url.hostname = url.hostname.replace(/\.$/, "");
    return {
      raw: value,
      url: url.href,
      invalid: false,
      limited: false,
      reason: null,
    };
  } catch {
    return {
      raw: value,
      url: null,
      invalid: true,
      limited: false,
      reason: "Invalid, non-HTTP(S), or credential reference",
    };
  }
}
export function collectSeoEvidence(
  $: CheerioAPI,
  documentUrl: string,
  base: string,
): SeoEvidence {
  // Foreign titles and inert template content are not page-level HTML metadata.
  // Memoize ancestor classifications: adversarial depth cannot trigger repeated
  // quadratic parent walks, and no recursive JavaScript traversal is used.
  const active = new WeakMap<object, boolean>();
  function activeNodes(selector: string) {
    return $(selector)
      .toArray()
      .filter((node) => {
        const namespace = (node as typeof node & { namespace?: string })
          .namespace;
        if (namespace && namespace !== "http://www.w3.org/1999/xhtml")
          return false;
        // HTML integration-point descendants (for example foreignObject h1/img)
        // retain their HTML semantics; foreign ancestry alone is not exclusion.
        let current: typeof node | null = node;
        const path: (typeof node)[] = [];
        let result = true;
        while (current) {
          const known = active.get(current);
          if (known !== undefined) {
            result = known;
            break;
          }
          path.push(current);
          const element = current as typeof current & {
            tagName?: string;
          };
          if (element.tagName === "template") {
            result = false;
            break;
          }
          current = current.parent;
        }
        for (const ancestor of path) active.set(ancestor, result);
        return result;
      });
  }
  function inventory(selector: string, attr?: string): TextInventory {
    const nodes = activeNodes(selector);
    let emptyCount = 0;
    const items: TextItem[] = [];
    for (const node of nodes) {
      const text = clean(attr ? ($(node).attr(attr) ?? "") : $(node).text());
      if (!text) emptyCount++;
      if (items.length < (selector === "h1" || selector === "h2" ? 20 : 3))
        items.push({
          text: text.slice(0, 1000),
          length: Array.from(text).length,
        });
    }
    return {
      count: nodes.length,
      emptyCount,
      items,
      truncated:
        nodes.length > items.length ||
        items.some((item) => item.length > Array.from(item.text).length),
    };
  }
  // A bot product token need not end in "bot". Retain bounded named meta declarations,
  // then select only generic robots/the configured agent at evaluation time.
  const metaNodes = activeNodes("meta[name]");
  const canonicals = activeNodes("link[rel]").filter((node) =>
    ($(node).attr("rel") ?? "")
      .toLowerCase()
      .split(/\s+/)
      .includes("canonical"),
  );
  const alternates = activeNodes("link[hreflang][rel]").filter((node) =>
    ($(node).attr("rel") ?? "")
      .toLowerCase()
      .split(/\s+/)
      .includes("alternate"),
  );
  let seenH1 = false,
    h2BeforeH1 = 0;
  const headings = activeNodes("h1,h2");
  for (const node of headings) {
    if ("tagName" in node && node.tagName === "h1") seenH1 = true;
    else if (!seenH1) h2BeforeH1++;
  }
  const imageNodes = activeNodes("img");
  const evidence: SeoEvidence = {
    version: 1,
    documentUrl,
    title: inventory("title"),
    description: inventory('meta[name="description" i]', "content"),
    h1: inventory("h1"),
    h2: inventory("h2"),
    headings: {
      firstLevel: headings.length ? ($(headings[0]).is("h1") ? 1 : 2) : null,
      h2BeforeH1,
    },
    lang: ($("html").attr("lang") ?? "").trim().slice(0, 100) || null,
    metaRobots: {
      count: metaNodes.length,
      items: metaNodes.slice(0, 16).map((node) => ({
        agent: ($(node).attr("name") ?? "").toLowerCase().slice(0, 64),
        content: ($(node).attr("content") ?? "").slice(0, 512),
        truncated:
          ($(node).attr("content") ?? "").length > 512 ||
          ($(node).attr("name") ?? "").length > 64,
      })),
      truncated:
        metaNodes.length > 16 ||
        metaNodes.some(
          (node) =>
            ($(node).attr("content") ?? "").length > 512 ||
            ($(node).attr("name") ?? "").length > 64,
        ),
    },
    canonical: {
      count: canonicals.length,
      items: canonicals
        .slice(0, 8)
        .map((node) => reference($(node).attr("href"), base)),
      truncated: canonicals.length > 8,
    },
    hreflang: {
      count: alternates.length,
      items: alternates.slice(0, 10).map((node) => ({
        ...reference($(node).attr("href"), base),
        lang: ($(node).attr("hreflang") ?? "").slice(0, 64),
      })),
      truncated: alternates.length > 10,
    },
    images: {
      count: imageNodes.length,
      missingAlt: imageNodes.filter((node) => $(node).attr("alt") === undefined)
        .length,
      emptyAlt: imageNodes.filter(
        (node) =>
          $(node).attr("alt") !== undefined &&
          !($(node).attr("alt") ?? "").trim(),
      ).length,
      items: imageNodes.slice(0, 25).map((node) => ({
        src: reference($(node).attr("src"), base).url?.slice(0, 1024) ?? null,
        alt: $(node).attr("alt")?.slice(0, 256) ?? null,
        hasAlt: $(node).attr("alt") !== undefined,
      })),
      truncated:
        imageNodes.length > 25 ||
        imageNodes.some(
          (node) =>
            ($(node).attr("alt") ?? "").length > 256 ||
            ($(node).attr("src") ?? "").length > 1024,
        ),
    },
    truncated: false,
  };
  // Retain total/empty/missing counts even when sampled text/reference arrays must shrink.
  const inventories = [
    evidence.images,
    evidence.hreflang,
    evidence.h1,
    evidence.h2,
    evidence.canonical,
    evidence.metaRobots,
    evidence.title,
    evidence.description,
  ];
  while (Buffer.byteLength(JSON.stringify(evidence)) > MAX_SEO_BYTES) {
    const largest = inventories
      .filter((item) => item.items.length)
      .sort(
        (a, b) =>
          JSON.stringify(b.items).length - JSON.stringify(a.items).length,
      )[0];
    if (!largest) throw new Error("SEO evidence exceeds safe bound");
    largest.items.pop();
    largest.truncated = true;
  }
  evidence.truncated = inventories.some((item) => item.truncated);
  return evidence;
}

export interface ResponseHeadersEvidence {
  version: 1;
  xRobotsTags: string[];
  truncated: boolean;
}
export function captureResponseHeaders(
  lines: readonly string[],
): ResponseHeadersEvidence {
  return {
    version: 1,
    xRobotsTags: lines.slice(0, 16).map((line) => line.slice(0, 1024)),
    truncated: lines.length > 16 || lines.some((line) => line.length > 1024),
  };
}
