import { describe, expect, it } from "vitest";
import {
  clampSessions,
  kasaroProxies,
  kasaroSessions,
  KASARO_HOST,
  KASARO_PORT,
  KASARO_PROBE_ID,
  MAX_KASARO_SESSIONS,
  sessionPart,
  targetClauses,
} from "./kasaro";

describe("clampSessions", () => {
  it("keeps the pool between one and the ceiling", () => {
    expect(clampSessions(0)).toBe(1);
    expect(clampSessions(-4)).toBe(1);
    expect(clampSessions(3)).toBe(3);
    expect(clampSessions(2.9)).toBe(2);
    expect(clampSessions(99)).toBe(MAX_KASARO_SESSIONS);
    expect(clampSessions("5")).toBe(5);
    expect(clampSessions(undefined)).toBe(1);
    expect(clampSessions("lots")).toBe(1);
  });
});

describe("targetClauses", () => {
  it("reads a bare two-letter code as a country, never a continent", () => {
    // NA, SA, AF and AS name countries in the same list where they name
    // continents; guessing here sends a job across the world.
    expect(targetClauses("US")).toBe("_countries_US");
    expect(targetClauses("na")).toBe("_countries_NA");
    expect(targetClauses("region:NA")).toBe("_regions_NA");
  });

  it("sorts and dedupes so one target string is always one username", () => {
    expect(targetClauses("GB, US, gb")).toBe("_countries_GB,US");
    expect(targetClauses("US-IL US-NY")).toBe("_states_US-IL,US-NY");
    expect(targetClauses("region:NA-EU")).toBe("_regions_EU-NA");
    expect(targetClauses("US-IL US region:EU")).toBe("_regions_EU_countries_US_states_US-IL");
    expect(targetClauses("")).toBe("");
    expect(targetClauses("  ,  ")).toBe("");
  });

  it("names states by their hyphen and splits on commas, spaces or semicolons", () => {
    expect(targetClauses("de; fr")).toBe("_countries_DE,FR");
    expect(targetClauses("US-IL, US-CA")).toBe("_states_US-CA,US-IL");
  });

  it("refuses the targets that look right and are not", () => {
    expect(() => targetClauses("UK")).toThrow(/write "GB"/);
    expect(() => targetClauses("EU")).toThrow(/region:EU/);
    expect(() => targetClauses("region:OZ")).toThrow(/not a Kasaro region/);
    expect(() => targetClauses("Europe")).toThrow(/not a Kasaro target/);
    expect(targetClauses("IL")).toBe("_countries_IL"); // Israel: two letters always mean a country
    expect(() => targetClauses("US-ILLINOIS")).toThrow(/not a Kasaro target/);
  });

  it("refuses a target too long for the username", () => {
    const codes = Array.from({ length: 90 }, (_, i) => {
      const a = String.fromCharCode(65 + (i % 26));
      const b = String.fromCharCode(65 + (Math.floor(i / 26) % 26));
      return `${a}${b}`;
    });
    expect(() => targetClauses(codes.join(","))).toThrow(/255 bytes/);
  });
});

describe("sessionPart", () => {
  it("keeps only the characters the grammar allows", () => {
    expect(sessionPart("2f1a9c7e-8b40-4a1f-9d3c-0e5b7a2c4d6f", 2)).toBe("maps-2f1a9c7e-2");
    expect(sessionPart("job/name:#1", 3)).toBe("maps-jobname1-3");
    expect(sessionPart("###", 1)).toBe("maps-job-1");
  });
});

describe("kasaroProxies", () => {
  const route = { key: "rp1_secret", target: "US", sessions: 3 };

  it("builds one sticky session per rotation slot", () => {
    const urls = kasaroProxies(route, "2f1a9c7e-8b40");
    expect(urls).toHaveLength(3);
    expect(new Set(urls).size).toBe(3);
    for (const url of urls) {
      const u = new URL(url);
      expect(u.protocol).toBe("http:");
      expect(u.hostname).toBe(KASARO_HOST);
      expect(u.port).toBe(String(KASARO_PORT));
      expect(decodeURIComponent(u.password)).toBe("rp1_secret");
    }
    expect(decodeURIComponent(new URL(urls[0]).username)).toBe(
      "v1_sticky_session_maps-2f1a9c7e-1_countries_US"
    );
    expect(decodeURIComponent(new URL(urls[2]).username)).toBe(
      "v1_sticky_session_maps-2f1a9c7e-3_countries_US"
    );
  });

  it("leaves the route open when no target was typed", () => {
    expect(kasaroProxies({ ...route, target: "" }, "job")[0]).not.toContain("countries");
  });

  it("escapes the comma in a country list so the URL parses", () => {
    const url = kasaroProxies({ ...route, target: "US,GB" }, "job")[0];
    expect(url).toContain("%2C");
    expect(decodeURIComponent(new URL(url).username)).toBe(
      "v1_sticky_session_maps-job-1_countries_GB,US"
    );
  });

  it("clamps the session count into the pool size", () => {
    expect(kasaroProxies({ ...route, sessions: 99 }, "job")).toHaveLength(MAX_KASARO_SESSIONS);
    expect(kasaroProxies({ ...route, sessions: 0 }, "job")).toHaveLength(1);
  });

  it("says so instead of scanning direct when the key is not usable", () => {
    // Falling back to the real connection is the one thing a proxy job must
    // never do on its own.
    expect(() => kasaroProxies({ ...route, key: "" }, "job")).toThrow(/no key is saved/);
    expect(() => kasaroProxies({ ...route, key: "   " }, "job")).toThrow(/no key is saved/);
    expect(() => kasaroProxies({ ...route, key: "rp1_a b" }, "job")).toThrow(/whitespace/);
    expect(() => kasaroProxies({ ...route, key: "rp1_" + "x".repeat(300) }, "job")).toThrow(
      /255 bytes/
    );
  });

  it("encodes a key that would otherwise break the URL", () => {
    const url = kasaroProxies({ ...route, key: "rp1_p@ss:word/1" }, "job")[0];
    const u = new URL(url);
    expect(decodeURIComponent(u.password)).toBe("rp1_p@ss:word/1");
    expect(u.hostname).toBe(KASARO_HOST);
  });
});

describe("kasaroSessions", () => {
  it("names the same sessions a job would get, without the key", () => {
    const names = kasaroSessions({ target: "US,GB", sessions: 2 }, "2f1a9c7e-8b40");
    expect(names).toEqual([
      "v1_sticky_session_maps-2f1a9c7e-1_countries_GB,US",
      "v1_sticky_session_maps-2f1a9c7e-2_countries_GB,US",
    ]);
    expect(names.join()).not.toContain("rp1_");
  });

  it("clamps the count like the pool does", () => {
    expect(kasaroSessions({ target: "", sessions: 99 }, "job")).toHaveLength(MAX_KASARO_SESSIONS);
    expect(kasaroSessions({ target: "", sessions: 0 }, "job")).toHaveLength(1);
  });

  it("refuses a bad target the same way a job would", () => {
    expect(() => kasaroSessions({ target: "UK", sessions: 1 }, "job")).toThrow(/"GB"/);
  });
});

describe("KASARO_PROBE_ID", () => {
  it("gives a connect its own session names so it cannot hold a job's", () => {
    // Two connects, or a connect beside a running job, must not both bind
    // `maps-<job>-1`; the gateway answers that with 409 session_conflict.
    const names = kasaroSessions({ target: "US", sessions: 2 }, KASARO_PROBE_ID);
    expect(names).toEqual([
      "v1_sticky_session_maps-connectp-1_countries_US",
      "v1_sticky_session_maps-connectp-2_countries_US",
    ]);
    const jobIds = ["job", "job-2", "2f1a9c7e-8b40"];
    for (const id of jobIds) {
      expect(kasaroSessions({ target: "", sessions: 4 }, id)).not.toContain(names[0]);
    }
  });
});
