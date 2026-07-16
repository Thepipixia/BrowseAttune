import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import { formatActivatedSkill } from "../skills/piCompat";
import type { SkillActivation, SkillRepository } from "../skills/types";

const activateSkillParameters = Type.Object({
  name: Type.String({ description: "要激活的 Skill 名称" }),
});

const readSkillResourceParameters = Type.Object({
  name: Type.String({ description: "已激活的 Skill 名称" }),
  path: Type.String({ description: "Skill 内的相对资源路径" }),
});

interface ActivateSkillDetails {
  name: string;
  version: string;
  contentHash: string;
  alreadyActive: boolean;
}

interface ReadSkillResourceDetails {
  name: string;
  version: string;
  path: string;
  contentHash: string;
}

export interface CreateSkillToolsOptions {
  repository: SkillRepository;
  existingActivations: SkillActivation[];
  modelInvocableNames: ReadonlySet<string>;
  onActivate: (activation: SkillActivation) => void;
}

export function createSkillTools(options: CreateSkillToolsOptions): AgentTool[] {
  const { repository, modelInvocableNames, onActivate } = options;
  const activeVersions = new Map(options.existingActivations.map((activation) => [activation.name, activation.version]));

  const activateSkillTool: AgentTool<typeof activateSkillParameters, ActivateSkillDetails> = {
    name: "activate_skill",
    label: "加载 Skill",
    description: "按名称加载一个可用 Skill 的完整指令。仅在任务与 Skill 描述匹配时调用。",
    parameters: activateSkillParameters,
    execute: async (_toolCallId, parameters) => {
      const existingVersion = activeVersions.get(parameters.name);
      if (existingVersion) {
        const existingSkill = await repository.getSkillVersion(parameters.name, existingVersion);
        if (!existingSkill) throw new Error(`Skill ${parameters.name}@${existingVersion} 已不可用`);
        return {
          content: [{ type: "text", text: `Skill ${parameters.name}@${existingVersion} 已在当前会话中激活，无需重复加载。` }],
          details: {
            name: existingSkill.name,
            version: existingSkill.version,
            contentHash: existingSkill.contentHash,
            alreadyActive: true,
          },
        };
      }

      if (!modelInvocableNames.has(parameters.name)) {
        throw new Error(`Skill ${parameters.name} 不存在或不允许由模型自动激活`);
      }
      const skill = await repository.getActiveSkill(parameters.name);
      if (!skill) throw new Error(`Skill ${parameters.name} 不存在或已撤销`);

      const activation: SkillActivation = {
        name: skill.name,
        version: skill.version,
        contentHash: skill.contentHash,
        activatedAt: Date.now(),
      };
      activeVersions.set(skill.name, skill.version);
      onActivate(activation);
      return {
        content: [{ type: "text", text: formatActivatedSkill(skill) }],
        details: {
          name: skill.name,
          version: skill.version,
          contentHash: skill.contentHash,
          alreadyActive: false,
        },
      };
    },
  };

  const readSkillResourceTool: AgentTool<typeof readSkillResourceParameters, ReadSkillResourceDetails> = {
    name: "read_skill_resource",
    label: "读取 Skill 资源",
    description: "读取已激活 Skill 中被 SKILL.md 引用的文本资源。",
    parameters: readSkillResourceParameters,
    execute: async (_toolCallId, parameters) => {
      const version = activeVersions.get(parameters.name);
      if (!version) throw new Error(`必须先激活 Skill ${parameters.name}`);
      const resource = await repository.getResource(parameters.name, version, parameters.path);
      if (!resource) throw new Error(`Skill 资源不存在：${parameters.name}/${parameters.path}`);
      return {
        content: [{ type: "text", text: resource.content }],
        details: {
          name: resource.name,
          version: resource.version,
          path: resource.path,
          contentHash: resource.contentHash,
        },
      };
    },
  };

  return [activateSkillTool, readSkillResourceTool];
}
