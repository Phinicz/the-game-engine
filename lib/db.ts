import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

// ponytail: node:sqlite is built into node 24, so the whole persistence layer is
// zero dependencies. Swap for postgres when you need more than one server box.
export const DATA_DIR = path.join(process.cwd(), "data");
export const ASSET_DIR = path.join(DATA_DIR, "assets");

const SCHEMA = `
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  pw_hash TEXT NOT NULL,
  studio_name TEXT NOT NULL,
  credits INTEGER NOT NULL DEFAULT 500,
  plan TEXT NOT NULL DEFAULT 'indie',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  pitch TEXT NOT NULL,
  genre TEXT NOT NULL,
  platform TEXT NOT NULL,
  art_style TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  plan_json TEXT,
  hype INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  depends_on TEXT,
  status TEXT NOT NULL DEFAULT 'todo',
  result TEXT,
  credits_spent INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  data_json TEXT
);

CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  file TEXT,
  text TEXT,
  meta_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_project ON events(project_id, id);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id, seq);
CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_id, created_at);
`;

function open(): DatabaseSync {
  mkdirSync(ASSET_DIR, { recursive: true });
  const db = new DatabaseSync(path.join(DATA_DIR, "engine.db"));
  db.exec(SCHEMA);
  // added after the first databases existed; CREATE TABLE IF NOT EXISTS will
  // not backfill a column, so ask for it and ignore "duplicate column name"
  for (const alter of [
    "ALTER TABLE projects ADD COLUMN heartbeat INTEGER",
    // the producer's verdict on a task, and how many times it has been sent back
    "ALTER TABLE tasks ADD COLUMN review TEXT",
    "ALTER TABLE tasks ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0",
  ])
    try {
      db.exec(alter);
    } catch {
      /* column already there */
    }
  /**
   * There used to be a "release everything marked running" sweep here, on the
   * theory that a process only boots after a crash. It is not true: Next dev
   * serves routes from a pool of worker processes, so a worker starting up to
   * handle an unrelated request would flip a perfectly healthy in-flight run
   * to 'failed' - the whole UI showed a failed project while the studio was
   * still visibly working. Liveness is a heartbeat now (lib/run.ts), and a
   * dead run is reclaimed when someone looks at it.
   */
  return db;
}

// dev hot-reload would otherwise open a new handle per module reload
const g = globalThis as unknown as { __ge_db?: DatabaseSync };
export const db: DatabaseSync = g.__ge_db ?? (g.__ge_db = open());

type Row = Record<string, any>;

// node:sqlite hands back null-prototype objects. React refuses to pass those
// from a server component to a client one, so re-shape every row on the way out.
const plain = (r: any) => (r == null ? r : { ...r });

export const all = <T = Row>(sql: string, ...p: any[]): T[] =>
  (db.prepare(sql).all(...p) as any[]).map(plain) as T[];
export const get = <T = Row>(sql: string, ...p: any[]): T | undefined =>
  plain(db.prepare(sql).get(...p)) as T | undefined;
export const run = (sql: string, ...p: any[]) => db.prepare(sql).run(...p);

export const uid = (prefix: string) =>
  `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;

export function logEvent(
  projectId: string,
  agent: string,
  kind: string,
  message: string,
  data?: unknown,
) {
  run(
    "INSERT INTO events (project_id, ts, agent, kind, message, data_json) VALUES (?,?,?,?,?,?)",
    projectId,
    Date.now(),
    agent,
    kind,
    message,
    data ? JSON.stringify(data) : null,
  );
}

/**
 * Cap a project's event history. Every tool call writes a row and nothing else
 * removes them; the poll endpoint caps at 300, so past that point history is
 * silently lost anyway. Trim to the newest KEEP so the table stays bounded.
 */
export function pruneEvents(projectId: string, keep = 500) {
  run(
    `DELETE FROM events WHERE project_id = ? AND id NOT IN (
       SELECT id FROM events WHERE project_id = ? ORDER BY id DESC LIMIT ?
     )`,
    projectId,
    projectId,
    keep,
  );
}

/** Returns true if the charge went through, false if the studio is broke. */
export function charge(userId: string, credits: number): boolean {
  const r = run(
    "UPDATE users SET credits = credits - ? WHERE id = ? AND credits >= ?",
    credits,
    userId,
    credits,
  );
  return r.changes > 0;
}
