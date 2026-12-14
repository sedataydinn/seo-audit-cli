import http from "node:http";
import https from "node:https";
import { performance } from "node:perf_hooks";
import { pinDestination, type Resolver } from "./url-policy.js";
import { USER_AGENT } from "./config.js";

export interface CrawlResponse {
  url: string;
  statusCode: number;
  headers: Record<string, string | undefined>;
  body: Buffer;
  bytes: number;
  responseTimeMs: number;
  xRobotsTags?: string[];
  error?: string;
}
export interface TransportOptions {
  signal: AbortSignal;
  timeoutMs: number;
  maxBodyBytes: number;
  kind: "robots" | "page" | "sitemap";
}
export type CrawlTransport = (
  url: string,
  options: TransportOptions,
) => Promise<CrawlResponse>;

/** Single-hop direct transport. Never uses fetch, global agents, redirects or proxy environment variables. */
export function createSafeTransport(resolver?: Resolver): CrawlTransport {
  return async (input, options) => {
    options.signal.throwIfAborted();
    const started = performance.now();
    const deadline = AbortSignal.timeout(options.timeoutMs);
    const signal = AbortSignal.any([options.signal, deadline]);
    const pinned = await pinDestination(input, resolver, signal);
    signal.throwIfAborted();
    const secure = pinned.url.protocol === "https:";
    // Explicit empty proxyEnv also blocks Node's opt-in environment proxy support.
    const agentOptions = { keepAlive: false, proxyEnv: {} };
    const agent = secure
      ? new https.Agent(agentOptions)
      : new http.Agent(agentOptions);
    return new Promise<CrawlResponse>((resolve, reject) => {
      let settled = false;
      let response: CrawlResponse | undefined;
      const requestOptions = {
        method: "GET",
        agent,
        lookup: pinned.lookup,
        autoSelectFamily: false,
        rejectUnauthorized: true,
        signal,
        maxHeaderSize: 16384,
        headers: {
          "User-Agent": USER_AGENT,
          Accept:
            options.kind === "robots"
              ? "text/plain"
              : options.kind === "sitemap"
                ? "application/xml,text/xml,application/gzip"
                : "text/html,application/xhtml+xml",
          "Accept-Encoding": "identity",
          Connection: "close",
        },
      };
      const request = (secure ? https : http).request(
        pinned.url,
        requestOptions,
      );
      const timer = setTimeout(
        () =>
          request.destroy(new Error("Request exceeded wall-clock timeout.")),
        Math.max(1, options.timeoutMs - (performance.now() - started)),
      );
      function finish(error?: Error) {
        if (settled) return;
        if (deadline.aborted && !options.signal.aborted)
          error = new Error("Request exceeded wall-clock timeout.");
        settled = true;
        clearTimeout(timer);
        agent.destroy();
        if (response) {
          response.responseTimeMs = Math.round(performance.now() - started);
          if (error) response.error = error.message;
          resolve(response);
        } else reject(error ?? new Error("No HTTP response received."));
      }
      request.on("error", finish);
      request.on("upgrade", (_res, socket) => {
        socket.destroy();
        finish(new Error("Protocol upgrades are not supported."));
      });
      request.on("response", (res) => {
        response = {
          url: input,
          statusCode: res.statusCode ?? 0,
          headers: Object.fromEntries(
            Object.entries(res.headers).map(([key, value]) => [
              key,
              Array.isArray(value) ? value.join(", ") : value,
            ]),
          ),
          body: Buffer.alloc(0),
          bytes: 0,
          responseTimeMs: 0,
          xRobotsTags: res.rawHeaders
            ? res.rawHeaders.flatMap((value, index, all) =>
                index % 2 === 0 && value.toLowerCase() === "x-robots-tag"
                  ? [all[index + 1]]
                  : [],
              )
            : res.headers["x-robots-tag"]
              ? [String(res.headers["x-robots-tag"])]
              : [],
        };
        const earlyStop = () => {
          finish();
          res.destroy();
        };
        if (
          (response.statusCode >= 300 && response.statusCode < 400) ||
          response.statusCode === 429 ||
          response.statusCode === 401 ||
          response.statusCode === 403 ||
          (options.kind === "sitemap" &&
            (response.statusCode < 200 || response.statusCode >= 400))
        ) {
          earlyStop();
          return;
        }
        if (
          options.kind === "page" &&
          !/^(text\/html|application\/xhtml\+xml)(;|$)/i.test(
            response.headers["content-type"] ?? "",
          )
        ) {
          earlyStop();
          return;
        }
        if (
          response.headers["content-encoding"] &&
          response.headers["content-encoding"] !== "identity" &&
          !(
            options.kind === "sitemap" &&
            response.headers["content-encoding"] === "gzip"
          )
        ) {
          finish(new Error("Compressed bodies are not accepted."));
          res.destroy();
          return;
        }
        if (Number(response.headers["content-length"]) > options.maxBodyBytes) {
          finish(new Error("Response body exceeds byte limit."));
          res.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          if (!response || settled) return;
          response.bytes += chunk.length;
          if (response.bytes > options.maxBodyBytes) {
            finish(new Error("Response body exceeds byte limit."));
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (response && !settled) response.body = Buffer.concat(chunks);
          finish();
        });
        res.on("error", finish);
        res.on("aborted", () =>
          finish(new Error("Response body was interrupted.")),
        );
      });
      request.end();
    });
  };
}
