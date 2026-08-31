import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "创意现场 3.0 · AI 影像生产工作台",
  description: "以项目记忆、空间画布、分镜生产、审片和可验证 Agent Run 为核心的本地 AI 影像生产工作台。",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <head>
        <script dangerouslySetInnerHTML={{ __html: `(function(){var NativeResizeObserver=window.ResizeObserver;if(NativeResizeObserver){window.ResizeObserver=class extends NativeResizeObserver{constructor(callback){super(function(entries,observer){window.requestAnimationFrame(function(){callback(entries,observer);});});}};}window.addEventListener("error",function(event){if(event.message==="ResizeObserver loop completed with undelivered notifications."||event.message==="ResizeObserver loop limit exceeded"){event.stopImmediatePropagation();event.preventDefault();}},true);})();` }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
