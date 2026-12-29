/**
 * SQLite pieces of a machine-to-machine transfer.
 *
 * Two directions:
 *   - backup: a consistent copy of a live database, taken while the app keeps
 *     using it (the online backup API, so no `-wal` sidecar has to travel).
 *   - merge: rows from a bundle's database into the live one, keeping the row
 *     that is already here. Nothing on this machine is ever overwritten.
 *
 * The merge is written as `INSERT OR IGNORE ... SELECT` between two attached
 * schemas so a hundred-thousand-lead checkpoint moves without any row crossing
 * into JavaScript. Table and column names come from the bundle file, so they
 * are validated as plain identifiers before being quoted into a statement.
 */
import fs from "fs";
import type Database from "better-sqlite3";
import { openDatabase } from "../store/db";

/** A SQLite database file starts with this exact string. */
const SQLITE_HEADER = "SQLite format 3\0";

let attachSeq = 0;

export function isSqliteDatabase(file: string): boolean {
  try {
    if (fs.statSync(file).size < SQLITE_HEADER.length) return false;
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(SQLITE_HEADER.length);
      return (
        fs.readSync(fd, buf, 0, buf.length, 0) === buf.length &&
        buf.toString("latin1") === SQLITE_HEADER
      );
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

export function withDatabase<T>(file: string, fn: (db: Database.Database) => T): T {
  const db = openDatabase(file);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/**
 * Copy a database the app has open, without stopping it.
 *
 * A fresh connection sees everything already committed by the app's own
 * connection (the files are in WAL mode), which is the same guarantee the Jobs
 * list gets from a second connection to `jobs.db`.
 */
export async function backupDatabaseInto(sourceFile: string, destFile: string): Promise<void> {
  const db = openDatabase(sourceFile);
  try {
    await db.backup(destFile);
  } finally {
    db.close();
  }
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`"${name}" is not a usable SQLite name`);
  return `"${name}"`;
}

function literal(s: string): string {
  return `'${s.replaceAll("'", "''")}'`;
}

interface TableInfoRow {
  name: string;
  pk: number;
}

export interface TableMerge {
  table: string;
  /** Rows the bundle had. */
  sourceRows: number;
  /** Rows this machine did not have and now does. */
  copied: number;
  /** Rows left out: already here, or not valid against this schema. */
  skipped: number;
  /** Set when the table was not merged at all. */
  note?: string;
}

/**
 * Copy every mergeable table from `sourceFile` into `targetFile`, which stays
 * open and in use by the app. Returns one line per table for the summary.
 */
export function mergeDatabaseInto(sourceFile: string, targetFile: string): TableMerge[] {
  const target = openDatabase(targetFile);
  const schema = `xfer${++attachSeq}`;
  const merges: TableMerge[] = [];
  let attached = false;
  try {
    target.exec(`ATTACH DATABASE ${literal(sourceFile)} AS ${ident(schema)}`);
    attached = true;
    const check = target.prepare(`PRAGMA ${ident(schema)}.quick_check`).all() as Array<{
      quick_check: string;
    }>;
    if (check.length !== 1 || check[0]?.quick_check !== "ok") {
      throw new Error(
        `the database inside the transfer file is damaged (${check.map((r) => r.quick_check).join("; ")})`
      );
    }

    const tables = target
      .prepare(`SELECT name FROM ${ident(schema)}.sqlite_master WHERE type = 'table' ORDER BY name`)
      .all() as Array<{ name: string }>;

    const here = new Set(
      (
        target.prepare(`SELECT name FROM main.sqlite_master WHERE type = 'table'`).all() as Array<{
          name: string;
        }>
      ).map((r) => r.name)
    );

    for (const t of tables) {
      if (!IDENT.test(t.name) || t.name.startsWith("sqlite_")) {
        merges.push({ table: t.name, sourceRows: 0, copied: 0, skipped: 0, note: "name skipped" });
        continue;
      }
      if (!here.has(t.name)) {
        merges.push({
          table: t.name,
          sourceRows: 0,
          copied: 0,
          skipped: 0,
          note: "this version of the app has no such table",
        });
        continue;
      }
      const cols = mergeableColumns(target, schema, t.name);
      if (!cols.ok) {
        merges.push({
          table: t.name,
          sourceRows: 0,
          copied: 0,
          skipped: 0,
          note: cols.note,
        });
        continue;
      }
      const list = cols.columns.map(ident).join(", ");
      const sourceRows = (
        target.prepare(`SELECT COUNT(*) AS n FROM ${ident(schema)}.${ident(t.name)}`).get() as {
          n: number;
        }
      ).n;
      if (sourceRows === 0) {
        merges.push({ table: t.name, sourceRows: 0, copied: 0, skipped: 0 });
        continue;
      }
      // One statement per table, inside a transaction, so a big checkpoint does
      // not spend the journal in a thousand pieces.
      const insert = target.transaction(() => {
        const sql =
          `INSERT OR IGNORE INTO ${ident("main")}.${ident(t.name)} (${list}) ` +
          `SELECT ${list} FROM ${ident(schema)}.${ident(t.name)}`;
        return target.prepare(sql).run().changes;
      });
      const copied = insert();
      merges.push({ table: t.name, sourceRows, copied, skipped: sourceRows - copied });
    }
    return merges;
  } finally {
    if (attached) {
      try {
        target.exec(`DETACH DATABASE ${ident(schema)}`);
      } catch {
        /* the attach is already gone if the statement failed */
      }
    }
    target.close();
  }
}

/**
 * Columns both sides have, and only when the local table has a primary key.
 * Without a key there is nothing to collide on, so a plain insert would double
 * every row on the second restore. Columns only one side has are left out: the
 * local extra takes its default, the incoming extra was written by a newer app.
 */
function mergeableColumns(
  db: Database.Database,
  schema: string,
  table: string
): { ok: true; columns: string[] } | { ok: false; note: string } {
  const local = db.prepare(`PRAGMA main.table_info(${ident(table)})`).all() as TableInfoRow[];
  const incoming = new Set(
    (db.prepare(`PRAGMA ${ident(schema)}.table_info(${ident(table)})`).all() as TableInfoRow[]).map(
      (c) => c.name
    )
  );
  if (!local.some((c) => c.pk > 0)) {
    return { ok: false, note: "no primary key here, so rows cannot be matched" };
  }
  const columns = local.map((c) => c.name).filter((n) => incoming.has(n));
  if (columns.length === 0)
    return { ok: false, note: "no column in common with the transfer file" };
  return { ok: true, columns };
}
