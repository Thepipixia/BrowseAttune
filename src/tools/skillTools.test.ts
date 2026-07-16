import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrowserSkillRepository } from "../skills/browserSkillRepository";
import type { SkillActivation } from "../skills/types";
import { createSkillTools } from "./skillTools";

const rawSkillMd = `---
name: page-summary
description: Summarize the current page when requested.
---

# Page Summary

Read references/output.md before returning the result.`;

let databaseName = "";
let repository: BrowserSkillRepository;

beforeEach(async () => {
  databaseName = `skill-tools-test-${crypto.randomUUID()}`;
  repository = new BrowserSkillRepository(databaseName);
  await repository.putSkillPackage({
    version: "1.0.0",
    rawSkillMd,
    resources: [{ path: "references/output.md", content: "Return three bullets." }],
  });
});

afterEach(async () => {
  repository.close();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(databaseName);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("测试数据库删除失败"));
    request.onblocked = () => reject(new Error("测试数据库仍被占用"));
  });
});

describe("Skill tools", () => {
  it("激活后允许读取资源并记录版本", async () => {
    const activations: SkillActivation[] = [];
    const tools = createSkillTools({
      repository,
      existingActivations: [],
      modelInvocableNames: new Set(["page-summary"]),
      onActivate: (activation) => activations.push(activation),
    });
    const activateTool = tools.find((tool) => tool.name === "activate_skill");
    const resourceTool = tools.find((tool) => tool.name === "read_skill_resource");
    if (!activateTool || !resourceTool) throw new Error("Skill 工具未创建");

    const activationResult = await activateTool.execute("activate-1", { name: "page-summary" });
    expect(activationResult.content[0]).toMatchObject({ type: "text" });
    expect(activations).toHaveLength(1);
    expect(activations[0]?.version).toBe("1.0.0");

    const resourceResult = await resourceTool.execute("read-1", {
      name: "page-summary",
      path: "references/output.md",
    });
    expect(resourceResult.content[0]).toMatchObject({ type: "text", text: "Return three bullets." });
  });

  it("禁止模型猜测隐藏 Skill 名称", async () => {
    const tools = createSkillTools({
      repository,
      existingActivations: [],
      modelInvocableNames: new Set(),
      onActivate: () => undefined,
    });
    const activateTool = tools.find((tool) => tool.name === "activate_skill");
    if (!activateTool) throw new Error("activate_skill 未创建");
    await expect(activateTool.execute("activate-2", { name: "page-summary" }))
      .rejects.toThrow("不允许由模型自动激活");
  });
});
