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
    ".deploy/**",
  ]),
]);

export default eslintConfig;
