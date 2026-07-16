import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";

type ReadMode = "auto" | "selection" | "page";

interface PageSnapshot {
  title: string;
  url: string;
  source: "selection" | "page";
  content: string;
  truncated: boolean;
}

const DEFAULT_MAX_CHARACTERS = 30_000;

const readCurrentPageParameters = Type.Object({
  mode: Type.Optional(Type.Union([
    Type.Literal("auto"),
    Type.Literal("selection"),
    Type.Literal("page"),
  ], {
    description: "auto 优先读取选中文本，没有选区时读取正文；selection 只读选区；page 读取正文",
  })),
  maxCharacters: Type.Optional(Type.Integer({
    minimum: 1_000,
    maximum: 50_000,
    description: "返回内容的最大字符数，默认 30000",
  })),
});

function extractPageContent(mode: ReadMode, maxCharacters: number): PageSnapshot {
  const selection = window.getSelection()?.toString().trim() ?? "";
  const shouldUseSelection = mode === "selection" || (mode === "auto" && selection.length > 0);
  const contentRoot = document.querySelector<HTMLElement>("main, article, [role='main']") ?? document.body;
  const rawContent = shouldUseSelection ? selection : contentRoot?.innerText ?? "";
  // 保留段落边界，同时清理布局产生的大量空白，减少无效上下文占用。
  const normalizedContent = rawContent
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    title: document.title,
    url: window.location.href,
    source: shouldUseSelection ? "selection" : "page",
    content: normalizedContent.slice(0, maxCharacters),
    truncated: normalizedContent.length > maxCharacters,
  };
}

export const readCurrentPageTool: AgentTool<typeof readCurrentPageParameters, PageSnapshot> = {
  name: "read_current_page",
  label: "读取当前网页",
  description: "读取浏览器当前活动标签页的标题、URL、用户选中文本或页面主要正文。用户提到当前页面、这个网页或选中内容时使用。",
  parameters: readCurrentPageParameters,
  execute: async (_toolCallId, params) => {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.id) {
      throw new Error("无法获取当前活动标签页");
    }

    const pageUrl = activeTab.url;
    if (pageUrl && !/^(https?|file):/i.test(pageUrl)) {
      throw new Error("当前页面受 Chrome 保护，扩展无法读取其内容");
    }

    const mode = params.mode ?? "auto";
    const maxCharacters = params.maxCharacters ?? DEFAULT_MAX_CHARACTERS;

    try {
      const [injectionResult] = await chrome.scripting.executeScript({
        target: { tabId: activeTab.id },
        func: extractPageContent,
        args: [mode, maxCharacters],
      });
      const snapshot = injectionResult?.result;
      if (!snapshot) {
        throw new Error("页面没有返回可读取内容");
      }
      if (mode === "selection" && !snapshot.content) {
        throw new Error("当前页面没有选中文本");
      }

      const toolText = [
        `标题：${snapshot.title || "（无标题）"}`,
        `URL：${snapshot.url}`,
        `内容来源：${snapshot.source === "selection" ? "用户选区" : "页面正文"}`,
        `内容${snapshot.truncated ? "（已截断）" : ""}：`,
        snapshot.content || "（页面正文为空）",
      ].join("\n");

      return {
        content: [{ type: "text", text: toolText }],
        details: snapshot,
      };
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "未知错误";
      if (/Cannot access contents|Missing host permission|Cannot access a chrome/i.test(detail)) {
        throw new Error("当前网站尚未授予扩展读取权限，请重新加载扩展后再试");
      }
      throw new Error(`读取当前网页失败：${detail}`);
    }
  },
};
