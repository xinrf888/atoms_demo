import type { DatabaseSync } from "node:sqlite";

/** 建表。可以重复执行。表结构见 docs/architecture.md 第 6 章。 */
export function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      one_liner TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'building',
      app_data TEXT NOT NULL DEFAULT '{}',
      seeded INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      entry TEXT NOT NULL,
      status TEXT NOT NULL,
      fix_count INTEGER NOT NULL DEFAULT 0,
      stages TEXT NOT NULL DEFAULT '[]',
      error TEXT,
      created_at INTEGER NOT NULL,
      finished_at INTEGER,
      gate_deadline INTEGER
    );
    CREATE INDEX IF NOT EXISTS runs_project ON runs (project_id, created_at);

    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      run_id TEXT,
      kind TEXT NOT NULL,
      revision INTEGER NOT NULL,
      status TEXT NOT NULL,
      content TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      prompt TEXT,
      usage TEXT,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS artifacts_current ON artifacts (project_id, kind, status);

    CREATE TABLE IF NOT EXISTS versions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      number INTEGER NOT NULL,
      spec_id TEXT NOT NULL,
      test_plan_id TEXT NOT NULL,
      design_id TEXT,
      app_id TEXT NOT NULL,
      test_report_id TEXT,
      accepted_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS versions_project ON versions (project_id, number);

    CREATE TABLE IF NOT EXISTS decisions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      source TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS decisions_project ON decisions (project_id, created_at);

    CREATE TABLE IF NOT EXISTS usage_log (
      ip_hash TEXT NOT NULL,
      day TEXT NOT NULL,
      runs INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (ip_hash, day)
    );
  `);
  // 早期版本建过的表没有这一列：补上。已经有的话会报"重复的列"，忽略即可。
  try {
    db.exec("ALTER TABLE runs ADD COLUMN gate_deadline INTEGER");
  } catch {
    // 列已经存在
  }
}
