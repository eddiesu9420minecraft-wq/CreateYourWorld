// Every outbound HTTP call (GitHub, Resend, Turnstile siteverify, release downloads) goes through here,
// so tests can replace it. Requests always carry `User-Agent: cyw-feedback`.

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

let override: FetchFn | null = null;

/** Test hook: replace outbound fetch (null restores the global fetch). */
export function setOutboundFetch(fn: FetchFn | null): void {
  override = fn;
}

export function outboundFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("User-Agent", "cyw-feedback");
  const finalInit: RequestInit = { ...init, headers, redirect: "manual" };
  return override ? override(url, finalInit) : fetch(url, finalInit);
}

const DOWNLOAD_HOSTS = new Set(["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"]);

/** GET that follows up to 3 redirects, but only between https GitHub download hosts. */
export async function downloadFromGitHub(url: string): Promise<Response> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(current);
    if (u.protocol !== "https:" || !DOWNLOAD_HOSTS.has(u.hostname)) throw new Error("download host not allowed");
    const res = await outboundFetch(current, { method: "GET" });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("Location");
      await res.body?.cancel();
      if (!loc) throw new Error("redirect without location");
      current = new URL(loc, current).toString();
      continue;
    }
    return res;
  }
  throw new Error("too many redirects");
}
