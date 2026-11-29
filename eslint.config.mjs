import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // 不参与检查的目录：构建产物和本地工具的状态目录
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    ".remember/**",
    ".omc/**",
    ".superpowers/**",
    ".playwright-mcp/**",
    ".claude/**",
  ]),
  {
    // 分层依赖规则（docs/architecture.md 第 3 章）：编排层是纯逻辑，不能碰 IO
    files: ["src/lib/orchestration/**/*.ts", "!src/lib/orchestration/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "node:fs",
                "node:net",
                "node:http",
                "node:sqlite",
                "node:child_process",
                "next/*",
                "**/db/**",
                "**/model/**",
                "**/runs/**",
                "**/guardrails/**",
                "**/server/**",
              ],
              message: "编排层不能导入有 IO 的模块（见 docs/architecture.md 第 3 章）。",
            },
          ],
        },
      ],
    },
  },
  {
    // 界面只能通过 /api 访问服务端
    files: ["src/app/**/*.ts", "src/app/**/*.tsx", "src/components/**/*.ts", "src/components/**/*.tsx"],
    ignores: ["src/app/api/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/lib/model/**", "**/lib/engine/**", "**/lib/db/**", "**/lib/runs/**", "**/lib/artifacts/html*", "**/lib/acceptance/runtime*"],
              message: "界面只能通过 /api 访问服务端。",
            },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;
