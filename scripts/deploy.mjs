#!/usr/bin/env node
/**
 * 一键部署（ADR-0007）：本机构建 → 打包 standalone 产物 → 上传 → 服务器上构建镜像 → 重启 → 健康检查。
 * 服务器地址放在 .deploy.env（不入库）的 DEPLOY_HOST 里，例如 root@203.0.113.10。
 * 任何一步失败都非零退出，并打印卡在哪一步。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS = process.platform === "win32";

function fail(message, code = 1) {
  console.error(`\n✗ ${message}`);
  process.exit(code);
}

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: WINDOWS, ...opts });
  if (r.error) fail(`${cmd} 无法执行：${r.error.message}`);
  return r.status ?? 1;
}

function step(name, fn) {
  console.log(`\n▶ ${name}`);
  const code = fn();
  if (code !== 0) fail(`卡在：${name}`, code);
}

// 1. 读取部署目标
const envPath = path.join(root, ".deploy.env");
if (!existsSync(envPath)) fail("缺少 .deploy.env（参考 .deploy.example）");
const deployEnv = Object.fromEntries(
  readFileSync(envPath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);
const host = deployEnv.DEPLOY_HOST;
if (!host) fail(".deploy.env 里没有 DEPLOY_HOST");
const hostname = host.split("@").pop();

// 2. 构建
step("构建（pnpm build）", () => sh("pnpm", ["build"]));

// 3. 打包
const sha = (spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).stdout || "nogit").trim();
const tag = `openline:${sha}-${Date.now()}`;
step("打包 standalone 产物", () => {
  const out = path.join(root, ".deploy");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(path.join(out, "bundle"), { recursive: true });
  const b = path.join(out, "bundle");
  cpSync(path.join(root, ".next", "standalone"), path.join(b, "app"), { recursive: true });
  cpSync(path.join(root, ".next", "static"), path.join(b, "static"), { recursive: true });
  cpSync(path.join(root, "public"), path.join(b, "public"), { recursive: true });
  cpSync(path.join(root, "Dockerfile"), path.join(b, "Dockerfile"));
  writeFileSync(path.join(b, "app", "VERSION"), `${sha}\n`);
  return sh("tar", ["-czf", path.join(out, "app.tgz"), "-C", b, "."]);
});

// 4. 上传
step("上传", () => {
  const c1 = sh("scp", ["-o", "BatchMode=yes", path.join(root, ".deploy", "app.tgz"), `${host}:/opt/openline/app.tgz`]);
  if (c1 !== 0) return c1;
  return sh("scp", ["-o", "BatchMode=yes", path.join(root, "compose.yaml"), `${host}:/opt/openline/compose.yaml`]);
});

// 5. 服务器上构建镜像并重启。脚本走标准输入，避免引号问题。
const remote = `set -euo pipefail
cd /opt/openline
[ -f .env ] || { echo "缺少 /opt/openline/.env"; exit 3; }
rm -rf app && mkdir -p app data
tar xzf app.tgz -C app
chown -R 1000:1000 data
docker build -q -t ${tag} app > /dev/null
docker tag ${tag} openline:latest
docker compose up -d --force-recreate --remove-orphans > /dev/null 2>&1
docker images openline --format '{{.Tag}}' | grep -v -e '^latest$' -e '^${tag.split(":")[1]}$' | xargs -r -n 1 docker rmi > /dev/null 2>&1 || true
docker ps --filter name=openline --format '容器 {{.Names}}：{{.Status}}，镜像 ${tag}'
`;
step("服务器上构建镜像并重启", () =>
  spawnSync("ssh", ["-o", "BatchMode=yes", host, "bash", "-s"], { input: remote, stdio: ["pipe", "inherit", "inherit"] }).status ?? 1,
);

// 6. 健康检查（从本机走公网访问）
step("健康检查", async () => {
  const url = `http://${hostname}:${deployEnv.DEPLOY_PORT || 3000}/api/health`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (res.ok) {
        console.log(`${url} → ${await res.text()}`);
        return 0;
      }
    } catch {
      // 还没起来，继续等
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.error(`${url} 在 60 秒内没有返回 200`);
  return 1;
});
console.log(`\n✓ 部署完成：${tag}`);
