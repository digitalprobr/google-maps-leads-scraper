/**
 * OpenSearch exporter: writes one document per lead through the `_bulk` API,
 * keyed by the lead's Google Place ID so re-running an export updates the
 * document instead of adding a second copy of the business.
 *
 * Setup: paste the service URI the cluster's console hands out. If it carries a
 * user and password, the app turns them into a Basic auth header; a bare address
 * goes out unauthenticated, which is what a domain whose access policy already
 * allows this machine expects; an API key goes in its own field instead. The URI
 * is a secret field — it holds the password, so it is sealed with the OS keychain
 * and kept out of transfer files.
 *
 * Leads go out as the same compact shape the other remote exporters send, with
 * `location: {lat, lon}` added as one field so distance queries and the
 * Dashboards map work — which needs the field mapped as a geo_point before the
 * first document arrives, so a missing index is created with that mapping.
 */
import { toLead, type Lead } from "../lead";
import type { ExportContext, ExporterConfig, ExporterPlugin } from "../types";
import { ExportHttpError, requestJson } from "./http";

const BULK_DOCS = 500;

/** Cluster root with no trailing slash; a bare host gets https. */
export interface ClusterTarget {
  base: string;
  username: string;
  password: string;
}

/**
 * Hosted clusters hand out one string that already carries the credentials —
 * `https://elastic:pw@search-leads.us-east-1.es.amazonaws.com:9200`. They come
 * out of the URI here and go into the Authorization header, so the request
 * itself never travels with userinfo in its URL, where a redirect or an error
 * log could repeat it. Passwords arrive percent-encoded, which is undone.
 */
export function parseServiceUri(input: string): ClusterTarget {
  const raw = input.trim();
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new Error("Service URI is not a valid address.");
  }
  if (!u.hostname) throw new Error("Service URI is not a valid address.");
  const decode = (v: string) => {
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  };
  const target: ClusterTarget = {
    base: `${u.origin}${u.pathname.replace(/\/+$/, "")}`,
    username: decode(u.username),
    password: decode(u.password),
  };
  return target;
}

export function indexProblem(name: string): string | null {
  if (!name) return "An index name is required.";
  if (name !== name.toLowerCase()) return "Index names must be lowercase.";
  if (name.length > 255) return "Index names are at most 255 characters.";
  if (/^[-_.+]/.test(name)) return "Index names cannot start with -, _, . or +.";
  if (name.includes("..")) return "Index names cannot contain ..";
  if (/[ ,/"\\*<>|?#]/.test(name)) {
    return 'Index names cannot contain spaces or any of , / " \\ * < > | ? #';
  }
  return null;
}

function authHeaders(c: ExporterConfig, t: ClusterTarget): Record<string, string> {
  const header = String(c.authHeader ?? "").trim();
  if (header) return { Authorization: header };
  if (!t.username) return {};
  const basic = Buffer.from(`${t.username}:${t.password}`).toString("base64");
  return { Authorization: `Basic ${basic}` };
}

const INDEX_BODY = {
  mappings: {
    properties: {
      location: { type: "geo_point" },
      placeId: { type: "keyword" },
      dataId: { type: "keyword" },
      domain: { type: "keyword" },
      jobId: { type: "keyword" },
      name: { type: "text", fields: { keyword: { type: "keyword", ignore_above: 256 } } },
      exportedAt: { type: "date" },
    },
  },
};

export interface ExportRun {
  jobId: string;
  jobName: string;
  exportedAt: string;
}

export function leadDoc(l: Lead, run: ExportRun): Record<string, unknown> {
  return {
    ...l,
    location: { lat: l.latitude, lon: l.longitude },
    jobId: run.jobId,
    jobName: run.jobName,
    exportedAt: run.exportedAt,
  };
}

/** One bulk item, whether the server wraps it in its action name or sends it flat. */
function itemStatus(item: Record<string, unknown>): number | undefined {
  const inner = (item.index ?? item.create ?? item) as { status?: number };
  return typeof inner.status === "number" ? inner.status : undefined;
}

function itemError(item: Record<string, unknown>): string {
  const inner = (item.index ?? item.create ?? item) as {
    error?: { type?: string; reason?: string };
  };
  return inner.error?.reason ?? inner.error?.type ?? "rejected";
}

/**
 * Create the index when it is missing. A server that answers these two reads
 * with anything else (no cluster read permission, for one) is left alone: the
 * bulk write then creates the index itself, just without the geo mapping.
 */
async function ensureIndex(
  base: string,
  index: string,
  headers: Record<string, string>,
  ctx: ExportContext
): Promise<void> {
  const url = `${base}/${encodeURIComponent(index)}`;
  const get = { headers, signal: ctx.signal, fetch: ctx.fetch };
  try {
    await requestJson(url, get);
    return;
  } catch (err) {
    if (!(err instanceof ExportHttpError) || err.status !== 404) return;
  }
  try {
    await requestJson(url, { ...get, method: "PUT", body: INDEX_BODY });
  } catch {
    /* created by the write itself, or the write reports why it cannot */
  }
}

export const opensearchExporter: ExporterPlugin = {
  meta: {
    id: "opensearch",
    kind: "exporter",
    name: "OpenSearch",
    description:
      "Writes one document per lead into an index, keyed by Google Place ID so a re-export updates it instead of duplicating. A missing index is created with a geo_point location.",
    licence: "built-in",
    homepage: "https://opensearch.org/docs/latest/api-reference/document-apis/bulk/",
    platforms: ["darwin", "win32", "linux"],
  },
  target: "remote",
  configFields: [
    {
      key: "url",
      label: "Service URI",
      type: "secret",
      required: true,
      placeholder: "https://elastic:•••@search-leads.us-east-1.es.amazonaws.com:443",
      help: "Paste it as the console gives it, credentials and all — the password inside is what the export authenticates with. A bare address works too, for a cluster that already allows this machine.",
    },
    {
      key: "index",
      label: "Index",
      type: "text",
      default: "leads",
      placeholder: "leads",
      help: "Lowercase. Created when it does not exist yet, with location mapped as a geo_point.",
    },
    {
      key: "authHeader",
      label: "Authorization header",
      type: "secret",
      placeholder: "ApiKey …",
      help: "Only when the cluster takes an API key or bearer token instead of a user and password.",
    },
  ],
  status: () => ({ available: true }),
  validate(c) {
    const uri = String(c.url ?? "").trim();
    if (!uri) return "The cluster service URI is required.";
    try {
      parseServiceUri(uri);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    return indexProblem(String(c.index ?? "leads").trim());
  },
  async export(source, ctx) {
    const target = parseServiceUri(String(ctx.config.url));
    const { base } = target;
    const index = String(ctx.config.index ?? "leads").trim() || "leads";
    const headers = authHeaders(ctx.config, target);
    await ensureIndex(base, index, headers, ctx);

    const run: ExportRun = {
      jobId: source.jobId,
      jobName: source.jobName,
      exportedAt: new Date().toISOString(),
    };
    let sent = 0;
    let written = 0;
    const errors: string[] = [];

    for await (const batch of source.batches(BULK_DOCS)) {
      const lines = batch.flatMap((e) => {
        const lead = toLead(e);
        const id = lead.placeId || lead.dataId;
        const action = JSON.stringify({
          index: { _index: index, ...(id ? { _id: id } : {}) },
        });
        return [action, JSON.stringify(leadDoc(lead, run))];
      });
      const res = await requestJson<{ errors?: boolean; items?: Record<string, unknown>[] }>(
        `${base}/_bulk`,
        {
          method: "POST",
          rawBody: `${lines.join("\n")}\n`,
          headers: { ...headers, "Content-Type": "application/x-ndjson" },
          signal: ctx.signal,
          fetch: ctx.fetch,
        }
      );
      sent += batch.length;
      let ok = batch.length;
      for (const item of res.items ?? []) {
        const status = itemStatus(item);
        if (status !== undefined && status >= 400) {
          ok--;
          if (errors.length < 5) errors.push(`${status} ${itemError(item)}`);
        }
      }
      written += ok;
      ctx.onProgress?.(sent, source.total);
    }
    return {
      exported: written,
      location: `${new URL(base).host}/${index}`,
      ...(errors.length ? { errors } : {}),
    };
  },
};
