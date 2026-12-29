/**
 * Kasaro residential proxies.
 *
 * Kasaro hands an account one gateway and puts the route in the proxy
 * *username*: `v1_sticky_session_maps-1a2b3c4d-1_countries_US`, with the
 * `rp1_...` key as the password. There is no pool of proxies to fetch and a
 * proxy key is not a management token, so a job builds its own URLs here —
 * one sticky session per rotation slot, which keeps its exit while that exit
 * stays online and lets a resumed job land back on the same ones.
 *
 * Grammar, targets and limits: https://kasaro.com/docs/reference/username-reference
 */

/** The gateway the Kasaro docs assign. Never invent another host or port. */
export const KASARO_HOST = "proxy.kasaro.com";
/** Plain HTTP proxying (also carries CONNECT tunnels and TLS destinations). */
export const KASARO_PORT = 9876;

/** What one job needs to build its pool: the opened secret plus the route. */
export interface KasaroRoute {
  /** The complete `rp1_...` secret, opened from its sealed copy. The proxy password. */
  key: string;
  /** Targeting as typed in Settings: "US", "US,GB", "US-IL" or "region:EU". */
  target: string;
  /** Sticky sessions a job gets, 1 to 8. */
  sessions: number;
}

/** Beyond this the pool is a mistake, not a rotation set. */
export const MAX_KASARO_SESSIONS = 8;

export function clampSessions(v: unknown): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, MAX_KASARO_SESSIONS);
}

/** Kasaro's five region codes. Only these are accepted after "region:". */
const REGIONS = new Set(["NA", "SA", "AF", "AS", "EU"]);
const COUNTRY = /^[A-Z]{2}$/;
/** ISO 3166-2 style: a country code, a hyphen, one to three letters or digits. */
const STATE = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** The username is a routing instruction of at most 255 UTF-8 bytes. */
function mustFit(username: string, hint: string): void {
  if (bytes(username) > 255)
    throw new Error(`That Kasaro route is longer than the 255 bytes the gateway accepts. ${hint}`);
}

/**
 * Targeting text into the username's clauses, or a message saying what to fix.
 *
 * A hyphen without "region:" is a state and a bare two-letter word is always a
 * country, because NA, SA, AF and AS name countries in the very list where they
 * also name continents — guessing wrong sends the whole job across the world.
 * Values are sorted so one target string always yields one username: reusing a
 * live session id under a different policy is refused with 409 session_conflict.
 */
export function targetClauses(target: string): string {
  const regions = new Set<string>();
  const countries = new Set<string>();
  const states = new Set<string>();
  for (const raw of target.toUpperCase().split(/[,;\s]+/)) {
    const token = raw.trim();
    if (!token) continue;
    if (token.startsWith("REGION:")) {
      for (const r of token.slice(7).split("-")) {
        if (!REGIONS.has(r))
          throw new Error(
            `"${r}" is not a Kasaro region. Use NA, SA, AF, AS or EU after "region:", or a country code.`
          );
        regions.add(r);
      }
    } else if (token === "UK") {
      throw new Error('Kasaro uses ISO country codes: write "GB", not "UK".');
    } else if (token === "EU") {
      throw new Error('"EU" is a region, not a country. Write "region:EU", or list the countries.');
    } else if (STATE.test(token)) states.add(token);
    else if (COUNTRY.test(token)) countries.add(token);
    else
      throw new Error(
        `"${token}" is not a Kasaro target. Use a country ("US" or "US,GB"), a state ("US-IL"), or a region ("region:EU").`
      );
  }
  const clauses: string[] = [];
  if (regions.size) clauses.push(`_regions_${[...regions].sort().join("-")}`);
  if (countries.size) clauses.push(`_countries_${[...countries].sort().join(",")}`);
  if (states.size) clauses.push(`_states_${[...states].sort().join(",")}`);
  const joined = clauses.join("");
  mustFit(`v1_sticky_session_maps-00000000-1${joined}`, "Fewer countries, or one region instead.");
  return joined;
}

/** `maps-<job>-<n>` — the grammar allows letters, digits, dots and hyphens only. */
export function sessionPart(jobId: string, n: number): string {
  return `maps-${jobId.replace(/[^A-Za-z0-9.]/g, "").slice(0, 8) || "job"}-${n}`;
}

/**
 * A route as a URL leaves it.
 *
 * `encodeURIComponent` keeps the comma that separates Kasaro's country list,
 * which a URL parser is free to read as a delimiter, so it goes out escaped;
 * parseProxy decodes it back before handing the username to Chromium.
 */
function encodeRoute(username: string): string {
  return encodeURIComponent(username).replace(/,/g, "%2C").replace(/;/g, "%3B");
}

function credentials(key: string): string {
  const secret = key.trim();
  if (!secret)
    throw new Error(
      "Kasaro is switched on but no key is saved. Paste the full rp1_... secret in Settings → Proxies, or switch it off to scan direct."
    );
  if (/\s/.test(secret))
    throw new Error(
      "The saved Kasaro key has whitespace in it. Paste the complete secret again, without spaces or a line break."
    );
  const pass = encodeRoute(secret);
  if (bytes(pass) > 255)
    throw new Error("The Kasaro key is longer than the 255 bytes the gateway accepts.");
  return pass;
}

/**
 * The usernames a run gets, key-free, so one can be shown without leaking it.
 *
 * Empty target means anywhere Kasaro has an exit. Throws when the key or the
 * target is unusable, so a job never quietly falls back to the connection the
 * user was trying to hide.
 */
export function kasaroSessions(
  route: Pick<KasaroRoute, "target" | "sessions">,
  jobId: string
): string[] {
  const clauses = targetClauses(route.target);
  return Array.from({ length: clampSessions(route.sessions) }, (_, i) => {
    const username = `v1_sticky_session_${sessionPart(jobId, i + 1)}${clauses}`;
    mustFit(username, "Shorten the target list.");
    return username;
  });
}

export function kasaroProxies(route: KasaroRoute, jobId: string): string[] {
  const pass = credentials(route.key);
  return kasaroSessions(route, jobId).map(
    (username) => `http://${encodeRoute(username)}:${pass}@${KASARO_HOST}:${KASARO_PORT}`
  );
}

/**
 * The job id a connect check borrows routes from.
 *
 * A check builds the same sessions a job would, under an id no job can produce,
 * so a probe binding never meets a scan's binding for the same session name —
 * which the gateway refuses with 409 session_conflict.
 */
export const KASARO_PROBE_ID = "connect-probe";
