import { gunzipSync } from "node:zlib";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { normalizeCrawlUrl, isInScope } from "./url-policy.js";

export const SITEMAP_LIMITS = {
  requests: 8,
  documents: 16,
  depth: 3,
  entries: 500,
  compressedBytes: 262144,
  xmlBytes: 524288,
  xmlDepth: 24,
  tokens: 20000,
  sources: 4000,
} as const;
export interface SitemapEntry {
  loc: string;
  lastmod: string | null;
  lastmodIssue: string | null;
}
export interface SitemapXml {
  type: "urlset" | "sitemapindex";
  entries: SitemapEntry[];
  duplicateCount: number;
  truncated: boolean;
}
const NS = "http://www.sitemaps.org/schemas/sitemap/0.9";
export class SitemapInputError extends Error {
  constructor(
    message: string,
    readonly outcome: "UNSUPPORTED" | "LIMITED",
  ) {
    super(message);
  }
}
type Node = { [key: string]: Node[] | string | Record<string, string> };
const local = (name: string) => name.split(":").at(-1)!;
export function sitemapReference(raw: string, origin: string) {
  if (raw.length > 2048 || !/^https?:\/\//i.test(raw))
    throw new Error(
      "Sitemap loc must be an absolute HTTP(S) URL within 2048 characters.",
    );
  const url = normalizeCrawlUrl(raw);
  if (!isInScope(url, origin))
    throw new Error(
      "Off-origin sitemap reference excluded by local crawl policy.",
    );
  return url;
}
export function lastmodIssue(value: string, now: Date) {
  if (
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(
      value,
    )
  )
    return "Unsupported lastmod format";
  const date = new Date(value);
  const calendar = new Date(value.slice(0, 10) + "T00:00:00Z");
  if (
    !Number.isFinite(date.getTime()) ||
    !Number.isFinite(calendar.getTime()) ||
    calendar.toISOString().slice(0, 10) !== value.slice(0, 10)
  )
    return "Invalid lastmod calendar value";
  return date.getTime() > now.getTime() + 86400000
    ? "lastmod is more than 24 hours after this discovery run"
    : null;
}
export function parseSitemapXml(
  body: Buffer,
  gzip: boolean,
  now: Date,
): SitemapXml {
  if (body.length > SITEMAP_LIMITS.compressedBytes)
    throw new SitemapInputError(
      "Sitemap wire body exceeds byte limit",
      "LIMITED",
    );
  let decoded: Buffer;
  try {
    decoded =
      gzip || (body[0] === 0x1f && body[1] === 0x8b)
        ? gunzipSync(body, { maxOutputLength: SITEMAP_LIMITS.xmlBytes })
        : body;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ERR_BUFFER_TOO_LARGE"
    )
      throw new SitemapInputError(
        "Sitemap decompressed body exceeds byte limit",
        "LIMITED",
      );
    throw error;
  }
  if (decoded.length > SITEMAP_LIMITS.xmlBytes)
    throw new SitemapInputError(
      "Sitemap decompressed body exceeds byte limit",
      "LIMITED",
    );
  const text = new TextDecoder("utf-8", { fatal: true }).decode(decoded);
  // Defense-in-depth rejection, not the XML parser: no DTD/entity declaration is ever processed.
  if (/<!DOCTYPE|<!ENTITY/i.test(text))
    throw new SitemapInputError(
      "DTD/entity declarations are not supported",
      "UNSUPPORTED",
    );
  if (/^\s*<\?xml[^?]*encoding\s*=\s*["'](?!utf-8["'])/i.test(text))
    throw new SitemapInputError("Only UTF-8 XML is supported", "UNSUPPORTED");
  const valid = XMLValidator.validate(text);
  if (valid !== true)
    throw new Error(`Malformed XML: ${valid.err.msg.slice(0, 180)}`);
  // Linear entity-declaration guard complements the non-validating namespace parser.
  // Skip comments/CDATA without backtracking or resolving any external resource.
  let entityCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      if (end < 0) throw new Error("Unclosed XML comment");
      i = end + 2;
      continue;
    }
    if (text.startsWith("<![CDATA[", i)) {
      const end = text.indexOf("]]>", i + 9);
      if (end < 0) throw new Error("Unclosed CDATA");
      i = end + 2;
      continue;
    }
    if (text[i] !== "&") continue;
    if (++entityCount > 20000)
      throw new SitemapInputError(
        "XML entity token budget exceeded",
        "LIMITED",
      );
    const end = text.indexOf(";", i + 1);
    if (end < 0 || end - i > 32)
      throw new Error("Unsupported XML entity reference");
    const entity = text.slice(i + 1, end);
    if (!["amp", "lt", "gt", "apos", "quot"].includes(entity)) {
      if (!/^#(?:[0-9]+|x[0-9a-fA-F]+)$/.test(entity))
        throw new Error("Undeclared XML entity reference");
      const cp = entity.startsWith("#x")
        ? parseInt(entity.slice(2), 16)
        : Number(entity.slice(1));
      if (
        ![9, 10, 13].includes(cp) &&
        !(cp >= 32 && cp <= 0xd7ff) &&
        !(cp >= 0xe000 && cp <= 0xfffd) &&
        !(cp >= 0x10000 && cp <= 0x10ffff)
      )
        throw new Error("Invalid XML character reference");
    }
    i = end;
  }
  let tokens = 0;
  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    parseTagValue: false,
    parseAttributeValue: false,
    // FXP gates numeric character decoding behind this option. The linear guard
    // above permits only the five XML names and valid XML numeric references.
    htmlEntities: true,
    maxNestedTags: SITEMAP_LIMITS.xmlDepth,
    processEntities: {
      maxEntitySize: 2048,
      maxExpansionDepth: 2,
      maxTotalExpansions: 20000,
      maxExpandedLength: SITEMAP_LIMITS.xmlBytes,
    },
    updateTag: () => {
      if (++tokens > SITEMAP_LIMITS.tokens)
        throw new SitemapInputError("XML token budget exceeded", "LIMITED");
      return true;
    },
    tagValueProcessor: (_name, value) => {
      if (value.length > 2048)
        throw new SitemapInputError(
          "XML element text exceeds limit",
          "LIMITED",
        );
      return value;
    },
  });
  let parsed: Node[];
  try {
    parsed = parser.parse(text) as Node[];
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "Maximum nested tags exceeded"
    )
      throw new SitemapInputError(error.message, "LIMITED");
    throw error;
  }
  const elements = (nodes: Node[]) =>
    nodes.flatMap((n) =>
      Object.keys(n)
        .filter((k) => !k.startsWith("?") && !k.startsWith("#") && k !== ":@")
        .map((key) => ({
          key,
          children: n[key] as Node[],
          attrs: (n[":@"] ?? {}) as Record<string, string>,
        })),
    );
  const roots = elements(parsed);
  const stack = roots.map((element) => ({
    element,
    inherited: {
      "@_xmlns:xml": "http://www.w3.org/XML/1998/namespace",
    } as Record<string, string>,
  }));
  while (stack.length) {
    const { element, inherited } = stack.pop()!;
    const bindings = { ...inherited, ...element.attrs };
    const names = [
      element.key,
      ...Object.keys(element.attrs).map((k) => k.replace(/^@_/, "")),
    ];
    for (const name of names)
      if (
        name.includes(":") &&
        !name.startsWith("xmlns:") &&
        !bindings[`@_xmlns:${name.split(":")[0]}`]
      )
        throw new Error("Unbound XML namespace prefix");
    for (const child of elements(element.children))
      stack.push({ element: child, inherited: bindings });
  }
  if (
    roots.length !== 1 ||
    !["urlset", "sitemapindex"].includes(local(roots[0].key))
  )
    throw new SitemapInputError(
      "Unsupported sitemap root; expected urlset or sitemapindex",
      "UNSUPPORTED",
    );
  const root = roots[0],
    prefix = root.key.includes(":") ? root.key.split(":")[0] : "";
  const xmlns = root.attrs[prefix ? `@_xmlns:${prefix}` : "@_xmlns"];
  if (xmlns !== NS)
    throw new SitemapInputError(
      "Unsupported or missing sitemap namespace",
      "UNSUPPORTED",
    );
  const type = local(root.key) as SitemapXml["type"],
    entries: SitemapEntry[] = [],
    seen = new Set<string>();
  let duplicateCount = 0,
    truncated = false;
  const namespace = (
    name: string,
    attrs: Record<string, string>,
    inherited: Record<string, string>,
  ) => {
    const p = name.includes(":") ? name.split(":")[0] : "";
    return (
      attrs[p ? `@_xmlns:${p}` : "@_xmlns"] ??
      inherited[p ? `@_xmlns:${p}` : "@_xmlns"]
    );
  };
  for (const item of elements(root.children)) {
    if (namespace(item.key, item.attrs, root.attrs) !== NS) continue; // extension inventory isn't page loc inventory
    if (local(item.key) !== (type === "urlset" ? "url" : "sitemap"))
      throw new Error("Unexpected sitemap child structure");
    const declarations = elements(item.children),
      attrs = { ...root.attrs, ...item.attrs };
    const locs = declarations.filter(
      (d) => local(d.key) === "loc" && namespace(d.key, d.attrs, attrs) === NS,
    );
    const mods = declarations.filter(
      (d) =>
        local(d.key) === "lastmod" && namespace(d.key, d.attrs, attrs) === NS,
    );
    if (locs.length !== 1 || mods.length > 1)
      throw new Error("Each entry requires one loc and at most one lastmod");
    const scalar = (nodes: Node[]) => {
      if (elements(nodes).length)
        throw new Error(
          "Nested markup is not supported in sitemap loc/lastmod",
        );
      return nodes
        .map((n) => (typeof n["#text"] === "string" ? n["#text"] : ""))
        .join("")
        .trim();
    };
    const loc = scalar(locs[0].children),
      lastmod = mods.length ? scalar(mods[0].children) : null;
    if (!loc || loc.length > 2048) throw new Error("Missing/oversized loc");
    let key = loc;
    try {
      key = normalizeCrawlUrl(loc);
    } catch {
      /* retained as excluded reference during ingestion */
    }
    if (seen.has(key)) {
      duplicateCount++;
      continue;
    }
    seen.add(key);
    if (entries.length >= SITEMAP_LIMITS.entries) {
      truncated = true;
      continue;
    }
    entries.push({
      loc,
      lastmod,
      lastmodIssue: lastmod === null ? null : lastmodIssue(lastmod, now),
    });
  }
  return { type, entries, duplicateCount, truncated };
}

export function robotsSitemaps(body: string, maximum = 16) {
  return [
    ...new Set(
      body.split(/\r\n|\n|\r/).flatMap((line) => {
        const match = /^\s*sitemap\s*:\s*(.*?)\s*(?:#.*)?$/i.exec(line);
        return match ? [match[1]] : [];
      }),
    ),
  ].slice(0, maximum);
}
