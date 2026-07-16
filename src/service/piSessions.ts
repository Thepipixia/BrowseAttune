import {
  JsonlSessionRepo,
  type AgentMessage,
  type JsonlSessionMetadata,
  type Session,
  type SessionTreeEntry,
} from "@earendil-works/pi-agent-core";
import type { Model, Api, Usage } from "@earendil-works/pi-ai";
import type { SkillActivation } from "../skills/types";
import type { AgentWorkLogEntry, ChatMessage, Conversation, ToolCallActivity } from "../types";
import { opfsExecutionEnv } from "./opfsExecutionEnv";

const SESSIONS_ROOT = "/pi-agent-sessions";
const SESSION_CWD = "/browser";

const EMPTY_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const repository = new JsonlSessionRepo({ fs: opfsExecutionEnv, sessionsRoot: SESSIONS_ROOT });
const sessionCache = new Map<string, Session>();
const metadataCache = new Map<string, JsonlSessionMetadata>();

type SessionId = ReturnType<Crypto["randomUUID"]>;

function toSessionId(id: string): SessionId {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error(`无效的会话 ID：${id}`);
  }
  return id as SessionId;
}

function textContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: "text"; text: string } => {
      if (typeof block !== "object" || block === null) return false;
      const record = block as Record<string, unknown>;
      return record.type === "text" && typeof record.text === "string";
    })
    .map((block) => block.text)
    .join("");
}

function reasoningContent(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: "thinking"; thinking: string; redacted?: boolean } => {
      if (typeof block !== "object" || block === null) return false;
      const record = block as Record<string, unknown>;
      return record.type === "thinking" && typeof record.thinking === "string";
    })
    // 被安全策略隐藏的块不应把不透明内容暴露到 UI。
    .filter((block) => !block.redacted)
    .map((block) => block.thinking)
    .join("");
}

function toolCalls(content: unknown): Array<{ id: string; name: string; arguments: Record<string, unknown> }> {
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    if (typeof block !== "object" || block === null) return [];
    const record = block as Record<string, unknown>;
    if (record.type !== "toolCall" || typeof record.id !== "string" || typeof record.name !== "string") return [];
    const args = typeof record.arguments === "object" && record.arguments !== null && !Array.isArray(record.arguments)
      ? record.arguments as Record<string, unknown>
      : {};
    return [{ id: record.id, name: record.name, arguments: args }];
  });
}

function activityTarget(toolName: string, args: Record<string, unknown>): Pick<ToolCallActivity, "verb" | "target"> {
  const path = typeof args.path === "string" ? args.path : undefined;
  const mode = typeof args.mode === "string" ? args.mode : undefined;
  const skillName = typeof args.name === "string" ? args.name : undefined;
  if (toolName === "read_current_page") {
    return { verb: "Read", target: mode === "selection" ? "当前选区" : "当前 Chrome 页面" };
  }
  if (toolName === "list_directory") return { verb: "List", target: path ?? "本地工作目录" };
  if (toolName === "read_file") return { verb: "Read", target: path ?? "本地文件" };
  if (toolName === "activate_skill") return { verb: "Load Skill", target: skillName ?? "Skill" };
  if (toolName === "read_skill_resource") {
    return { verb: "Read", target: [skillName ?? "Skill", path].filter(Boolean).join("/") };
  }
  return { verb: "Run", target: toolName };
}

function workLogEntries(
  content: unknown,
  timestamp: number,
  entryId: string,
  includeText: boolean,
): AgentWorkLogEntry[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((block, index): AgentWorkLogEntry[] => {
    const reasoning = reasoningContent([block]);
    if (reasoning) {
      return [{ id: `${entryId}:thinking:${index}`, type: "thinking", content: reasoning }];
    }
    const text = includeText ? textContent([block]) : "";
    if (text) {
      return [{ id: `${entryId}:narrative:${index}`, type: "narrative", content: text }];
    }
    const call = toolCalls([block])[0];
    if (!call) return [];
    const toolCall: ToolCallActivity = {
      id: call.id,
      toolName: call.name,
      ...activityTarget(call.name, call.arguments),
      status: "running",
      startedAt: timestamp,
    };
    return [{ id: call.id, type: "tool", toolCall }];
  });
}

function skillActivation(message: AgentMessage): SkillActivation | undefined {
  if (message.role !== "toolResult" || message.toolName !== "activate_skill" || message.isError) return undefined;
  if (typeof message.details !== "object" || message.details === null || Array.isArray(message.details)) return undefined;
  const details = message.details as Record<string, unknown>;
  if (
    typeof details.name !== "string"
    || typeof details.version !== "string"
    || typeof details.contentHash !== "string"
  ) return undefined;
  return {
    name: details.name,
    version: details.version,
    contentHash: details.contentHash,
    activatedAt: message.timestamp,
  };
}

function storedSkillActivation(value: unknown): SkillActivation | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.name !== "string"
    || typeof record.version !== "string"
    || typeof record.contentHash !== "string"
    || typeof record.activatedAt !== "number"
  ) return undefined;
  return {
    name: record.name,
    version: record.version,
    contentHash: record.contentHash,
    activatedAt: record.activatedAt,
  };
}

function appendSkillActivation(message: ChatMessage | undefined, activation: SkillActivation | undefined): void {
  if (!message || !activation) return;
  if ((message.skillActivations ?? []).some((item) => item.name === activation.name)) return;
  message.skillActivations = [...(message.skillActivations ?? []), activation];
}

function toChatMessages(entries: SessionTreeEntry[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  let currentAssistant: ChatMessage | undefined;
  let nextDisplayPrompt: string | undefined;

  for (const entry of entries) {
    if (entry.type === "custom" && entry.customType === "display_prompt") {
      const data = typeof entry.data === "object" && entry.data !== null && !Array.isArray(entry.data)
        ? entry.data as Record<string, unknown>
        : {};
      nextDisplayPrompt = typeof data.content === "string" ? data.content : undefined;
      continue;
    }
    if (entry.type === "custom" && entry.customType === "skill_activation") {
      appendSkillActivation(currentAssistant, storedSkillActivation(entry.data));
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user") {
      currentAssistant = undefined;
      messages.push({
        id: entry.id,
        role: "user",
        content: nextDisplayPrompt ?? textContent(message.content),
        createdAt: message.timestamp,
        status: "done",
      });
      nextDisplayPrompt = undefined;
      continue;
    }

    if (message.role === "assistant") {
      const text = textContent(message.content);
      const reasoning = reasoningContent(message.content);
      const calls = toolCalls(message.content);
      const failureText = message.stopReason === "aborted"
        ? "已停止生成"
        : message.stopReason === "error" ? `请求失败：${message.errorMessage || "未知错误"}` : "";
      currentAssistant ??= {
        id: entry.id,
        role: "assistant",
        content: "",
        createdAt: message.timestamp,
        status: "done",
      };
      if (!messages.includes(currentAssistant)) messages.push(currentAssistant);

      if (reasoning) {
        currentAssistant.reasoningContent = `${currentAssistant.reasoningContent ?? ""}${reasoning}`;
      }
      currentAssistant.workLogEntries = [
        ...(currentAssistant.workLogEntries ?? []),
        ...workLogEntries(message.content, message.timestamp, entry.id, calls.length > 0),
      ];

      if (calls.length) {
        currentAssistant.executionContent = [currentAssistant.executionContent, text]
          .filter((value): value is string => Boolean(value?.trim()))
          .join("\n\n");
        currentAssistant.toolCalls = [
          ...(currentAssistant.toolCalls ?? []),
          ...calls.map((call): ToolCallActivity => ({
            id: call.id,
            toolName: call.name,
            ...activityTarget(call.name, call.arguments),
            status: "running",
            startedAt: message.timestamp,
          })),
        ];
      } else if (text || failureText) {
        currentAssistant.content = [currentAssistant.content, text || failureText].filter(Boolean).join("\n\n");
      }
      currentAssistant.finishedAt = message.timestamp;
      if (message.stopReason === "error" || message.stopReason === "aborted") currentAssistant.status = "error";
      continue;
    }

    if (message.role === "toolResult" && currentAssistant) {
      const resultText = textContent(message.content);
      appendSkillActivation(currentAssistant, skillActivation(message));
      currentAssistant.toolCalls = (currentAssistant.toolCalls ?? []).map((call) => call.id === message.toolCallId
        ? {
            ...call,
            status: message.isError ? "error" : "success",
            finishedAt: message.timestamp,
            errorMessage: message.isError ? resultText : undefined,
          }
        : call);
      currentAssistant.workLogEntries = currentAssistant.workLogEntries?.map((workLogEntry) => (
        workLogEntry.type === "tool" && workLogEntry.toolCall.id === message.toolCallId
          ? {
              ...workLogEntry,
              toolCall: {
                ...workLogEntry.toolCall,
                status: message.isError ? "error" : "success",
                finishedAt: message.timestamp,
                errorMessage: message.isError ? resultText : undefined,
              },
            }
          : workLogEntry
      ));
    }
  }

  return messages;
}

function latestTimestamp(entries: SessionTreeEntry[], fallback: number): number {
  return entries.reduce((latest, entry) => Math.max(latest, Date.parse(entry.timestamp) || fallback), fallback);
}

async function sessionToConversation(session: Session): Promise<Conversation> {
  const metadata = await session.getMetadata();
  const entries = await session.getBranch();
  const messages = toChatMessages(entries);
  const firstUserMessage = messages.find((message) => message.role === "user")?.content.trim();
  return {
    id: metadata.id,
    title: (await session.getSessionName())?.trim() || firstUserMessage?.slice(0, 24) || "新对话",
    createdAt: Date.parse(metadata.createdAt),
    updatedAt: latestTimestamp(entries, Date.parse(metadata.createdAt)),
    messages,
  };
}

async function refreshMetadata(): Promise<JsonlSessionMetadata[]> {
  const metadata = await repository.list({ cwd: SESSION_CWD });
  metadataCache.clear();
  metadata.forEach((item) => metadataCache.set(item.id, item));
  return metadata;
}

export async function requestPersistentOpfs(): Promise<void> {
  try {
    if (navigator.storage.persist) await navigator.storage.persist();
  } catch {
    // 持久化授权失败不阻断会话；OPFS 仍可在浏览器默认配额下工作。
  }
}

export async function listPiConversations(): Promise<Conversation[]> {
  const metadata = await refreshMetadata();
  const conversations = await Promise.all(metadata.map(async (item) => {
    const session = await repository.open(item);
    sessionCache.set(item.id, session);
    return sessionToConversation(session);
  }));
  return conversations.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getPiSession(id: string): Promise<Session> {
  const cached = sessionCache.get(id);
  if (cached) return cached;
  const metadata = metadataCache.get(id) ?? (await refreshMetadata()).find((item) => item.id === id);
  if (!metadata) throw new Error(`找不到会话 ${id}`);
  const session = await repository.open(metadata);
  sessionCache.set(id, session);
  return session;
}

export async function getOrCreatePiSession(id: string): Promise<Session> {
  try {
    return await getPiSession(id);
  } catch (error: unknown) {
    if (!(error instanceof Error) || !error.message.startsWith("找不到会话")) throw error;
    await createPiConversation(id);
    return getPiSession(id);
  }
}

export async function createPiConversation(id: string = crypto.randomUUID()): Promise<Conversation> {
  const session = await repository.create({ id: toSessionId(id), cwd: SESSION_CWD });
  const metadata = await session.getMetadata() as JsonlSessionMetadata;
  metadataCache.set(id, metadata);
  sessionCache.set(id, session);
  await session.appendSessionName("新对话");
  return sessionToConversation(session);
}

export async function renamePiConversation(id: string, title: string): Promise<void> {
  const session = await getPiSession(id);
  await session.appendSessionName(title.trim() || "新对话");
}

export async function reloadPiConversation(id: string): Promise<Conversation> {
  return sessionToConversation(await getPiSession(id));
}

export async function appendPiDisplayPrompt(id: string, prompt: string): Promise<void> {
  await (await getOrCreatePiSession(id)).appendCustomEntry("display_prompt", { content: prompt });
}

export async function deletePiConversation(id: string): Promise<void> {
  const metadata = metadataCache.get(id) ?? (await refreshMetadata()).find((item) => item.id === id);
  if (!metadata) return;
  await repository.delete(metadata);
  metadataCache.delete(id);
  sessionCache.delete(id);
}

export function chatMessageToAgentMessage(message: ChatMessage, model: Model<Api>): AgentMessage {
  if (message.role === "user") {
    return { role: "user", content: message.content, timestamp: message.createdAt };
  }
  return {
    role: "assistant",
    content: [
      ...(message.reasoningContent ? [{ type: "thinking" as const, thinking: message.reasoningContent }] : []),
      { type: "text", text: message.content },
    ],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: EMPTY_USAGE,
    stopReason: message.status === "error" ? "error" : "stop",
    timestamp: message.createdAt,
  };
}

export async function migrateLegacyConversations(conversations: Conversation[], model: Model<Api>): Promise<void> {
  const existing = await refreshMetadata();
  if (existing.length || !conversations.length) return;
  for (const conversation of conversations) {
    const session = await repository.create({ id: toSessionId(conversation.id), cwd: SESSION_CWD });
    sessionCache.set(conversation.id, session);
    metadataCache.set(conversation.id, await session.getMetadata() as JsonlSessionMetadata);
    await session.appendSessionName(conversation.title);
    for (const message of conversation.messages) {
      if (message.status === "streaming") continue;
      await session.appendMessage(chatMessageToAgentMessage(message, model));
      for (const activation of message.skillActivations ?? []) {
        await session.appendCustomEntry("skill_activation", activation);
      }
    }
  }
}
