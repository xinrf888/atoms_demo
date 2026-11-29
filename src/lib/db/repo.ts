import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  TERMINAL_RUN_STATUSES,
  type Artifact,
  type ArtifactKind,
  type Decision,
  type Project,
  type Run,
  type Version,
} from "@/lib/types";

/** 示例项目是只读的（ADR-0008）。 */
export class SeededProjectError extends Error {
  constructor() {
    super("示例项目是只读的，请先复制一份");
    this.name = "SeededProjectError";
  }
}

/** 保存产出物时由仓储分配编号、修订号、状态和时间 */
export type ArtifactInput = Omit<Artifact, "id" | "revision" | "status" | "createdAt"> &
  Partial<Pick<Artifact, "id" | "createdAt">>;

export interface Repo {
  createProject(p: { id: string; name?: string; oneLiner?: string; seeded?: boolean }): Project;
  getProject(id: string): Project | null;
  updateProject(id: string, patch: Partial<Pick<Project, "name" | "oneLiner" | "status" | "appData">>): void;
  copyProject(sourceId: string, newId: string, newName?: string): Project;

  createRun(run: Run): void;
  updateRun(id: string, patch: Partial<Run>): void;
  getRun(id: string): Run | null;
  activeRun(projectId: string): Run | null;
  latestRun(projectId: string): Run | null;
  nonTerminalRuns(): Run[];

  saveArtifact(a: ArtifactInput): Artifact;
  /** 不检查示例只读。给导入示例和复制项目用。 */
  saveArtifactDirect(a: ArtifactInput): Artifact;
  getArtifact(id: string): Artifact | null;
  markStale(projectId: string, kinds: ArtifactKind[]): void;
  /** 把指定的几份产出物设为现行，同项目里其余现行的一律改为被替代（恢复版本用） */
  promoteArtifacts(projectId: string, ids: string[]): void;
  currentArtifacts(projectId: string): Partial<Record<ArtifactKind, Artifact>>;
  listArtifacts(projectId: string, kind: ArtifactKind): Artifact[];

  createVersion(v: Version): void;
  listVersions(projectId: string): Version[];

  addDecision(d: Decision): void;
  listDecisions(projectId: string): Decision[];

  addRunCount(ipHash: string, day: string): void;
  addUsage(ipHash: string, day: string, inputTokens: number, outputTokens: number): void;
  usageOf(ipHash: string, day: string): { runs: number; inputTokens: number; outputTokens: number };
  dayOutputTokens(day: string): number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const TERMINAL = [...TERMINAL_RUN_STATUSES].map(() => "?").join(",");

const parse = (s: string | null, fallback: unknown) => (s == null ? fallback : JSON.parse(s));

function mapProject(r: Row): Project {
  return {
    id: r.id,
    name: r.name,
    oneLiner: r.one_liner,
    status: r.status,
    appData: parse(r.app_data, {}),
    seeded: !!r.seeded,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapArtifact(r: Row): Artifact {
  return {
    id: r.id,
    projectId: r.project_id,
    runId: r.run_id,
    kind: r.kind,
    revision: r.revision,
    status: r.status,
    content: parse(r.content, {}),
    summary: r.summary,
    prompt: parse(r.prompt, null),
    usage: parse(r.usage, null),
    createdBy: r.created_by,
    createdAt: r.created_at,
  };
}

function mapRun(r: Row): Run {
  return {
    id: r.id,
    projectId: r.project_id,
    entry: parse(r.entry, { type: "build" }),
    status: r.status,
    fixCount: r.fix_count,
    stages: parse(r.stages, []),
    error: parse(r.error, null),
    createdAt: r.created_at,
    finishedAt: r.finished_at,
    gateDeadline: r.gate_deadline ?? null,
  };
}

function mapVersion(r: Row): Version {
  return {
    id: r.id,
    projectId: r.project_id,
    number: r.number,
    specId: r.spec_id,
    testPlanId: r.test_plan_id,
    designId: r.design_id,
    appId: r.app_id,
    testReportId: r.test_report_id,
    acceptedBy: r.accepted_by,
    createdAt: r.created_at,
  };
}

export function createRepo(db: DatabaseSync): Repo {
  const get = (sql: string, ...p: (string | number | null)[]): Row | undefined => db.prepare(sql).get(...p) as Row | undefined;
  const all = (sql: string, ...p: (string | number | null)[]): Row[] => db.prepare(sql).all(...p) as Row[];
  const run = (sql: string, ...p: (string | number | null)[]) => db.prepare(sql).run(...p);

  const tx = <T>(fn: () => T): T => {
    db.exec("BEGIN");
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };

  /** 示例项目只读：所有写操作先过这一道 */
  const assertWritable = (projectId: string) => {
    const row = get("SELECT seeded FROM projects WHERE id = ?", projectId);
    if (!row) throw new Error(`项目不存在：${projectId}`);
    if (row.seeded) throw new SeededProjectError();
  };

  const insertArtifact = (a: ArtifactInput, projectId: string): Artifact => {
    const kind = a.kind;
    const prev = get("SELECT revision FROM artifacts WHERE project_id = ? AND kind = ? ORDER BY revision DESC LIMIT 1", projectId, kind);
    const saved: Artifact = {
      projectId,
      runId: a.runId ?? null,
      kind,
      content: a.content,
      summary: a.summary ?? "",
      prompt: a.prompt ?? null,
      usage: a.usage ?? null,
      createdBy: a.createdBy,
      id: a.id ?? randomUUID(),
      revision: (prev?.revision ?? 0) + 1,
      status: "current",
      createdAt: a.createdAt ?? Date.now(),
    };
    run(
      "UPDATE artifacts SET status = 'superseded' WHERE project_id = ? AND kind = ? AND status = 'current'",
      projectId,
      kind,
    );
    run(
      "INSERT INTO artifacts (id, project_id, run_id, kind, revision, status, content, summary, prompt, usage, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      saved.id,
      projectId,
      saved.runId,
      kind,
      saved.revision,
      "current",
      JSON.stringify(saved.content),
      saved.summary,
      saved.prompt ? JSON.stringify(saved.prompt) : null,
      saved.usage ? JSON.stringify(saved.usage) : null,
      saved.createdBy,
      saved.createdAt,
    );
    return saved;
  };

  return {
    createProject(p) {
      const now = Date.now();
      run(
        "INSERT INTO projects (id, name, one_liner, status, app_data, seeded, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
        p.id,
        p.name ?? "新项目",
        p.oneLiner ?? "",
        "building",
        "{}",
        p.seeded ? 1 : 0,
        now,
        now,
      );
      return this.getProject(p.id)!;
    },

    getProject(id) {
      const r = get("SELECT * FROM projects WHERE id = ?", id);
      return r ? mapProject(r) : null;
    },

    updateProject(id, patch) {
      assertWritable(id);
      const sets: string[] = [];
      const vals: (string | number | null)[] = [];
      if (patch.name !== undefined) {
        sets.push("name = ?");
        vals.push(patch.name);
      }
      if (patch.oneLiner !== undefined) {
        sets.push("one_liner = ?");
        vals.push(patch.oneLiner);
      }
      if (patch.status !== undefined) {
        sets.push("status = ?");
        vals.push(patch.status);
      }
      if (patch.appData !== undefined) {
        sets.push("app_data = ?");
        vals.push(JSON.stringify(patch.appData));
      }
      if (!sets.length) return;
      sets.push("updated_at = ?");
      vals.push(Date.now());
      run(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`, ...vals, id);
    },

    copyProject(sourceId, newId, newName) {
      const src = this.getProject(sourceId);
      if (!src) throw new Error(`项目不存在：${sourceId}`);
      return tx(() => {
        const now = Date.now();
        run(
          "INSERT INTO projects (id, name, one_liner, status, app_data, seeded, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
          newId,
          newName ?? `${src.name}（副本）`,
          src.oneLiner,
          src.status,
          JSON.stringify(src.appData),
          0,
          now,
          now,
        );
        const idMap = new Map<string, string>();
        for (const a of all("SELECT * FROM artifacts WHERE project_id = ? ORDER BY created_at, revision", sourceId)) {
          const art = mapArtifact(a);
          const copy = insertArtifact(
            { ...art, id: randomUUID(), runId: null, status: art.status, createdAt: art.createdAt } as ArtifactInput,
            newId,
          );
          // insertArtifact 会把同种的旧版本标成被替代，但"已作废"要保留下来
          if (art.status === "stale") run("UPDATE artifacts SET status = 'stale' WHERE id = ?", copy.id);
          idMap.set(art.id, copy.id);
        }
        for (const v of all("SELECT * FROM versions WHERE project_id = ? ORDER BY number", sourceId)) {
          const ver = mapVersion(v);
          run(
            "INSERT INTO versions (id, project_id, number, spec_id, test_plan_id, design_id, app_id, test_report_id, accepted_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            randomUUID(),
            newId,
            ver.number,
            idMap.get(ver.specId) ?? ver.specId,
            idMap.get(ver.testPlanId) ?? ver.testPlanId,
            ver.designId ? (idMap.get(ver.designId) ?? ver.designId) : null,
            idMap.get(ver.appId) ?? ver.appId,
            ver.testReportId ? (idMap.get(ver.testReportId) ?? ver.testReportId) : null,
            ver.acceptedBy,
            ver.createdAt,
          );
        }
        for (const d of all("SELECT * FROM decisions WHERE project_id = ? ORDER BY created_at", sourceId)) {
          run(
            "INSERT INTO decisions (id, project_id, source, title, detail, created_at) VALUES (?,?,?,?,?,?)",
            randomUUID(),
            newId,
            d.source,
            d.title,
            d.detail,
            d.created_at,
          );
        }
        return this.getProject(newId)!;
      });
    },

    createRun(r) {
      assertWritable(r.projectId);
      run(
        "INSERT INTO runs (id, project_id, entry, status, fix_count, stages, error, created_at, finished_at, gate_deadline) VALUES (?,?,?,?,?,?,?,?,?,?)",
        r.id,
        r.projectId,
        JSON.stringify(r.entry),
        r.status,
        r.fixCount,
        JSON.stringify(r.stages),
        r.error ? JSON.stringify(r.error) : null,
        r.createdAt,
        r.finishedAt,
        r.gateDeadline ?? null,
      );
    },

    updateRun(id, patch) {
      const cur = this.getRun(id);
      if (!cur) throw new Error(`运行不存在：${id}`);
      const next = { ...cur, ...patch };
      run(
        "UPDATE runs SET status = ?, fix_count = ?, stages = ?, error = ?, finished_at = ?, gate_deadline = ? WHERE id = ?",
        next.status,
        next.fixCount,
        JSON.stringify(next.stages),
        next.error ? JSON.stringify(next.error) : null,
        next.finishedAt,
        next.gateDeadline ?? null,
        id,
      );
    },

    getRun(id) {
      const r = get("SELECT * FROM runs WHERE id = ?", id);
      return r ? mapRun(r) : null;
    },

    activeRun(projectId) {
      const r = get(
        `SELECT * FROM runs WHERE project_id = ? AND status NOT IN (${TERMINAL}) ORDER BY created_at DESC LIMIT 1`,
        projectId,
        ...TERMINAL_RUN_STATUSES,
      );
      return r ? mapRun(r) : null;
    },

    latestRun(projectId) {
      const r = get("SELECT * FROM runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1", projectId);
      return r ? mapRun(r) : null;
    },

    nonTerminalRuns() {
      return all(`SELECT * FROM runs WHERE status NOT IN (${TERMINAL}) ORDER BY created_at`, ...TERMINAL_RUN_STATUSES).map(mapRun);
    },

    saveArtifact(a) {
      assertWritable(a.projectId);
      return tx(() => insertArtifact(a, a.projectId));
    },

    saveArtifactDirect(a) {
      return tx(() => insertArtifact(a, a.projectId));
    },

    getArtifact(id) {
      const r = get("SELECT * FROM artifacts WHERE id = ?", id);
      return r ? mapArtifact(r) : null;
    },

    markStale(projectId, kinds) {
      assertWritable(projectId);
      if (!kinds.length) return;
      run(
        `UPDATE artifacts SET status = 'stale' WHERE project_id = ? AND kind IN (${kinds.map(() => "?").join(",")}) AND status = 'current'`,
        projectId,
        ...kinds,
      );
    },

    promoteArtifacts(projectId, ids) {
      assertWritable(projectId);
      tx(() => {
        run("UPDATE artifacts SET status = 'superseded' WHERE project_id = ? AND status = 'current'", projectId);
        if (ids.length) {
          run(`UPDATE artifacts SET status = 'current' WHERE project_id = ? AND id IN (${ids.map(() => "?").join(",")})`, projectId, ...ids);
        }
      });
    },

    currentArtifacts(projectId) {
      const out: Partial<Record<ArtifactKind, Artifact>> = {};
      for (const r of all("SELECT * FROM artifacts WHERE project_id = ? AND status = 'current'", projectId)) {
        const a = mapArtifact(r);
        out[a.kind] = a;
      }
      return out;
    },

    listArtifacts(projectId, kind) {
      return all("SELECT * FROM artifacts WHERE project_id = ? AND kind = ? ORDER BY revision", projectId, kind).map(mapArtifact);
    },

    createVersion(v) {
      assertWritable(v.projectId);
      run(
        "INSERT INTO versions (id, project_id, number, spec_id, test_plan_id, design_id, app_id, test_report_id, accepted_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
        v.id,
        v.projectId,
        v.number,
        v.specId,
        v.testPlanId,
        v.designId,
        v.appId,
        v.testReportId,
        v.acceptedBy,
        v.createdAt,
      );
    },

    listVersions(projectId) {
      return all("SELECT * FROM versions WHERE project_id = ? ORDER BY number", projectId).map(mapVersion);
    },

    addDecision(d) {
      assertWritable(d.projectId);
      run(
        "INSERT INTO decisions (id, project_id, source, title, detail, created_at) VALUES (?,?,?,?,?,?)",
        d.id ?? randomUUID(),
        d.projectId,
        d.source,
        d.title,
        d.detail ?? "",
        d.createdAt,
      );
    },

    listDecisions(projectId) {
      return all("SELECT * FROM decisions WHERE project_id = ? ORDER BY created_at, rowid", projectId).map((r) => ({
        id: r.id,
        projectId: r.project_id,
        source: r.source,
        title: r.title,
        detail: r.detail,
        createdAt: r.created_at,
      }));
    },

    addRunCount(ipHash, day) {
      run(
        "INSERT INTO usage_log (ip_hash, day, runs, input_tokens, output_tokens) VALUES (?,?,1,0,0) ON CONFLICT (ip_hash, day) DO UPDATE SET runs = runs + 1",
        ipHash,
        day,
      );
    },

    addUsage(ipHash, day, inputTokens, outputTokens) {
      run(
        "INSERT INTO usage_log (ip_hash, day, runs, input_tokens, output_tokens) VALUES (?,?,0,?,?) ON CONFLICT (ip_hash, day) DO UPDATE SET input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens",
        ipHash,
        day,
        inputTokens,
        outputTokens,
      );
    },

    usageOf(ipHash, day) {
      const r = get("SELECT runs, input_tokens, output_tokens FROM usage_log WHERE ip_hash = ? AND day = ?", ipHash, day);
      return r ? { runs: r.runs, inputTokens: r.input_tokens, outputTokens: r.output_tokens } : { runs: 0, inputTokens: 0, outputTokens: 0 };
    },

    dayOutputTokens(day) {
      const r = get("SELECT COALESCE(SUM(output_tokens), 0) AS total FROM usage_log WHERE day = ?", day);
      return Number(r?.total ?? 0);
    },
  };
}
