import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";

type BrowserActionName = "click" | "fill" | "select" | "check" | "focus" | "hover" | "press" | "scroll";

interface BrowserActionResult {
  success: boolean;
  action: BrowserActionName;
  index?: number;
  element?: string;
  message: string;
  urlBefore: string;
  urlAfter: string;
}

// OpenAI-compatible Function Tool 要求 parameters 顶层必须是 object，不能使用顶层 anyOf。
// 各 action 的条件必填关系在执行前校验，兼顾不同模型网关的 Schema 兼容性。
const browserActionParameters = Type.Object({
  action: Type.Union([
    Type.Literal("click"),
    Type.Literal("fill"),
    Type.Literal("select"),
    Type.Literal("check"),
    Type.Literal("focus"),
    Type.Literal("hover"),
    Type.Literal("press"),
    Type.Literal("scroll"),
  ], { description: "要执行的网页动作" }),
  snapshotId: Type.Optional(Type.String({
    description: "browser_snapshot 返回的快照 ID；操作编号元素时必填",
  })),
  index: Type.Optional(Type.Integer({
    minimum: 0,
    description: "browser_snapshot 返回的元素编号；页面级滚动或向当前焦点发送按键时可不填",
  })),
  value: Type.Optional(Type.String({ description: "fill 的输入文本，或 select 的选项文本/value" })),
  checked: Type.Optional(Type.Boolean({ description: "check 动作期望的勾选状态" })),
  key: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 40,
    description: "press 动作的按键名称，例如 Enter、Escape、Tab、ArrowDown",
  })),
  direction: Type.Optional(Type.Union([
    Type.Literal("up"),
    Type.Literal("down"),
    Type.Literal("left"),
    Type.Literal("right"),
  ], { description: "scroll 动作的滚动方向" })),
  amount: Type.Optional(Type.Integer({
    minimum: 1,
    maximum: 5000,
    description: "scroll 动作的滚动像素，默认视口高度或宽度的 80%",
  })),
});

function performBrowserAction(parameters: {
  action: BrowserActionName;
  snapshotId?: string;
  index?: number;
  value?: string;
  checked?: boolean;
  key?: string;
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
}): BrowserActionResult {
  const indexAttribute = "data-pi-agent-index";
  const snapshotAttribute = "data-pi-agent-snapshot-id";
  const urlBefore = window.location.href;

  const getTarget = (): HTMLElement => {
    if (parameters.index === undefined) throw new Error(`${parameters.action} 动作缺少元素编号`);
    const currentSnapshotId = document.documentElement.getAttribute(snapshotAttribute);
    if (!parameters.snapshotId || currentSnapshotId !== parameters.snapshotId) {
      throw new Error("页面快照已经失效，请重新调用 browser_snapshot");
    }
    const element = document.querySelector<HTMLElement>(`[${indexAttribute}="${parameters.index}"]`);
    if (!element || !element.isConnected) {
      throw new Error(`找不到元素 ${parameters.index}，请重新调用 browser_snapshot`);
    }
    return element;
  };

  const describe = (element: HTMLElement): string => {
    const name = element.getAttribute("aria-label")
      || element.getAttribute("title")
      || element.getAttribute("placeholder")
      || element.innerText
      || element.textContent
      || "";
    return `<${element.tagName.toLowerCase()}> ${name.replace(/\s+/g, " ").trim().slice(0, 100)}`.trim();
  };

  const ensureActionable = (element: HTMLElement): void => {
    if (element.matches(":disabled") || element.getAttribute("aria-disabled") === "true") {
      throw new Error(`元素 ${parameters.index} 已禁用`);
    }
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) throw new Error(`元素 ${parameters.index} 当前不可见`);
  };

  const click = (element: HTMLElement): void => {
    ensureActionable(element);
    element.scrollIntoView({ behavior: "auto", block: "center", inline: "nearest" });
    const rect = element.getBoundingClientRect();
    const eventOptions = {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      button: 0,
    };
    element.dispatchEvent(new PointerEvent("pointerover", { ...eventOptions, pointerType: "mouse" }));
    element.dispatchEvent(new MouseEvent("mouseover", eventOptions));
    element.dispatchEvent(new PointerEvent("pointerdown", { ...eventOptions, pointerType: "mouse" }));
    element.dispatchEvent(new MouseEvent("mousedown", eventOptions));
    element.focus({ preventScroll: true });
    element.dispatchEvent(new PointerEvent("pointerup", { ...eventOptions, pointerType: "mouse" }));
    element.dispatchEvent(new MouseEvent("mouseup", eventOptions));
    element.click();
  };

  let target: HTMLElement | undefined;
  let message = "";

  switch (parameters.action) {
    case "click": {
      target = getTarget();
      click(target);
      message = `已点击元素 ${parameters.index}`;
      break;
    }
    case "fill": {
      target = getTarget();
      ensureActionable(target);
      if (parameters.value === undefined) throw new Error("fill 动作缺少 value");
      target.scrollIntoView({ behavior: "auto", block: "center", inline: "nearest" });
      target.focus({ preventScroll: true });

      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        if (target instanceof HTMLInputElement && target.type === "file") {
          throw new Error("出于浏览器安全限制，fill 不能操作文件输入框");
        }
        const prototype = target instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
        if (!setter) throw new Error("当前输入框不支持写入");
        setter.call(target, parameters.value);
      } else if (target.isContentEditable) {
        target.textContent = parameters.value;
      } else {
        throw new Error("目标元素不是输入框、文本域或可编辑元素");
      }

      target.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: parameters.value,
      }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
      message = `已向元素 ${parameters.index} 输入文本`;
      break;
    }
    case "select": {
      target = getTarget();
      ensureActionable(target);
      if (!(target instanceof HTMLSelectElement)) throw new Error("目标元素不是原生下拉框");
      if (parameters.value === undefined) throw new Error("select 动作缺少 value");
      const option = Array.from(target.options).find((item) => (
        item.value === parameters.value || item.text.trim() === parameters.value?.trim()
      ));
      if (!option) throw new Error(`下拉框中不存在选项：${parameters.value}`);
      target.value = option.value;
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
      message = `已在元素 ${parameters.index} 选择 ${option.text.trim()}`;
      break;
    }
    case "check": {
      target = getTarget();
      ensureActionable(target);
      if (parameters.checked === undefined) throw new Error("check 动作缺少 checked");
      if (target instanceof HTMLInputElement && ["checkbox", "radio"].includes(target.type)) {
        if (target.checked !== parameters.checked) click(target);
      } else if (["checkbox", "radio", "switch"].includes(target.getAttribute("role") ?? "")) {
        const current = target.getAttribute("aria-checked") === "true";
        if (current !== parameters.checked) click(target);
      } else {
        throw new Error("目标元素不是复选框、单选框或开关");
      }
      message = `已将元素 ${parameters.index} 的勾选状态设置为 ${parameters.checked}`;
      break;
    }
    case "focus": {
      target = getTarget();
      ensureActionable(target);
      target.scrollIntoView({ behavior: "auto", block: "center", inline: "nearest" });
      target.focus({ preventScroll: true });
      message = `已聚焦元素 ${parameters.index}`;
      break;
    }
    case "hover": {
      target = getTarget();
      ensureActionable(target);
      target.scrollIntoView({ behavior: "auto", block: "center", inline: "nearest" });
      const rect = target.getBoundingClientRect();
      const pointerOptions = {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      };
      target.dispatchEvent(new PointerEvent("pointerover", { ...pointerOptions, pointerType: "mouse" }));
      target.dispatchEvent(new PointerEvent("pointerenter", { ...pointerOptions, pointerType: "mouse", bubbles: false }));
      target.dispatchEvent(new MouseEvent("mouseover", pointerOptions));
      target.dispatchEvent(new MouseEvent("mouseenter", { ...pointerOptions, bubbles: false }));
      message = `已悬停在元素 ${parameters.index}`;
      break;
    }
    case "press": {
      target = parameters.index === undefined ? document.activeElement as HTMLElement | null ?? undefined : getTarget();
      if (!target) throw new Error("当前页面没有可接收按键的焦点元素");
      if (!parameters.key) throw new Error("press 动作缺少 key");
      target.dispatchEvent(new KeyboardEvent("keydown", { key: parameters.key, bubbles: true, cancelable: true }));
      target.dispatchEvent(new KeyboardEvent("keyup", { key: parameters.key, bubbles: true, cancelable: true }));
      message = `已向${parameters.index === undefined ? "当前焦点元素" : `元素 ${parameters.index}`}发送按键 ${parameters.key}`;
      break;
    }
    case "scroll": {
      if (!parameters.direction) throw new Error("scroll 动作缺少 direction");
      target = parameters.index === undefined ? undefined : getTarget();
      const horizontal = parameters.direction === "left" || parameters.direction === "right";
      const defaultAmount = Math.round((horizontal ? window.innerWidth : window.innerHeight) * 0.8);
      const signedAmount = (parameters.direction === "up" || parameters.direction === "left" ? -1 : 1)
        * (parameters.amount ?? defaultAmount);
      let scrollTarget: HTMLElement | undefined;

      if (target) {
        let current: HTMLElement | null = target;
        while (current && current !== document.body) {
          const style = window.getComputedStyle(current);
          const overflow = horizontal ? style.overflowX : style.overflowY;
          const scrollable = horizontal
            ? current.scrollWidth > current.clientWidth
            : current.scrollHeight > current.clientHeight;
          if (/(auto|scroll|overlay)/.test(overflow) && scrollable) {
            scrollTarget = current;
            break;
          }
          current = current.parentElement;
        }
      }

      if (scrollTarget) {
        scrollTarget.scrollBy({
          left: horizontal ? signedAmount : 0,
          top: horizontal ? 0 : signedAmount,
          behavior: "auto",
        });
      } else {
        window.scrollBy({
          left: horizontal ? signedAmount : 0,
          top: horizontal ? 0 : signedAmount,
          behavior: "auto",
        });
      }
      message = `已向${parameters.direction}滚动 ${Math.abs(signedAmount)} 像素`;
      break;
    }
  }

  // DOM 操作可能触发同步重渲染；强制下一步重新观察，避免复用陈旧编号。
  document.documentElement.removeAttribute(snapshotAttribute);

  return {
    success: true,
    action: parameters.action,
    index: parameters.index,
    element: target ? describe(target) : undefined,
    message,
    urlBefore,
    urlAfter: window.location.href,
  };
}

export const browserActionTool: AgentTool<typeof browserActionParameters, BrowserActionResult> = {
  name: "browser_action",
  label: "操作当前网页",
  description: "使用 browser_snapshot 返回的元素编号执行受控网页操作：点击、输入、选择、勾选、聚焦、悬停、按键和滚动。每次动作后页面快照都会失效，继续操作前必须重新观察。",
  parameters: browserActionParameters,
  executionMode: "sequential",
  execute: async (_toolCallId, parameters) => {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.id) throw new Error("无法获取当前活动标签页");
    if (activeTab.url && !/^https?:/i.test(activeTab.url)) {
      throw new Error("当前页面受 Chrome 保护，扩展无法操作");
    }

    try {
      const [injectionResult] = await chrome.scripting.executeScript({
        target: { tabId: activeTab.id },
        func: performBrowserAction,
        args: [parameters],
      });
      const result = injectionResult?.result;
      if (!result) throw new Error("页面没有返回操作结果");
      return {
        content: [{ type: "text", text: `${result.message}\n操作对象：${result.element ?? "页面"}\n当前 URL：${result.urlAfter}` }],
        details: result,
      };
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "未知错误";
      throw new Error(`操作当前网页失败：${detail}`);
    }
  },
};
