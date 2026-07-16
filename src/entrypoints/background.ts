import {
  clearPerceptionDemoState,
  getPerceptionDemoState,
  recordObservation,
} from "../perception/store";
import type { PerceptionMessage, PerceptionRuntimeEvent } from "../perception/types";

export default defineBackground(() => {
  const enableActionClick = (): void => {
    void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  };

  chrome.runtime.onInstalled.addListener(enableActionClick);
  chrome.runtime.onStartup.addListener(enableActionClick);
  enableActionClick();

  let observationQueue = Promise.resolve();
  chrome.runtime.onMessage.addListener((rawMessage: unknown, sender, sendResponse) => {
    const message = rawMessage as Partial<PerceptionMessage>;
    if (!message.type?.startsWith("perception:")) return false;

    const task = async (): Promise<unknown> => {
      if (message.type === "perception:observe") {
        const tabId = sender.tab?.id;
        if (tabId === undefined || !("observation" in message) || !message.observation) return undefined;
        const state = await recordObservation(tabId, message.observation);
        const event: PerceptionRuntimeEvent = { type: "perception:state_updated", tabId, state };
        void chrome.runtime.sendMessage(event).catch(() => undefined);
        return state;
      }
      if (!("tabId" in message) || typeof message.tabId !== "number") return undefined;
      if (message.type === "perception:bootstrap") {
        await chrome.scripting.executeScript({
          target: { tabId: message.tabId },
          files: ["content-scripts/perception.js"],
        });
        return { injected: true };
      }
      if (message.type === "perception:clear") {
        const state = await clearPerceptionDemoState(message.tabId);
        const event: PerceptionRuntimeEvent = { type: "perception:state_updated", tabId: message.tabId, state };
        void chrome.runtime.sendMessage(event).catch(() => undefined);
        return state;
      }
      return getPerceptionDemoState(message.tabId);
    };

    const result = observationQueue.then(task);
    observationQueue = result.then(() => undefined, () => undefined);
    void result.then(sendResponse, (error: unknown) => {
      sendResponse({ error: error instanceof Error ? error.message : "感知处理失败" });
    });
    return true;
  });
});
