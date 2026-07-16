import type { AgentSettings, Conversation } from "../types";

const SETTINGS_KEY = "piAgentSettings";
const CONVERSATIONS_KEY = "piAgentConversations";
const ACTIVE_ID_KEY = "piAgentActiveConversationId";

const isExtension = typeof chrome !== "undefined" && Boolean(chrome.storage?.local);

async function getValue<T>(key: string): Promise<T | undefined> {
  if (isExtension) {
    const result = await chrome.storage.local.get(key);
    return result[key] as T | undefined;
  }
  const rawValue = localStorage.getItem(key);
  return rawValue ? (JSON.parse(rawValue) as T) : undefined;
}

async function setValue<T>(key: string, value: T): Promise<void> {
  if (isExtension) {
    await chrome.storage.local.set({ [key]: value });
    return;
  }
  localStorage.setItem(key, JSON.stringify(value));
}

export const defaultSettings: AgentSettings = {
  provider: "openai",
  apiKey: "",
  modelId: "gpt-4o-mini",
  baseUrl: "",
  apiProtocol: "openai-completions",
  customModelReasoning: false,
  thinkingLevel: "off",
};

export async function loadSettings(): Promise<AgentSettings> {
  const storedSettings = await getValue<Partial<AgentSettings>>(SETTINGS_KEY);
  return { ...defaultSettings, ...storedSettings };
}

export async function saveSettings(settings: AgentSettings): Promise<void> {
  await setValue(SETTINGS_KEY, settings);
}

export async function loadConversations(): Promise<Conversation[]> {
  return (await getValue<Conversation[]>(CONVERSATIONS_KEY)) ?? [];
}

export async function clearLegacyConversations(): Promise<void> {
  if (isExtension) {
    await chrome.storage.local.remove(CONVERSATIONS_KEY);
    return;
  }
  localStorage.removeItem(CONVERSATIONS_KEY);
}

export async function loadActiveConversationId(): Promise<string | undefined> {
  return getValue<string>(ACTIVE_ID_KEY);
}

export async function saveActiveConversationId(id: string): Promise<void> {
  await setValue(ACTIVE_ID_KEY, id);
}
