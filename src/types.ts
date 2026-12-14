import type { extractHtml } from "./html.js";

export type CheckStatus = "pass" | "fail" | "notice" | "not-evaluated" | "not-applicable";
export interface Check {
  ruleId: string;
  url: string;
  status: CheckStatus;
  message: string;
}
export interface Page {
  url: string;
  finalUrl: string;
  status: "ok" | "blocked" | "error" | "non-html";
  httpStatus?: number;
  html?: ReturnType<typeof extractHtml>;
  robotsHeaders?: string[];
  headersTruncated?: boolean;
}
export interface Report {
  version: "0.1.0";
  target: string;
  complete: boolean;
  requests: number;
  limits: { maxPages: number; maxRequests: number; durationMs: number };
  stopped: string[];
  pages: { url: string; finalUrl: string; status: Page["status"]; httpStatus?: number }[];
  checks: Check[];
  summary: Record<CheckStatus, number>;
}
