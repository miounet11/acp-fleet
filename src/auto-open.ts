import { hostsHasDomain, openBrowser, resolveOpenUrl } from "./domain.js";
import { backendFromRuntime } from "./ui-runtime.js";
import { sleep } from "./util.js";

export interface AutoOpenContext {
  noOpen?: boolean;
  requireTty?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  isTty?: boolean;
}

export interface WaitForDashboardOptions {
  timeoutMs?: number;
  intervalMs?: number;
  home?: string;
  hostsFile?: string;
  hostname?: string;
}

function flagEnabled(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && normalized !== "0" && normalized !== "false" && normalized !== "no";
}

export function isDesktopSession(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "darwin") return true;
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

export function shouldAutoOpen(context: AutoOpenContext = {}): boolean {
  const env = context.env ?? process.env;
  if (context.noOpen) return false;
  if (flagEnabled(env.ACP_FLEET_NO_OPEN)) return false;
  if (env.CI !== undefined && !["", "0", "false", "no"].includes(env.CI.trim().toLowerCase())) return false;
  if (env.SSH_CONNECTION) return false;
  if (!isDesktopSession(env, context.platform ?? process.platform)) return false;
  if (context.requireTty && !(context.isTty ?? Boolean(process.stdout.isTTY || process.stdin.isTTY))) return false;
  return true;
}

export function dashboardCandidateUrls(options: WaitForDashboardOptions = {}): string[] {
  const hostname = options.hostname ?? "clavue";
  const urls: string[] = [];
  if (hostsHasDomain(hostname, options.hostsFile)) urls.push(`http://${hostname}`);
  const runtime = backendFromRuntime(options.home);
  urls.push(runtime.url);
  if (!urls.includes("http://127.0.0.1:4310")) urls.push("http://127.0.0.1:4310");
  return [...new Set(urls)];
}

export async function urlResponds(url: string, timeoutMs = 800): Promise<boolean> {
  try {
    const target = new URL("/api/health", url.endsWith("/") ? url : `${url}/`);
    const response = await fetch(target, { signal: AbortSignal.timeout(timeoutMs) });
    return response.ok;
  } catch {
    return false;
  }
}

export async function waitForDashboard(options: WaitForDashboardOptions = {}): Promise<string | null> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const intervalMs = options.intervalMs ?? 200;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    for (const url of dashboardCandidateUrls(options)) {
      if (await urlResponds(url)) return url;
    }
    if (Date.now() + intervalMs > deadline) break;
    await sleep(intervalMs);
  }
  return null;
}

export async function maybeAutoOpenDashboard(
  context: AutoOpenContext & WaitForDashboardOptions & { waitMs?: number } = {},
): Promise<{ opened: boolean; url?: string; reason?: string }> {
  if (!shouldAutoOpen(context)) {
    return { opened: false, reason: "skipped" };
  }
  const readyUrl =
    (context.waitMs ?? 0) > 0
      ? await waitForDashboard({ ...context, timeoutMs: context.waitMs })
      : resolveOpenUrl({ home: context.home, hostsFile: context.hostsFile, hostname: context.hostname }).url;
  if (!readyUrl) return { opened: false, reason: "not-ready" };
  if ((context.waitMs ?? 0) <= 0 && !(await urlResponds(readyUrl))) {
    const fallback = await waitForDashboard({ ...context, timeoutMs: 1500 });
    if (!fallback) return { opened: false, reason: "not-ready" };
    openBrowser(fallback);
    return { opened: true, url: fallback };
  }
  openBrowser(readyUrl);
  return { opened: true, url: readyUrl };
}
