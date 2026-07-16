import { describe, expect, it } from "vitest";
import type { SkillMetadata } from "../../skills/types";
import { filterSkillCommands, getSkillCommandQuery } from ".";

const skill: SkillMetadata = {
  name: "fill-opportunity",
  description: "在灵境商机检查页面执行一键回填。",
  version: "1.0.0",
  contentHash: "sha256:test",
  location: "skill://fill-opportunity/1.0.0/SKILL.md",
  disableModelInvocation: false,
};

describe("SkillCommandMenu", () => {
  it("识别斜杠与显式 skill 命令查询", () => {
    expect(getSkillCommandQuery("/")).toBe("");
    expect(getSkillCommandQuery("/fill")).toBe("fill");
    expect(getSkillCommandQuery("/skill:fill")).toBe("fill");
    expect(getSkillCommandQuery("/skill:fill ")).toBeUndefined();
    expect(getSkillCommandQuery("普通消息")).toBeUndefined();
  });

  it("支持按名称、展示名称和描述过滤", () => {
    expect(filterSkillCommands([skill], "opportunity")).toEqual([skill]);
    expect(filterSkillCommands([skill], "一键回填商机")).toEqual([skill]);
    expect(filterSkillCommands([skill], "灵境")).toEqual([skill]);
    expect(filterSkillCommands([skill], "不存在")).toEqual([]);
  });
});
