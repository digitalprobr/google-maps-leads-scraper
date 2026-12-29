import { describe, expect, it } from "vitest";
import { isExpectedBundlePath, stripBundleSecrets } from "./settings";

const UUID = "6f1a2b3c-4d5e-4f60-8a71-92b3c4d5e6f7";

const secretFieldsFor = (id: string) => (id === "gdrive" ? ["serviceAccountKey"] : ["token"]);

function stored() {
  return {
    googleBrowser: "patchright-chrome",
    enrichBrowser: "camoufox",
    enrichHttp: "impit",
    searchTransport: "page",
    // A plain-credentials proxy pool, which the jobs already carry too.
    defaultProxies: ["http://user:pass@proxy.example:9876"],
    kasaro: { enabled: true, key: "enc:SEKRETKSAROKS=", target: "US", sessions: 4 },
    exporters: {
      gdrive: {
        autoOnComplete: true,
        config: { folder: "abc", serviceAccountKey: "enc:JSONKEY=" },
      },
      notion: { autoOnComplete: false, config: { token: "enc:NOTION=", database: "xyz" } },
    },
    mcp: { enabled: true, port: 7823, token: "plainly-kept-token", allowControl: true },
    maxConcurrentJobs: 3,
  };
}

describe("bundle settings", () => {
  it("empties the keychain-sealed values and names them for the summary", () => {
    const { json, removed } = stripBundleSecrets(JSON.stringify(stored()), secretFieldsFor);
    const out = JSON.parse(json);
    expect(out.kasaro.key).toBe("");
    expect(out.mcp.token).toBe("");
    expect(out.exporters.notion.config.token).toBe("");
    expect(out.exporters.gdrive.config.serviceAccountKey).toBe("");
    expect(removed).toEqual([
      "Kasaro proxy key",
      "MCP bearer token",
      "gdrive · serviceAccountKey",
      "notion · token",
    ]);
  });

  it("keeps everything a resume actually needs", () => {
    const out = JSON.parse(stripBundleSecrets(JSON.stringify(stored()), secretFieldsFor).json);
    expect(out.defaultProxies).toEqual(["http://user:pass@proxy.example:9876"]);
    expect(out.kasaro).toMatchObject({ enabled: true, target: "US", sessions: 4 });
    expect(out.exporters.gdrive).toMatchObject({ autoOnComplete: true, config: { folder: "abc" } });
    expect(out.exporters.notion.config.database).toBe("xyz");
    expect(out.mcp).toMatchObject({ enabled: true, port: 7823 });
    expect(out.maxConcurrentJobs).toBe(3);
    expect(out.searchTransport).toBe("page");
  });

  it("drops a plaintext secret too, when this machine had no keychain", () => {
    const plain = { ...stored(), kasaro: { ...stored().kasaro, key: "rp1_abcdef" } };
    const { json, removed } = stripBundleSecrets(JSON.stringify(plain), secretFieldsFor);
    expect(json).not.toContain("rp1_abcdef");
    expect(removed).toContain("Kasaro proxy key");
  });

  it("catches a sealed value in a field this version never heard of", () => {
    const future = {
      ...stored(),
      webhook: { url: "https://x", secret: "enc:FUTURE=" },
    };
    const { json } = stripBundleSecrets(JSON.stringify(future), secretFieldsFor);
    expect(json).not.toContain("FUTURE");
  });

  it("tolerates a settings file missing its sections", () => {
    const { json, removed } = stripBundleSecrets("{}", secretFieldsFor);
    expect(JSON.parse(json)).toEqual({});
    expect(removed).toEqual([]);
  });

  it("only accepts the paths a transfer is meant to hold", () => {
    for (const name of [
      "jobs.db",
      "scan.db",
      "reviews.db",
      "telemetry.db",
      "plugins.json",
      `data/${UUID}.csv`,
      `data/${UUID}.tiles.jsonl`,
    ]) {
      expect(isExpectedBundlePath(name, { identities: false })).toBe(true);
    }
  });

  it("refuses names that would write somewhere unexpected", () => {
    for (const name of [
      "exports/report.csv",
      "detectors/run-1/page.png",
      `data/${UUID}.sh`,
      "data/notes.txt",
      "data/sub/dir.csv",
      "plugins.json.bak",
      "identities/identity-deadbeef.json",
    ]) {
      expect(isExpectedBundlePath(name, { identities: true })).toBe(false);
    }
    expect(isExpectedBundlePath("data/../plugins.json", { identities: true })).toBe(false);
  });

  it("carries cookie jars only when the export asked for them", () => {
    const jar = "identities/identity-0123456789abcdef.json";
    expect(isExpectedBundlePath(jar, { identities: true })).toBe(true);
    expect(isExpectedBundlePath(jar, { identities: false })).toBe(false);
    expect(isExpectedBundlePath("identities/identity-../x.json", { identities: true })).toBe(false);
  });
});
