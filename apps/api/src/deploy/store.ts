import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AppError, type DeploySettings, type DeployStep, type EnvInput, type Job, type JobEvent, type Project, type Release, type SavedTarget } from "@mugambo/shared";

const newId = () => randomBytes(12).toString("hex");
const keyFor = (t: SavedTarget) => JSON.stringify([t.host, t.port, t.username, t.fingerprint]);
type Row = Record<string, unknown>;
const asJob = (row: Row): Job => ({
  id: row.id as string, projectId: row.project_id as string | null, type: row.type as Job["type"], state: row.state as Job["state"],
  step: row.step as Job["step"], error: row.error as string | null, createdAt: row.created_at as number,
});
const asRelease = (row: Row): Release => ({
  id: row.id as string, commit: row.commit_sha as string, image: row.image as string | null, state: row.state as Release["state"], createdAt: row.created_at as number,
});

const schema = `
CREATE TABLE projects (id TEXT PRIMARY KEY, host_key TEXT NOT NULL, settings TEXT NOT NULL, active TEXT, last_deploy TEXT) STRICT;
CREATE TABLE releases (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), commit_sha TEXT NOT NULL, settings TEXT NOT NULL, image TEXT, access TEXT, state TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
CREATE TABLE vault (release_id TEXT PRIMARY KEY REFERENCES releases(id), encrypted BLOB NOT NULL) STRICT;
CREATE TABLE jobs (id TEXT PRIMARY KEY, host_key TEXT NOT NULL, project_id TEXT REFERENCES projects(id), type TEXT NOT NULL, state TEXT NOT NULL, step TEXT, error TEXT, created_at INTEGER NOT NULL) STRICT;
CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL REFERENCES jobs(id), kind TEXT NOT NULL, text TEXT NOT NULL) STRICT;
CREATE INDEX events_lookup ON events (job_id, id);
CREATE INDEX jobs_lookup ON jobs (project_id, created_at);
`;

export function createStore(directory: string) {
  const db = new DatabaseSync(join(directory, "deploy.sqlite"));
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;");
  const transaction = <T>(run: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try { const result = run(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  };
  transaction(() => {
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) db.exec(schema + "\nPRAGMA user_version=1;");
    else if (version !== 1) throw new Error("Unsupported Mugambo deployment schema.");
  });

  const addEvent = db.prepare("INSERT INTO events(job_id,kind,text) VALUES(?,?,?)");
  const trim = db.prepare("DELETE FROM events WHERE job_id=? AND kind='log' AND id < IFNULL((SELECT id FROM events WHERE job_id=? AND kind='log' ORDER BY id DESC LIMIT 1 OFFSET 349),0)");
  function event(job: string, kind: JobEvent["kind"], text: string) {
    addEvent.run(job, kind, text.slice(0, 4096));
    if (kind === "log") trim.run(job, job);
  }
  transaction(() => {
    for (const row of db.prepare("SELECT id FROM jobs WHERE state IN ('queued','running')").all()) {
      const id = String(row.id);
      db.prepare("UPDATE jobs SET state='interrupted', error='DISCONNECTED' WHERE id=?").run(id);
      db.prepare("UPDATE releases SET state='failed' WHERE id=? AND state='candidate'").run(id);
      event(id, "result", "Interrupted while the control plane was stopped. Nothing was rerun.");
    }
  });

  let localKey: Buffer | undefined;
  function encryptionKey() {
    if (localKey) return localKey;
    const path = join(directory, "deploy.key");
    try { localKey = readFileSync(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const next = randomBytes(32);
      try { writeFileSync(path, next, { flag: "wx", mode: 0o600 }); } catch (race) {
        if ((race as NodeJS.ErrnoException).code !== "EEXIST") throw race;
      }
      localKey = readFileSync(path);
    }
    if (localKey.length !== 32) throw new Error("Could not load the local deploy encryption key.");
    return localKey;
  }

  function seal(id: string, env: EnvInput[]) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
    cipher.setAAD(Buffer.from(id));
    const bytes = Buffer.concat([cipher.update(JSON.stringify(env), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), bytes]);
  }

  function environment(id: string): EnvInput[] {
    const entry = db.prepare("SELECT encrypted FROM vault WHERE release_id=?").get(id);
    if (!(entry?.encrypted instanceof Uint8Array)) return [];
    const bytes = Buffer.from(entry.encrypted);
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
  }

  function job(id: string, target: SavedTarget) {
    const row = db.prepare("SELECT * FROM jobs WHERE id=? AND host_key=?").get(id, keyFor(target));
    if (!row) throw new AppError("NOT_FOUND", 404);
    return asJob(row);
  }
  function projectRaw(id: string, target: SavedTarget) {
    const row = db.prepare("SELECT * FROM projects WHERE id=? AND host_key=?").get(id, keyFor(target));
    if (!row) throw new AppError("NOT_FOUND", 404);
    return row;
  }
  function describe(query: Row): Project {
    const id = String(query.id);
    const active = typeof query.active === "string" ? db.prepare("SELECT * FROM releases WHERE id=?").get(query.active) : undefined;
    const latest = query.active ?? query.last_deploy;
    return {
      id, settings: JSON.parse(String(query.settings)), active: active ? asRelease(active) : null,
      deploys: db.prepare("SELECT * FROM jobs WHERE project_id=? ORDER BY created_at DESC, rowid DESC LIMIT 20").all(id).map(asJob),
      environment: typeof latest === "string" ? environment(latest).map(({ name, secret }) => ({ name, secret })) : [],
    };
  }

  return {
    createDeploy(target: SavedTarget, settings: DeploySettings, commit: string, env: EnvInput[], existing?: string) {
      return transaction(() => {
        const id = existing ?? newId();
        const release = newId();
        const now = Date.now();
        if (existing) projectRaw(id, target);
        else {
          const count = db.prepare("SELECT COUNT(*) AS count FROM projects WHERE host_key=?").get(keyFor(target))?.count;
          if (Number(count) >= 30) throw new AppError("DEPLOY_INPUT", 400);
          db.prepare("INSERT INTO projects(id,host_key,settings) VALUES(?,?,?)").run(id, keyFor(target), JSON.stringify(settings));
        }
        db.prepare("INSERT INTO releases(id,project_id,commit_sha,settings,state,created_at) VALUES(?,?,?,?,?,?)")
          .run(release, id, commit, JSON.stringify(settings), "candidate", now);
        db.prepare("INSERT INTO vault(release_id,encrypted) VALUES(?,?)").run(release, seal(release, env));
        db.prepare("UPDATE projects SET last_deploy=? WHERE id=?").run(release, id);
        db.prepare("INSERT INTO jobs(id,host_key,project_id,type,state,created_at) VALUES(?,?,?,?,?,?)")
          .run(release, keyFor(target), id, "deploy", "queued", now);
        event(release, "result", "Deployment queued.");
        return job(release, target);
      });
    },
    createSetup(target: SavedTarget) {
      return transaction(() => {
        const id = newId();
        db.prepare("INSERT INTO jobs(id,host_key,type,state,created_at) VALUES(?,?,?,?,?)").run(id, keyFor(target), "docker", "queued", Date.now());
        event(id, "result", "Docker setup queued.");
        return job(id, target);
      });
    },
    event,
    step(id: string, step: DeployStep | null, text: string) {
      transaction(() => {
        db.prepare("UPDATE jobs SET state='running', step=? WHERE id=? AND state IN ('queued','running')").run(step, id);
        event(id, "step", text);
      });
    },
    fail(id: string, error: string, interrupted: boolean) {
      transaction(() => {
        db.prepare("UPDATE jobs SET state=?, error=? WHERE id=? AND state IN ('queued','running')").run(interrupted ? "interrupted" : "failed", error, id);
        db.prepare("UPDATE releases SET state='failed' WHERE id=? AND state='candidate'").run(id);
        event(id, "result", interrupted ? "Connection interrupted. The job was not retried." : "Job stopped. No candidate replaced the active release.");
      });
    },
    activate(id: string, project: string, settings: DeploySettings, image: string, access: string) {
      return transaction(() => {
        const previous = db.prepare("SELECT active FROM projects WHERE id=?").get(project)?.active;
        db.prepare("UPDATE releases SET state='healthy',image=?,access=? WHERE id=?").run(image, access, id);
        db.prepare("UPDATE projects SET active=?,settings=? WHERE id=?").run(id, JSON.stringify(settings), project);
        db.prepare("UPDATE jobs SET state='succeeded' WHERE id=?").run(id);
        event(id, "result", "Healthy candidate activated.");
        return typeof previous === "string" ? previous : null;
      });
    },
    completeSetup(id: string) {
      transaction(() => {
        db.prepare("UPDATE jobs SET state='succeeded' WHERE id=?").run(id);
        event(id, "result", "Docker Engine is ready.");
      });
    },
    job,
    events(id: string, target: SavedTarget, cursor: number) {
      job(id, target);
      return db.prepare("SELECT id,kind,text FROM events WHERE job_id=? AND id>? ORDER BY id LIMIT 400").all(id, cursor) as JobEvent[];
    },
    latestSetup(target: SavedTarget) {
      const row = db.prepare("SELECT * FROM jobs WHERE host_key=? AND type='docker' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(keyFor(target));
      return row ? asJob(row) : null;
    },
    projects(target: SavedTarget) {
      return db.prepare("SELECT * FROM projects WHERE host_key=? ORDER BY rowid DESC LIMIT 30").all(keyFor(target)).map(describe);
    },
    active(id: string, target: SavedTarget) {
      const project = projectRaw(id, target);
      if (typeof project.active !== "string") throw new AppError("RELEASE_NOT_FOUND", 404);
      const row = db.prepare("SELECT id, access, settings FROM releases WHERE id=? AND state='healthy'").get(project.active);
      if (!row || (row.access !== "direct" && row.access !== "sudo")) throw new AppError("RELEASE_NOT_FOUND", 404);
      return { id: String(row.id), access: row.access, settings: JSON.parse(String(row.settings)) as DeploySettings, env: environment(String(row.id)) } as const;
    },
    project(id: string, target: SavedTarget) { return describe(projectRaw(id, target)); },
    existingConfig(id: string, target: SavedTarget) {
      const row = projectRaw(id, target);
      const release = row.active ?? row.last_deploy;
      return { settings: JSON.parse(String(row.settings)) as DeploySettings, env: typeof release === "string" ? environment(release) : [] };
    },
    close() { db.close(); },
  };
}

export type Store = ReturnType<typeof createStore>;
