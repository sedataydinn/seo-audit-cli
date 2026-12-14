import { lookup } from "node:dns/promises";
import { isIP, type LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";
import { UrlValidationError, validateAuditUrl } from "./url.js";

export class CrawlPolicyError extends UrlValidationError {}
export function isPublicAddress(address: string): boolean {
  try {
    if (address === "168.63.129.16") return false; // Azure platform virtual service address.
    const parsed = ipaddr.parse(address);
    // Reject mapped/transition IPv6, special-use networks and all non-global v6.
    if (parsed.range() !== "unicast") return false;
    if (parsed.kind() === "ipv6") {
      const ip = parsed as ipaddr.IPv6;
      if (!ip.match(ipaddr.IPv6.parse("2000::"), 3)) return false;
      if (ip.match(ipaddr.IPv6.parse("2001::"), 23)) return false;
    }
    return true;
  } catch {
    return false;
  }
}
export function normalizeCrawlUrl(input: string, base?: string): string {
  if (/[\u0000-\u001f\u007f\\]/.test(input))
    throw new CrawlPolicyError(
      "URL contains forbidden control characters or backslashes.",
    );
  let absolute: string;
  try {
    absolute = base ? new URL(input, base).href : input;
  } catch {
    throw new CrawlPolicyError("Invalid crawl URL.");
  }
  const url = new URL(validateAuditUrl(absolute));
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.port)
    throw new CrawlPolicyError(
      "Only standard HTTP (80) and HTTPS (443) ports are allowed.",
    );
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    (!host.includes(".") && !isIP(host)) ||
    /(^|\.)(localhost|local|internal|home|onion)$/.test(host) ||
    host === "metadata.google.internal"
  )
    throw new CrawlPolicyError("Local or internal hostnames are blocked.");
  if (isIP(host) && !isPublicAddress(host))
    throw new CrawlPolicyError(
      "Private, reserved and non-global IP addresses are blocked.",
    );
  return url.href;
}
export function isInScope(url: string, origin: string) {
  return new URL(url).origin === origin;
}
export type Resolver = (
  hostname: string,
) => Promise<readonly { address: string; family: number }[]>;
export const systemResolver: Resolver = (hostname) =>
  lookup(hostname, { all: true, verbatim: true });

export async function pinDestination(
  input: string,
  resolver: Resolver = systemResolver,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const url = new URL(normalizeCrawlUrl(input));
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    if (signal) {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  const addresses = await Promise.race([
    aborted,
    isIP(hostname)
      ? Promise.resolve([{ address: hostname, family: isIP(hostname) }])
      : Promise.race([
          resolver(hostname),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new CrawlPolicyError("DNS resolution timed out.")),
              5000,
            );
          }),
        ]),
  ]).finally(() => {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  });
  if (
    !addresses.length ||
    addresses.some(
      (item) =>
        !isPublicAddress(item.address) || isIP(item.address) !== item.family,
    )
  )
    throw new CrawlPolicyError("DNS includes a forbidden or invalid address.");
  const pinned = addresses.find((item) => item.family === 4) ?? addresses[0];
  // No second DNS lookup occurs at connection time. Every retry/hop gets a new validated pin.
  const pinnedLookup: LookupFunction = (_hostname, _options, callback) =>
    callback(null, pinned.address, pinned.family);
  return { url, address: pinned.address, lookup: pinnedLookup };
}
