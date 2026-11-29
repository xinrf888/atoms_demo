import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppSource } from "@/lib/types";
import { openDatabase } from "@/lib/db/connection";
import { migrate } from "@/lib/db/migrations";
import { createRepo, type Repo } from "@/lib/db/repo";
import { HttpError } from "./http";
import { applyOps, syncAppData } from "./appdata";
import { buildPreviewDocument } from "@/lib/artifacts/document";
import { projectDetail } from "@/lib/runs/detail";

let dir: string;
let db: ReturnType<typeof openDatabase>;
let repo: Repo;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "openline-api-"));
  db = openDatabase(path.join(dir, "t.db"));
  migrate(db);
  repo = createRepo(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("applyOps", () => {
  it("依次应用写入、删除、清空，返回新对象", () => {
    const data = { a: "1", b: "2" };
    const out = applyOps(data, [
      { op: "set", key: "c", value: "3" },
      { op: "remove", key: "a", value: null },
      { op: "set", key: "b", value: "22" },
    ]);
    expect(out).toEqual({ b: "22", c: "3" });
    expect(data).toEqual({ a: "1", b: "2" });
    expect(applyOps(out, [{ op: "clear", key: null, value: null }])).toEqual({});
  });

  it("不让 __proto__ 这类键污染原型", () => {
    const out = applyOps({}, [{ op: "set", key: "__proto__", value: "x" }]);
    expect(Object.prototype.hasOwnProperty.call(out, "__proto__")).toBe(false);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

describe("syncAppData", () => {
  it("把沙箱里的写操作合并进项目的数据", () => {
    repo.createProject({ id: "p", name: "x" });
    syncAppData(repo, "p", [{ op: "set", key: "tasks", value: "[]" }]);
    expect(repo.getProject("p")!.appData).toEqual({ tasks: "[]" });
  });

  it("示例项目的数据不会被改", () => {
    repo.createProject({ id: "s", name: "示例", seeded: true });
    expect(() => syncAppData(repo, "s", [{ op: "set", key: "a", value: "1" }])).toThrow(expect.objectContaining({ name: "SeededProjectError" }));
  });

  it("超过大小上限时拒绝", () => {
    repo.createProject({ id: "p", name: "x" });
    const big = "a".repeat(256_001);
    expect(() => syncAppData(repo, "p", [{ op: "set", key: "big", value: big }])).toThrow(expect.objectContaining({ status: 413 }));
    expect(repo.getProject("p")!.appData).toEqual({});
  });
});

describe("buildPreviewDocument", () => {
  const app: AppSource = { title: "待办", styles: ["body{color:red}"], headHtml: "", bodyHtml: "<p>你好</p>" };
  it("运行时排在应用前面，带着初始数据，禁止联网", () => {
    const doc = buildPreviewDocument(app, { tasks: "[1]" });
    expect(doc.indexOf("__OPENLINE_SEED__")).toBeLessThan(doc.indexOf("<p>你好</p>"));
    expect(doc).toContain('"tasks":"[1]"');
    expect(doc).toContain("connect-src 'none'");
    expect(doc).toContain("body{color:red}");
  });
});

describe("projectDetail", () => {
  const app: AppSource = { title: "待办", styles: [], headHtml: "", bodyHtml: "<p>你好</p>" };
  it("带出现行的产出物、预览文档、运行、版本和决策", () => {
    repo.createProject({ id: "p", name: "待办" });
    repo.saveArtifact({ projectId: "p", runId: null, kind: "app_source", content: app, summary: "", prompt: null, usage: null, createdBy: "engine" });
    const d = projectDetail(repo, "p");
    expect(d.project.name).toBe("待办");
    expect((d.current.app_source?.content as AppSource).title).toBe("待办");
    expect(d.previewDocument).toContain("<p>你好</p>");
    expect(d.appStale).toBe(false);
    expect(d.run).toBeNull();
    expect(d.versions).toEqual([]);
  });

  it("代码被作废、还没重跑出来时，预览仍然显示上一版并标明是旧的", () => {
    repo.createProject({ id: "p", name: "待办" });
    repo.saveArtifact({ projectId: "p", runId: null, kind: "app_source", content: app, summary: "", prompt: null, usage: null, createdBy: "engine" });
    repo.markStale("p", ["app_source"]);
    const d = projectDetail(repo, "p");
    expect(d.current.app_source).toBeUndefined();
    expect(d.appStale).toBe(true);
    expect(d.previewDocument).toContain("<p>你好</p>");
  });

  it("项目不存在时报 404", () => {
    expect(() => projectDetail(repo, "nope")).toThrow(expect.objectContaining({ status: 404 }) as unknown as HttpError);
  });
});
