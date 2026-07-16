import { parse } from "yaml";
import type { ParsedSkillDocument, SkillDiagnostic, SkillMetadata, StoredSkill } from "./types";

// Pi v0.80.7 的 Skills 解析与目录格式经浏览器资源模型适配；来源与许可证见 THIRD_PARTY_NOTICES.md。

const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;

export class SkillValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillValidationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeNewlines(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function extractFrontmatter(content: string): { yamlSource?: string; body: string; normalized: string } {
  const normalized = normalizeNewlines(content);
  if (!normalized.startsWith("---")) return { body: normalized, normalized };

  const endIndex = normalized.indexOf("\n---", 3);
  if (endIndex === -1) return { body: normalized, normalized };

  return {
    yamlSource: normalized.slice(4, endIndex),
    body: normalized.slice(endIndex + 4).trim(),
    normalized,
  };
}

function validateName(name: string): SkillDiagnostic[] {
  const diagnostics: SkillDiagnostic[] = [];
  if (name.length > MAX_NAME_LENGTH) {
    diagnostics.push({ level: "warning", message: `name 超过 ${MAX_NAME_LENGTH} 个字符` });
  }
  if (!/^[a-z0-9-]+$/.test(name)) {
    diagnostics.push({ level: "warning", message: "name 只能包含小写字母、数字和连字符" });
  }
  if (name.startsWith("-") || name.endsWith("-")) {
    diagnostics.push({ level: "warning", message: "name 不能以连字符开头或结尾" });
  }
  if (name.includes("--")) {
    diagnostics.push({ level: "warning", message: "name 不能包含连续连字符" });
  }
  return diagnostics;
}

export function parseSkillDocument(rawContent: string, fallbackName?: string): ParsedSkillDocument {
  const { yamlSource, body, normalized } = extractFrontmatter(rawContent);
  let frontmatter: Record<string, unknown> = {};

  if (yamlSource) {
    let parsed: unknown;
    try {
      parsed = parse(yamlSource);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "未知 YAML 错误";
      throw new SkillValidationError(`SKILL.md frontmatter 无法解析：${detail}`);
    }
    if (parsed !== undefined && parsed !== null && !isRecord(parsed)) {
      throw new SkillValidationError("SKILL.md frontmatter 必须是对象");
    }
    frontmatter = isRecord(parsed) ? parsed : {};
  }

  const name = optionalString(frontmatter.name) ?? optionalString(fallbackName);
  if (!name) throw new SkillValidationError("SKILL.md 缺少 name");

  const description = optionalString(frontmatter.description);
  if (!description) throw new SkillValidationError("SKILL.md 缺少 description");

  const diagnostics = validateName(name);
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    diagnostics.push({ level: "warning", message: `description 超过 ${MAX_DESCRIPTION_LENGTH} 个字符` });
  }

  return {
    name,
    description,
    body,
    rawContent: normalized,
    compatibility: optionalString(frontmatter.compatibility),
    disableModelInvocation: frontmatter["disable-model-invocation"] === true,
    diagnostics,
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function createSkillLocation(name: string, version: string): string {
  return `skill://${encodeURIComponent(name)}/${encodeURIComponent(version)}/SKILL.md`;
}

export function formatSkillsForPrompt(skills: SkillMetadata[]): string {
  const visibleSkills = skills.filter((skill) => !skill.disableModelInvocation);
  if (!visibleSkills.length) return "";

  const lines = [
    "The following skills provide specialized instructions for specific tasks.",
    "When a task matches a skill description, call activate_skill with its name before completing the task.",
    "Use read_skill_resource only after a skill is activated and only for resources referenced by that skill.",
    "",
    "<available_skills>",
  ];

  for (const skill of visibleSkills) {
    lines.push("  <skill>");
    lines.push(`    <name>${escapeXml(skill.name)}</name>`);
    lines.push(`    <description>${escapeXml(skill.description)}</description>`);
    lines.push(`    <location>${escapeXml(skill.location)}</location>`);
    lines.push("  </skill>");
  }
  lines.push("</available_skills>");
  return lines.join("\n");
}

export function formatActivatedSkill(skill: StoredSkill): string {
  const resourceLines = skill.resourcePaths.length
    ? skill.resourcePaths.map((path) => `  <resource>${escapeXml(path)}</resource>`).join("\n")
    : "  <resource>none</resource>";

  return [
    `<skill_content name="${escapeXml(skill.name)}" version="${escapeXml(skill.version)}" location="${escapeXml(skill.location)}">`,
    skill.rawSkillMd,
    "<available_resources>",
    resourceLines,
    "</available_resources>",
    "</skill_content>",
  ].join("\n");
}

export interface SkillCommand {
  name: string;
  arguments: string;
}

export function parseSkillCommand(input: string): SkillCommand | undefined {
  const match = input.trim().match(/^\/skill:([a-z0-9-]+)(?:\s+([\s\S]*))?$/);
  if (!match?.[1]) return undefined;
  return { name: match[1], arguments: match[2]?.trim() ?? "" };
}
