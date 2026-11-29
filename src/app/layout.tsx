import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "明线 · 看得见的 AI 团队",
  description: "输入想法，一支分角色的 AI 团队为你生成应用：过程看得懂，每一步改得了，验收看得见。",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="bg-bg font-sans text-text antialiased">{children}</body>
    </html>
  );
}
