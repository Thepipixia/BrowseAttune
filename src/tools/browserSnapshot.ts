import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";

export type BrowserSnapshotScope = "viewport" | "full_page";

export interface BrowserSnapshotElement {
  index: number;
  tag: string;
  role?: string;
  name: string;
  type?: string;
  value?: string;
  disabled: boolean;
  checked?: boolean;
  expanded?: boolean;
  options?: string[];
}

export interface BrowserSnapshot {
  snapshotId: string;
  title: string;
  url: string;
  scope: BrowserSnapshotScope;
  viewport: {
    width: number;
    height: number;
    scrollX: number;
    scrollY: number;
    pageWidth: number;
    pageHeight: number;
  };
  pageText: string;
  pageTextTruncated: boolean;
  elements: BrowserSnapshotElement[];
  elementsTruncated: boolean;
}

const snapshotParameters = Type.Object({
  scope: Type.Optional(Type.Union([
    Type.Literal("viewport"),
    Type.Literal("full_page"),
  ], {
    description: "viewport 仅返回当前视口附近的元素；full_page 返回整个页面中的元素",
  })),
  maxElements: Type.Optional(Type.Integer({
    minimum: 1,
    maximum: 300,
    description: "最多返回的可交互元素数量，默认 120",
  })),
  maxTextCharacters: Type.Optional(Type.Integer({
    minimum: 0,
    maximum: 30_000,
    description: "最多返回的页面正文字符数，默认 12000；传 0 时不返回正文",
  })),
});

function collectBrowserSnapshot(
  scope: BrowserSnapshotScope,
  maxElements: number,
  maxTextCharacters: number,
): BrowserSnapshot {
  const indexAttribute = "data-pi-agent-index";
  const snapshotAttribute = "data-pi-agent-snapshot-id";
  const semanticInteractiveSelector = [
    "a[href]",
    "button",
    "input:not([type='hidden'])",
    "textarea",
    "select",
    "summary",
    "[contenteditable='true']",
    "[tabindex]:not([tabindex='-1'])",
    "[role='button']",
    "[role='link']",
    "[role='checkbox']",
    "[role='radio']",
    "[role='switch']",
    "[role='tab']",
    "[role='menuitem']",
    "[role='option']",
    "[role='textbox']",
    "[role='combobox']",
    "[role='menuitemcheckbox']",
    "[role='menuitemradio']",
    "[role='searchbox']",
    "[role='slider']",
    "[role='spinbutton']",
    "[role='treeitem']",
  ].join(",");

  document.querySelectorAll(`[${indexAttribute}]`).forEach((element) => {
    element.removeAttribute(indexAttribute);
  });

  const snapshotId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  document.documentElement.setAttribute(snapshotAttribute, snapshotId);

  const styleCache = new WeakMap<HTMLElement, CSSStyleDeclaration>();
  const getStyle = (element: HTMLElement): CSSStyleDeclaration => {
    const cached = styleCache.get(element);
    if (cached) return cached;
    const style = window.getComputedStyle(element);
    styleCache.set(element, style);
    return style;
  };

  const isVisible = (element: HTMLElement): boolean => {
    const style = getStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }
    if (element.closest("[aria-hidden='true'], [hidden], [inert]")) return false;

    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (scope === "full_page") return true;

    const margin = 200;
    return rect.bottom >= -margin
      && rect.right >= -margin
      && rect.top <= window.innerHeight + margin
      && rect.left <= window.innerWidth + margin;
  };

  const hasDirectInteractionSignal = (element: HTMLElement): boolean => (
    element.matches(semanticInteractiveSelector)
    || element.hasAttribute("onclick")
    || typeof element.onclick === "function"
    || element.hasAttribute("data-action")
    || element.hasAttribute("aria-controls")
    || element.hasAttribute("aria-haspopup")
  );

  const isInteractive = (element: HTMLElement): boolean => {
    if (hasDirectInteractionSignal(element)) return true;
    if (getStyle(element).cursor !== "pointer") return false;

    // cursor 会继承给内部 span；只保留首个指针容器，避免同一按钮生成多个编号。
    const parent = element.parentElement;
    return !parent || (getStyle(parent).cursor !== "pointer" && !hasDirectInteractionSignal(parent));
  };

  const getElementName = (element: HTMLElement): string => {
    const control = element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    const labelText = "labels" in control
      ? Array.from(control.labels ?? []).map((label) => label.innerText.trim()).filter(Boolean).join(" ")
      : "";
    const directName = element.getAttribute("aria-label")
      ?? element.getAttribute("title")
      ?? element.getAttribute("alt")
      ?? element.getAttribute("placeholder")
      ?? labelText;
    const text = directName || element.innerText || element.textContent || "";
    return text.replace(/\s+/g, " ").trim().slice(0, 160);
  };

  // 参考 Page Agent：除标准控件外，也识别业务组件常见的 pointer 与事件信号。
  const candidates = Array.from(document.body.querySelectorAll<HTMLElement>("*"))
    .filter((element) => isVisible(element) && isInteractive(element));
  const elements = candidates.slice(0, maxElements).map((element, index): BrowserSnapshotElement => {
    element.setAttribute(indexAttribute, String(index));
    const input = element instanceof HTMLInputElement ? element : undefined;
    const select = element instanceof HTMLSelectElement ? element : undefined;
    const rawValue = "value" in element ? String((element as HTMLInputElement).value ?? "") : "";
    const value = input?.type === "password" ? "（已隐藏）" : rawValue.slice(0, 160);
    const ariaChecked = element.getAttribute("aria-checked");
    const ariaExpanded = element.getAttribute("aria-expanded");

    return {
      index,
      tag: element.tagName.toLowerCase(),
      role: element.getAttribute("role") || undefined,
      name: getElementName(element),
      type: element.getAttribute("type") || undefined,
      value: value || undefined,
      disabled: element.matches(":disabled") || element.getAttribute("aria-disabled") === "true",
      checked: input && ["checkbox", "radio"].includes(input.type)
        ? input.checked
        : ariaChecked === null ? undefined : ariaChecked === "true",
      expanded: ariaExpanded === null ? undefined : ariaExpanded === "true",
      options: select
        ? Array.from(select.options).slice(0, 30).map((option) => option.text.trim()).filter(Boolean)
        : undefined,
    };
  });

  const contentRoot = document.querySelector<HTMLElement>("main, article, [role='main']") ?? document.body;
  const normalizedText = maxTextCharacters > 0
    ? (contentRoot?.innerText ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
    : "";

  return {
    snapshotId,
    title: document.title,
    url: window.location.href,
    scope,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      pageWidth: document.documentElement.scrollWidth,
      pageHeight: document.documentElement.scrollHeight,
    },
    pageText: normalizedText.slice(0, maxTextCharacters),
    pageTextTruncated: normalizedText.length > maxTextCharacters,
    elements,
    elementsTruncated: candidates.length > maxElements,
  };
}

function formatElement(element: BrowserSnapshotElement): string {
  const attributes = [
    element.role ? `role=${JSON.stringify(element.role)}` : "",
    element.type ? `type=${JSON.stringify(element.type)}` : "",
    element.value ? `value=${JSON.stringify(element.value)}` : "",
    element.disabled ? "disabled=true" : "",
    element.checked === undefined ? "" : `checked=${element.checked}`,
    element.expanded === undefined ? "" : `expanded=${element.expanded}`,
  ].filter(Boolean).join(" ");
  const options = element.options?.length ? ` options=${JSON.stringify(element.options)}` : "";
  const name = element.name ? `>${element.name}` : "";
  return `[${element.index}]<${element.tag}${attributes ? ` ${attributes}` : ""}${name} />${options}`;
}

export const browserSnapshotTool: AgentTool<typeof snapshotParameters, BrowserSnapshot> = {
  name: "browser_snapshot",
  label: "观察当前网页",
  description: "读取当前活动页面的正文、滚动位置和带编号的可交互元素。执行点击、输入、选择等动作前必须先调用，并把返回的 snapshotId 传给 browser_action。",
  parameters: snapshotParameters,
  executionMode: "sequential",
  execute: async (_toolCallId, parameters) => {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.id) throw new Error("无法获取当前活动标签页");
    if (activeTab.url && !/^https?:/i.test(activeTab.url)) {
      throw new Error("当前页面受 Chrome 保护，扩展无法观察或操作");
    }

    try {
      const [injectionResult] = await chrome.scripting.executeScript({
        target: { tabId: activeTab.id },
        func: collectBrowserSnapshot,
        args: [
          parameters.scope ?? "viewport",
          parameters.maxElements ?? 120,
          parameters.maxTextCharacters ?? 12_000,
        ],
      });
      const snapshot = injectionResult?.result;
      if (!snapshot) throw new Error("页面没有返回快照");

      const elementText = snapshot.elements.length
        ? snapshot.elements.map(formatElement).join("\n")
        : "（当前范围没有可交互元素）";
      const output = [
        `快照 ID：${snapshot.snapshotId}`,
        `标题：${snapshot.title || "（无标题）"}`,
        `URL：${snapshot.url}`,
        `视口：${snapshot.viewport.width}x${snapshot.viewport.height}，位置 (${snapshot.viewport.scrollX}, ${snapshot.viewport.scrollY})，页面 ${snapshot.viewport.pageWidth}x${snapshot.viewport.pageHeight}`,
        `可交互元素${snapshot.elementsTruncated ? "（已截断）" : ""}：`,
        elementText,
        `页面正文${snapshot.pageTextTruncated ? "（已截断）" : ""}：`,
        snapshot.pageText || "（未读取或正文为空）",
      ].join("\n");

      return { content: [{ type: "text", text: output }], details: snapshot };
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "未知错误";
      throw new Error(`观察当前网页失败：${detail}`);
    }
  },
};
