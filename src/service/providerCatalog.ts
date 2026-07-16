import { getModels } from "@earendil-works/pi-ai/compat";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ProviderId } from "../types";

export interface ProviderDefinition {
  id: ProviderId;
  label: string;
  keyPlaceholder: string;
  defaultModelId: string;
}

export const PROVIDERS: readonly ProviderDefinition[] = [
  { id: "openai", label: "OpenAI", keyPlaceholder: "sk-...", defaultModelId: "gpt-4.1-mini" },
  { id: "anthropic", label: "Anthropic", keyPlaceholder: "sk-ant-...", defaultModelId: "claude-sonnet-4-5" },
  { id: "google", label: "Google Gemini", keyPlaceholder: "Google AI API Key", defaultModelId: "gemini-2.5-flash" },
  { id: "deepseek", label: "DeepSeek", keyPlaceholder: "DeepSeek API Key", defaultModelId: "deepseek-v4-flash" },
  { id: "groq", label: "Groq", keyPlaceholder: "gsk_...", defaultModelId: "llama-3.3-70b-versatile" },
  { id: "xai", label: "xAI", keyPlaceholder: "xai-...", defaultModelId: "grok-3" },
  { id: "mistral", label: "Mistral", keyPlaceholder: "Mistral API Key", defaultModelId: "devstral-latest" },
  { id: "openrouter", label: "OpenRouter", keyPlaceholder: "sk-or-...", defaultModelId: "anthropic/claude-sonnet-4" },
  { id: "custom", label: "自定义网关", keyPlaceholder: "网关 API Key（无鉴权可留空）", defaultModelId: "" },
] as const;

export function getProviderModels(provider: ProviderId): Model<Api>[] {
  switch (provider) {
    case "openai": return getModels("openai");
    case "anthropic": return getModels("anthropic");
    case "google": return getModels("google");
    case "deepseek": return getModels("deepseek");
    case "groq": return getModels("groq");
    case "xai": return getModels("xai");
    case "mistral": return getModels("mistral");
    case "openrouter": return getModels("openrouter");
    case "custom": return [];
  }
}

export function getProviderDefinition(provider: ProviderId): ProviderDefinition {
  return PROVIDERS.find((item) => item.id === provider) ?? PROVIDERS[0];
}
