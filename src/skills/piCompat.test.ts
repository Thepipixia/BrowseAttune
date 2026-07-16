import { describe, expect, it } from "vitest";
import {
  createSkillLocation,
  formatSkillsForPrompt,
  parseSkillCommand,
  parseSkillDocument,
  SkillValidationError,
} from "./piCompat";

const validSkill = `---
name: page-summary
description: Summarize the current page when the user asks for a concise overview.
compatibility: pi-browser
---

# Page Summary

Read the current page before summarizing it.`;

describe("Pi Skill compatibility", () => {
  it("解析 Pi 兼容的 SKILL.md", () => {
    const parsed = parseSkillDocument(validSkill);
    expect(parsed.name).toBe("page-summary");
    expect(parsed.description).toContain("current page");
    expect(parsed.compatibility).toBe("pi-browser");
    expect(parsed.body).toContain("# Page Summary");
    expect(parsed.diagnostics).toEqual([]);
  });

  it("缺少 description 时拒绝加载", () => {
    expect(() => parseSkillDocument("---\nname: invalid\n---\nBody")).toThrow(SkillValidationError);
  });

  it("生成渐进加载目录并隐藏禁止自动调用的 Skill", () => {
    const prompt = formatSkillsForPrompt([
      {
        name: "page-summary",
        description: "Summarize pages",
        version: "1.0.0",
        contentHash: "sha256:abc",
        location: createSkillLocation("page-summary", "1.0.0"),
        disableModelInvocation: false,
      },
      {
        name: "manual-only",
        description: "Manual only",
        version: "1.0.0",
        contentHash: "sha256:def",
        location: createSkillLocation("manual-only", "1.0.0"),
        disableModelInvocation: true,
      },
    ]);
    expect(prompt).toContain("<name>page-summary</name>");
    expect(prompt).not.toContain("manual-only");
    expect(prompt).toContain("activate_skill");
  });

  it("解析显式 Skill 命令及参数", () => {
    expect(parseSkillCommand("/skill:page-summary 重点看风险")).toEqual({
      name: "page-summary",
      arguments: "重点看风险",
    });
    expect(parseSkillCommand("普通问题")).toBeUndefined();
  });
});
