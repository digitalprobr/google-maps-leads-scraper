import fs from "fs";
import os from "os";
import path from "path";
import { getInstallable, listPlugins, resolveBrowserEngine, resolveHttpClient } from "./registry";
import { camoufoxLocale } from "./browser-engines";
import { PluginSettingsStore, SECRET_MASK, type Cipher } from "./settings";

const rot: Cipher = {
  encrypt: (s) => Buffer.from(s).toString("base64"),
  decrypt: (s) => Buffer.from(s, "base64").toString(),
};

// Hermetic: never read the machine's real plugin downloads (Camoufox may be installed).
process.env.GMAPS_PLUGIN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "plg-dir-"));

function tmpFile(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "plg-")), "plugins.json");
}

describe("PluginSettingsStore", () => {
  it("runs one scan at a time by default and keeps the setting between saves", () => {
    const file = tmpFile();
    const store = new PluginSettingsStore(file, rot);
    expect(store.getPublic().maxConcurrentJobs).toBe(1);

    store.update({ maxConcurrentJobs: 3 });
    // An unrelated save must not reset it.
    store.update({ searchTransport: "impit" });
    expect(new PluginSettingsStore(file, rot).getPublic().maxConcurrentJobs).toBe(3);
  });

  it("clamps jobs at once to a whole number from 1 to 8", () => {
    const store = new PluginSettingsStore(tmpFile(), rot);
    store.update({ maxConcurrentJobs: 0 });
    expect(store.getPublic().maxConcurrentJobs).toBe(1);
    store.update({ maxConcurrentJobs: 50 });
    expect(store.getPublic().maxConcurrentJobs).toBe(8);
  });

  it("keeps default proxies between saves and strips the junk out of them", () => {
    const file = tmpFile();
    const store = new PluginSettingsStore(file, rot);
    expect(store.getPublic().defaultProxies).toEqual([]);

    store.update({ defaultProxies: [" socks5://127.0.0.1:9050 ", "", 5 as unknown as string] });
    expect(store.getPublic().defaultProxies).toEqual(["socks5://127.0.0.1:9050"]);

    // An unrelated save must not reset them.
    store.update({ searchTransport: "impit" });
    expect(new PluginSettingsStore(file, rot).getPublic().defaultProxies).toEqual([
      "socks5://127.0.0.1:9050",
    ]);
  });

  it("encrypts secrets at rest, masks them for the renderer and keeps them on a masked save", () => {
    const file = tmpFile();
    const store = new PluginSettingsStore(file, rot);
    store.update({
      exporters: {
        hubspot: { autoOnComplete: true, config: { token: "pat-123", contacts: true } },
      },
    });
    const onDisk = fs.readFileSync(file, "utf-8");
    expect(onDisk).not.toContain("pat-123");
    expect(onDisk).toContain("enc:");

    const masked = store.getMasked();
    expect(masked.exporters.hubspot!.config.token).toBe(SECRET_MASK);
    expect(masked.mcp.token).toBe(SECRET_MASK);

    // The renderer sends the mask back: the real token must survive.
    store.update({
      exporters: {
        hubspot: { autoOnComplete: false, config: { ...masked.exporters.hubspot!.config } },
      },
    });
    const fresh = new PluginSettingsStore(file, rot).get();
    expect(fresh.exporters.hubspot!.config.token).toBe("pat-123");
    expect(fresh.exporters.hubspot!.autoOnComplete).toBe(false);
  });

  it("never touches the keychain on the startup path", () => {
    const file = tmpFile();
    new PluginSettingsStore(file, rot).update({
      exporters: { hubspot: { autoOnComplete: true, config: { token: "pat-1" } } },
      kasaro: { enabled: true, key: "rp1-1", target: "US", sessions: 4 },
    });
    let calls = 0;
    const spy: Cipher = {
      encrypt: (x) => (calls++, rot.encrypt(x)),
      decrypt: (x) => (calls++, rot.decrypt(x)),
    };
    const store = new PluginSettingsStore(file, spy);
    store.getPublic();
    store.getMasked();
    store.update({ googleBrowser: "camoufox" });
    expect(calls).toBe(0);
    expect(store.exporterConfig("hubspot").token).toBe("pat-1");
    expect(calls).toBe(1);
    expect(store.kasaroRoute()!.key).toBe("rp1-1");
    expect(calls).toBe(2);
  });

  it("generates and persists an MCP token, and regenerates it on demand", () => {
    const file = tmpFile();
    const a = new PluginSettingsStore(file, rot).get().mcp.token;
    expect(a.length).toBeGreaterThan(20);
    expect(new PluginSettingsStore(file, rot).get().mcp.token).toBe(a);
    const store = new PluginSettingsStore(file, rot);
    expect(store.regenerateMcpToken()).not.toBe(a);
  });

  it("does not let a patch overwrite the MCP token", () => {
    const store = new PluginSettingsStore(tmpFile(), rot);
    const token = store.get().mcp.token;
    store.update({ mcp: { enabled: true, port: 9000, token: "attacker", allowControl: false } });
    expect(store.get().mcp).toMatchObject({
      enabled: true,
      port: 9000,
      token,
      allowControl: false,
    });
  });

  it("keeps the Kasaro key sealed, masked and followable", () => {
    const file = tmpFile();
    const store = new PluginSettingsStore(file, rot);
    expect(store.getPublic().kasaro).toEqual({
      enabled: false,
      key: "",
      target: "",
      sessions: 4,
    });

    store.update({ kasaro: { enabled: true, key: "rp1_secret", target: " us, GB ", sessions: 3 } });
    expect(fs.readFileSync(file, "utf-8")).not.toContain("rp1_secret");
    expect(store.getMasked().kasaro.key).toBe(SECRET_MASK);
    expect(store.getMasked().kasaro).toMatchObject({
      enabled: true,
      target: "us, GB",
      sessions: 3,
    });

    // The renderer sends the mask back on every later save: the key survives.
    store.update({ kasaro: { ...store.getMasked().kasaro, sessions: 99 } });
    expect(store.getMasked().kasaro.sessions).toBe(8);
    const route = new PluginSettingsStore(file, rot).kasaroRoute();
    expect(route).toEqual({ key: "rp1_secret", target: "us, GB", sessions: 8 });
  });

  it("builds no route while Kasaro is off, and says which key went missing", () => {
    const file = tmpFile();
    const store = new PluginSettingsStore(file, rot);
    store.update({ kasaro: { enabled: false, key: "rp1_secret", target: "", sessions: 2 } });
    expect(store.kasaroRoute()).toBeNull();

    store.update({ kasaro: { enabled: true } });
    // Off the keychain there is nothing to build with; the caller's error names
    // the key rather than letting the job scan from the real connection.
    expect(new PluginSettingsStore(file, null).kasaroRoute()).toEqual({
      key: "",
      target: "",
      sessions: 2,
    });
  });

  it("trims a target longer than the field and keeps an absent patch alone", () => {
    const store = new PluginSettingsStore(tmpFile(), rot);
    store.update({ kasaro: { target: "x".repeat(400) } });
    expect(store.getPublic().kasaro.target).toHaveLength(200);
    store.update({ searchTransport: "impit" });
    expect(store.getPublic().kasaro.target).toHaveLength(200);
  });

  it("reads secrets as empty when the keychain is unavailable", () => {
    const file = tmpFile();
    new PluginSettingsStore(file, rot).update({
      exporters: { webhook: { autoOnComplete: false, config: { url: "https://x", secret: "k" } } },
    });
    const noKeychain = new PluginSettingsStore(file, null).get();
    expect(noKeychain.exporters.webhook!.config.secret).toBe("");
    expect(noKeychain.exporters.webhook!.config.url).toBe("https://x");
  });
});

describe("registry", () => {
  it("falls back to the default with a reason instead of failing", () => {
    expect(resolveHttpClient(undefined).plugin.meta.id).toBe("node");
    expect(resolveHttpClient("bogus")).toMatchObject({ fallbackReason: 'Unknown plugin "bogus"' });
    // Camoufox is not downloaded in the test environment.
    const cf = resolveBrowserEngine("camoufox", "google");
    expect(cf.plugin.meta.id).toBe("patchright-chrome");
    expect(cf.fallbackReason).toMatch(/unavailable: Not downloaded/);
  });

  it("lists the plugins that ship, none with licences we can't distribute under", () => {
    const all = listPlugins();
    expect(all.map((p) => p.id).sort()).toEqual(
      [
        "camoufox",
        "csv",
        "geojson",
        "google-sheets",
        "hubspot",
        "impit",
        "json",
        "ndjson",
        "node",
        "opensearch",
        "patchright-chrome",
        "webhook",
      ].sort()
    );
    for (const p of all) {
      expect(p.licence).not.toMatch(/AGPL|GPL-3|proprietary/i);
      expect(typeof p.status.available).toBe("boolean");
    }
  });

  it("offers Camoufox as an in-app download, not a terminal install", () => {
    const cf = listPlugins().find((p) => p.id === "camoufox")!;
    expect(cf.installable).toBe(true);
    expect(cf.installSizeHint).toMatch(/MB/);
    expect(cf.status.reason).not.toMatch(/npm|npx|terminal|folder/i);
    expect(getInstallable("camoufox")).toBeDefined();
    expect(getInstallable("impit")).toBeUndefined();
  });

  it("impit loads its native module on this platform", () => {
    expect(resolveHttpClient("impit").fallbackReason).toBeUndefined();
  });
});

describe("camoufoxLocale", () => {
  it("gives Camoufox a full locale (its language-only lookup crashes)", () => {
    expect(camoufoxLocale("de")).toBe("de-DE");
    expect(camoufoxLocale("pt")).toBe("pt-BR");
    expect(camoufoxLocale("en-gb")).toBe("en-GB");
    expect(camoufoxLocale("xx")).toBeUndefined();
    expect(camoufoxLocale(undefined)).toBeUndefined();
  });
});
