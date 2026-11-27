import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SavedTarget, Target } from "@mugambo/shared";

const migrations = [`
  CREATE TABLE verified_servers (
    host TEXT NOT NULL, port INTEGER NOT NULL, username TEXT NOT NULL,
    fingerprint TEXT NOT NULL, last_connected_at INTEGER NOT NULL,
    PRIMARY KEY (host, port)
  ) STRICT;
`];

export function openTargets(directory: string) {
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const db = new DatabaseSync(join(directory, "mugambo.sqlite"));
  db.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;");
  db.exec("BEGIN IMMEDIATE");
  try {
    const schema = Number(db.prepare("PRAGMA user_version").get()?.user_version);
    if (schema > migrations.length) throw new Error("The database was created by a newer Mugambo.");
    for (let i = schema; i < migrations.length; i++) {
      db.exec(migrations[i]);
      db.exec(`PRAGMA user_version=${i + 1}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }

  const columns = "host, port, username, fingerprint";
  const lookup = db.prepare(`SELECT ${columns} FROM verified_servers WHERE host = ? AND port = ?`);
  const last = db.prepare(`SELECT ${columns} FROM verified_servers ORDER BY last_connected_at DESC LIMIT 1`);
  const insert = db.prepare(`
    INSERT INTO verified_servers VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(host,port) DO NOTHING
  `);
  const update = db.prepare(`
    UPDATE verified_servers SET username = ?, fingerprint = ?, last_connected_at = ?
    WHERE host = ? AND port = ? AND fingerprint = ?
  `);
  return {
    get: (target: Target) => (lookup.get(target.host, target.port) ?? null) as SavedTarget | null,
    last: () => (last.get() ?? null) as SavedTarget | null,
    save(target: SavedTarget, previous: string | null) {
      const result = previous === null
        ? insert.run(target.host, target.port, target.username, target.fingerprint, Date.now())
        : update.run(target.username, target.fingerprint, Date.now(), target.host, target.port, previous);
      return Number(result.changes) === 1;
    },
    close: () => db.close(),
  };
}
