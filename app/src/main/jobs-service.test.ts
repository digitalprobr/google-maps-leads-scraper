import { describe, expect, it } from "vitest";
import { buildJob } from "./jobs-service";

const req = (over: Record<string, unknown> = {}) => ({ keywords: "dentist", ...over });

describe("buildJob proxies", () => {
  it("leaves proxies off the job when the caller never chose any", () => {
    // Absent is what lets a campaign chunk or an agent scan fall back to
    // Settings → Proxies, so it must not be written as an empty list.
    expect("proxies" in buildJob(req()).data).toBe(false);
  });

  it("keeps a cleared box as an explicit choice to scan direct", () => {
    expect(buildJob(req({ proxies: "" })).data.proxies).toEqual([]);
  });

  it("splits one proxy per line and drops the blanks", () => {
    expect(
      buildJob(req({ proxies: " socks5://127.0.0.1:9050 \n\nhttp://user:pass@eu:8080\n" })).data
        .proxies
    ).toEqual(["socks5://127.0.0.1:9050", "http://user:pass@eu:8080"]);
  });
});
