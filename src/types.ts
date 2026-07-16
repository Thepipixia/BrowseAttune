export type ProviderId =
  | "openai"
  | "anthropic"
  | "google"
  | "deepseek"
  | "groq"
  | "xai"
  | "mistral"
  | "openrouter"
  | "custom";

export type ApiProtocol = "openai-completions" | "anthropic-messages";

export interface AgentSettings {
  provider: ProviderId;
  apiKey: string;
  modelId: string;
  baseUrl: string;
  apiProtocol: ApiProtocol;
  /** 自定义网关是否兼容模型推理参数与 thinking 事件。 */
  customModelReasoning: boolean;
  thinkingLevel: "off" | "low" | "medium" | "high";
}

export type ToolCallStatus = "running" | "success" | "error" | "cancelled";

export interface ToolCallActivity {
  id: string;
  toolName: string;
  verb: string;
  target: string;
  status: ToolCallStatus;
  startedAt: number;
  finishedAt?: number;
  errorMessage?: string;
}

export type AgentWorkLogEntry =
  | {
      id: string;
      type: "thinking" | "narrative";
      content: string;
    }
  | {
      id: string;
      type: "tool";
      toolCall: ToolCallActivity;
    };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** 模型在发起工具调用前输出的执行说明，不属于最终正文。 */
  executionContent?: string;
  /** 模型通过 thinking 事件返回的可展示推理内容。 */
  reasoningContent?: string;
  /** 按实际发生顺序记录思考、执行说明和工具调用。 */
  workLogEntries?: AgentWorkLogEntry[];
  createdAt: number;
  finishedAt?: number;
  toolCalls?: ToolCallActivity[];
  /** 当前回复过程中首次激活的 Skill；用于下一轮恢复完整指令上下文。 */
  skillActivations?: SkillActivation[];
  status?: "streaming" | "done" | "error";
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}
import type { SkillActivation } from "./skills/types";
