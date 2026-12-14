export class UrlValidationError extends Error {}

/** Pure validation: deliberately performs no DNS lookups or network requests. */
export function validateAuditUrl(input: unknown): string {
  if (typeof input !== "string" || !input.trim() || input.length > 2048) {
    throw new UrlValidationError(
      "Enter a full website URL of up to 2,048 characters.",
    );
  }
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new UrlValidationError(
      "Enter a valid URL, including https:// or http://.",
    );
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname) {
    throw new UrlValidationError(
      "Only HTTP and HTTPS website URLs are supported.",
    );
  }
  if (url.username || url.password) {
    throw new UrlValidationError(
      "URLs containing credentials are not supported.",
    );
  }
  url.hash = "";
  return url.href;
}
