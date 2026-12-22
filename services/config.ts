/**
 * Resolving the backend base URL.
 *
 * On a phone, `localhost` is the phone. The backend runs on the developer's
 * laptop, so the app needs that laptop's LAN address. Resolution order:
 *
 *   1. a host the user typed on the home screen (survives for the session)
 *   2. EXPO_PUBLIC_AURA_API_URL / extra.auraApiUrl from the Expo config
 *   3. the Expo dev-server host — in Expo Go this is already the laptop's LAN
 *      IP, so we reuse it and swap in the API port
 *   4. http://localhost:8200, which only works in the web/simulator case
 */

import Constants from "expo-constants";

export const API_PORT = 8200;
export const API_PREFIX = "/api/v1";

let overrideBaseUrl: string | null = null;

/**
 * Anything reaching us from the Expo config or process.env is unvalidated at
 * runtime, whatever its declared type says. `extra: { auraApiUrl: null }` in
 * app.json, for instance, resolves to `{}` — truthy, and with no `.trim`.
 */
function asHostString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function normalize(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

/** Host:port the Expo dev server is being served from, e.g. "192.168.1.10:8081". */
function expoHostUri(): string | null {
  const config = Constants.expoConfig as Record<string, unknown> | null;
  const legacy = (Constants as unknown as { expoGoConfig?: Record<string, unknown> })
    .expoGoConfig;
  return asHostString(config?.hostUri) ?? asHostString(legacy?.debuggerHost);
}

function fromExpoHost(): string | null {
  const hostUri = expoHostUri();
  if (!hostUri) return null;
  const host = hostUri.split(":")[0];
  if (!host) return null;
  return `http://${host}:${API_PORT}`;
}

function fromEnv(): string | null {
  const extra = Constants.expoConfig?.extra as Record<string, unknown> | undefined;
  const raw =
    asHostString(process.env.EXPO_PUBLIC_AURA_API_URL) ?? asHostString(extra?.auraApiUrl);
  return raw ? normalize(raw) : null;
}

/** Root of the backend, without the /api/v1 prefix. */
export function getApiOrigin(): string {
  return overrideBaseUrl ?? fromEnv() ?? fromExpoHost() ?? `http://localhost:${API_PORT}`;
}

/** Base URL including the versioned prefix. */
export function getApiBaseUrl(): string {
  return `${getApiOrigin()}${API_PREFIX}`;
}

/**
 * Turn what someone typed into an origin, or null when it cannot be a host.
 *
 * A pasted path is dropped, since the API prefix is added later. A bare host
 * with no port is almost always meant to hit the API port — but an https
 * address is a tunnel or a proxy, and those answer on 443. Adding :8200 to one
 * made every tunnel unreachable.
 */
function toOrigin(value: string): string | null {
  const match = normalize(value).match(
    /^(https?):\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?(?:[/?#].*)?$/i,
  );
  if (!match) return null;

  const scheme = match[1].toLowerCase();
  const host = match[2];
  if (match[3] !== undefined) {
    const port = Number(match[3]);
    return port >= 1 && port <= 65_535 ? `${scheme}://${host}:${port}` : null;
  }
  return scheme === "https" ? `https://${host}` : `http://${host}:${API_PORT}`;
}

/** Whether `setApiOrigin` would accept this. Empty is valid: it means automatic. */
export function isValidHost(value: string): boolean {
  return asHostString(value) === null || toOrigin(value) !== null;
}

/**
 * Point the app at a different backend at runtime. Accepts a bare host
 * ("192.168.1.10"), host:port, or a full URL. Pass null to fall back to
 * automatic resolution. Anything that is not a host leaves the setting alone.
 */
export function setApiOrigin(value: string | null): string {
  const host = asHostString(value);
  if (host === null) {
    overrideBaseUrl = null;
    return getApiOrigin();
  }

  overrideBaseUrl = toOrigin(host) ?? overrideBaseUrl;
  return getApiOrigin();
}

/** True when the user has pinned a host by hand. */
export function hasApiOriginOverride(): boolean {
  return overrideBaseUrl !== null;
}
