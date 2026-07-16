import { AgentHarness } from "@earendil-works/pi-agent-core";
import { createModels, createProvider, type Api, type Model, type ProviderStreamOptions } from "@earendil-works/pi-ai";
import { stream, streamSimple } from "@earendil-works/pi-ai/compat";
import { browserSkillRepository } from "../skills/browserSkillRepository";
import { ensureBuiltinSkills } from "../skills/builtin";
import { formatActivatedSkill, formatSkillsForPrompt, parseSkillCommand } from "../skills/piCompat";
import type { SkillActivation, SkillRepository, StoredSkill } from "../skills/types";
import { browserActionTool } from "../tools/browserAction";
import { browserSnapshotTool } from "../tools/browserSnapshot";
import { createLocalFileTools } from "../tools/localFileTools";
import { readCurrentPageTool } from "../tools/readCurrentPage";
import { createSkillTools } from "../tools/skillTools";
import type { AgentSettings, ChatMessage } from "../types";
import { opfsExecutionEnv } from "./opfsExecutionEnv";
import { appendPiDisplayPrompt, getOrCreatePiSession } from "./piSessions";
import { getProviderModels } from "./providerCatalog";

const BASE_SYSTEM_PROMPT = `You are Pi, a concise and capable browser-based assistant.
Answer in the user's language. You are running inside a browser extension without unrestricted filesystem or shell tools.
When the user refers to the current page, this page, or selected text, use read_current_page to inspect it.
When the user asks you to operate the current page, call browser_snapshot first, choose an element index from that snapshot, and then call browser_action with the same snapshotId.
Every browser_action invalidates the previous snapshot. Observe the page again before the next action and verify the result instead of assuming success.
Never invent element indexes, reuse an expired snapshot, or use browser actions for unrelated tasks.
Before a consequential action that submits, sends, deletes, purchases, or publishes, ask for confirmation unless the user explicitly authorized that exact action in the current request.
Never claim to have accessed or operated the current page unless the corresponding tool completed successfully.`;

const LOCAL_FILES_PROMPT = `The user has explicitly authorized one local workspace directory.
Use list_directory and read_file when local file contents are needed. All paths must be relative to that workspace.
You have read-only access. Never claim that you modified, created, or deleted a local file.`;

function uniqueActivations(messages: ChatMessage[]): SkillActivation[] {
  const byName = new Map<string, SkillActivation>();
  for (const message of messages) {
    for (const activation of message.skillActivations ?? []) {
      if (!byName.has(activation.name)) byName.set(activation.name, activation);
    }
  }
  return Array.from(byName.values());
}

export interface RunPiAgentOptions {
  conversationId: string;
  settings: AgentSettings;
  history: ChatMessage[];
  prompt: string;
  workspaceHandle?: FileSystemDirectoryHandle;
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
  onThinkingDelta?: (delta: string) => void;
  onToolCall?: (event: ToolCallProgressEvent) => void;
  skillRepository?: SkillRepository;
}

export interface RunPiAgentResult {
  response: string;
  skillActivations: SkillActivation[];
}

interface PiRuntime {
  harness: AgentHarness;
  configKey: string;
  workspaceHandle?: FileSystemDirectoryHandle;
  newActivations: Map<string, SkillActivation>;
}

const runtimes = new Map<string, PiRuntime>();

export type ToolCallProgressEvent =
  | {
      type: "start";
      id: string;
      toolName: string;
      arguments: Record<string, unknown>;
      timestamp: number;
    }
  | {
      type: "end";
      id: string;
      toolName: string;
      isError: boolean;
      errorMessage?: string;
      details: Record<string, unknown>;
      timestamp: number;
    };

function toRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function toolErrorMessage(result: unknown): string | undefined {
  const content = toRecord(result).content;
  if (!Array.isArray(content)) return undefined;
  const firstText = content.find((item) => toRecord(item).type === "text");
  const text = toRecord(firstText).text;
  return typeof text === "string" ? text : undefined;
}

export function resolvePiModel(settings: AgentSettings): Model<Api> {
  const catalogModel = getProviderModels(settings.provider).find((candidate) => candidate.id === settings.modelId);
  const model: Model<Api> | undefined = settings.provider !== "custom"
    ? catalogModel ? { ...catalogModel, baseUrl: settings.baseUrl || catalogModel.baseUrl } : undefined
    : {
    id: settings.modelId,
    name: settings.modelId,
    api: settings.apiProtocol,
    provider: "custom",
    baseUrl: settings.baseUrl,
    reasoning: settings.customModelReasoning,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 32768,
    ...(settings.apiProtocol === "openai-completions" ? {
      compat: {
        supportsDeveloperRole: false,
        supportsReasoningEffort: settings.customModelReasoning,
      },
    } : {}),
  };
  if (!model) throw new Error(`Pi 找不到模型 ${settings.provider}/${settings.modelId}`);
  return model;
}

function createRuntimeModels(settings: AgentSettings, model: Model<Api>) {
  const models = createModels();
  models.setProvider(createProvider({
    id: model.provider,
    name: model.provider,
    baseUrl: model.baseUrl,
    models: [model],
    auth: {
      apiKey: {
        name: `${model.provider} API Key`,
        resolve: async () => ({
          auth: { apiKey: settings.apiKey || (settings.provider === "custom" ? "not-required" : undefined) },
          source: "浏览器设置",
        }),
      },
    },
    api: {
      stream: (targetModel, context, options) => stream(
        targetModel,
        context,
        options ? { ...options } as ProviderStreamOptions : undefined,
      ),
      streamSimple: (targetModel, context, options) => streamSimple(targetModel, context, options),
    },
  }));
  return models;
}

interface CreateRuntimeOptions {
  conversationId: string;
  settings: AgentSettings;
  model: Model<Api>;
  workspaceHandle?: FileSystemDirectoryHandle;
  repository: SkillRepository;
  previousActivations: SkillActivation[];
  modelInvocableNames: ReadonlySet<string>;
  systemPrompt: string;
  configKey: string;
}

async function getOrCreateRuntime(options: CreateRuntimeOptions): Promise<PiRuntime> {
  const existing = runtimes.get(options.conversationId);
  if (
    existing
    && existing.configKey === options.configKey
    && existing.workspaceHandle === options.workspaceHandle
  ) {
    existing.newActivations.clear();
    return existing;
  }

  if (existing) await existing.harness.abort();
  const newActivations = new Map<string, SkillActivation>();
  const skillTools = createSkillTools({
    repository: options.repository,
    existingActivations: options.previousActivations,
    modelInvocableNames: options.modelInvocableNames,
    onActivate: (activation) => newActivations.set(activation.name, activation),
  });
  const tools = [
    readCurrentPageTool,
    browserSnapshotTool,
    browserActionTool,
    ...(options.workspaceHandle ? createLocalFileTools(options.workspaceHandle) : []),
    ...(options.modelInvocableNames.size || options.previousActivations.length ? skillTools : []),
  ];
  const runtime: PiRuntime = {
    configKey: options.configKey,
    workspaceHandle: options.workspaceHandle,
    newActivations,
    harness: new AgentHarness({
      env: opfsExecutionEnv,
      session: await getOrCreatePiSession(options.conversationId),
      models: createRuntimeModels(options.settings, options.model),
      model: options.model,
      thinkingLevel: options.settings.thinkingLevel,
      systemPrompt: options.systemPrompt,
      tools,
    }),
  };
  runtimes.set(options.conversationId, runtime);
  return runtime;
}

export async function releasePiAgentSession(conversationId: string): Promise<void> {
  const runtime = runtimes.get(conversationId);
  if (!runtime) return;
  await runtime.harness.abort();
  runtimes.delete(conversationId);
}

export async function runPiAgent(options: RunPiAgentOptions): Promise<RunPiAgentResult> {
  const {
    conversationId,
    settings,
    history,
    prompt,
    workspaceHandle,
    signal,
    onDelta,
    onThinkingDelta,
    onToolCall,
  } = options;
  const repository = options.skillRepository ?? browserSkillRepository;
  // 正常浏览器运行时先把随扩展发布的 Skill 幂等写入 IndexedDB；测试注入的仓库不受影响。
  if (!options.skillRepository) await ensureBuiltinSkills();
  const model = resolvePiModel(settings);

  const previousActivations = uniqueActivations(history);
  const previousByName = new Map(previousActivations.map((activation) => [activation.name, activation]));
  const availableSkills = await repository.listActiveSkills();
  const visibleSkills = availableSkills.filter(
    (skill) => !skill.disableModelInvocation && !previousByName.has(skill.name),
  );
  const explicitCommand = parseSkillCommand(prompt);
  let effectivePrompt = prompt;
  let explicitSkill: StoredSkill | undefined;

  if (explicitCommand) {
    const previous = previousByName.get(explicitCommand.name);
    // 已开始的会话固定 Skill 版本，防止同一对话中途切换到新指令。
    explicitSkill = previous
      ? await repository.getSkillVersion(previous.name, previous.version)
      : await repository.getActiveSkill(explicitCommand.name);
    if (!explicitSkill) throw new Error(`Skill ${explicitCommand.name} 不存在、已撤销或版本不可用`);
    const userArguments = explicitCommand.arguments || `Invoke the ${explicitSkill.name} skill.`;
    effectivePrompt = `${formatActivatedSkill(explicitSkill)}\n\nUser: ${userArguments}`;
  }

  const modelInvocableNames = new Set(visibleSkills.map((skill) => skill.name));
  const skillPrompt = formatSkillsForPrompt(visibleSkills);
  const systemPrompt = [
    BASE_SYSTEM_PROMPT,
    workspaceHandle ? LOCAL_FILES_PROMPT : "",
    skillPrompt,
  ].filter(Boolean).join("\n\n");
  const configKey = JSON.stringify({
    settings,
    systemPrompt,
    activations: previousActivations.map(({ name, version }) => [name, version]),
    skills: availableSkills.map(({ name, version, contentHash }) => [name, version, contentHash]),
  });
  const runtime = await getOrCreateRuntime({
    conversationId,
    settings,
    model,
    workspaceHandle,
    repository,
    previousActivations,
    modelInvocableNames,
    systemPrompt,
    configKey,
  });
  if (explicitSkill && !previousByName.has(explicitSkill.name)) {
    runtime.newActivations.set(explicitSkill.name, {
      name: explicitSkill.name,
      version: explicitSkill.version,
      contentHash: explicitSkill.contentHash,
      activatedAt: Date.now(),
    });
  }

  let response = "";
  const unsubscribe = runtime.harness.subscribe((event) => {
    if (event.type === "message_update") {
      if (event.assistantMessageEvent.type === "text_delta") {
        response += event.assistantMessageEvent.delta;
        onDelta(event.assistantMessageEvent.delta);
        return;
      }
      if (event.assistantMessageEvent.type === "thinking_delta") {
        onThinkingDelta?.(event.assistantMessageEvent.delta);
        return;
      }
    }
    if (event.type === "tool_execution_start") {
      onToolCall?.({
        type: "start",
        id: event.toolCallId,
        toolName: event.toolName,
        arguments: toRecord(event.args),
        timestamp: Date.now(),
      });
      return;
    }
    if (event.type === "tool_execution_end") {
      onToolCall?.({
        type: "end",
        id: event.toolCallId,
        toolName: event.toolName,
        isError: event.isError,
        errorMessage: event.isError ? toolErrorMessage(event.result) : undefined,
        details: toRecord(toRecord(event.result).details),
        timestamp: Date.now(),
      });
    }
  });

  const abort = (): void => {
    void runtime.harness.abort();
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await appendPiDisplayPrompt(conversationId, prompt);
    const assistantMessage = await runtime.harness.prompt(effectivePrompt);
    const session = await getOrCreatePiSession(conversationId);
    for (const activation of runtime.newActivations.values()) {
      // 显式 Skill 不产生 activate_skill 工具结果，因此用 Pi 原生 custom entry 固化版本锁定信息。
      await session.appendCustomEntry("skill_activation", activation);
    }
    if (assistantMessage.stopReason === "error") {
      throw new Error(assistantMessage.errorMessage || "模型请求失败");
    }
    if (assistantMessage.stopReason === "aborted") throw new Error("请求已取消");
    return { response, skillActivations: Array.from(runtime.newActivations.values()) };
  } finally {
    unsubscribe();
    signal?.removeEventListener("abort", abort);
  }
}
