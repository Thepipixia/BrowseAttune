import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrowserSkillRepository } from "./browserSkillRepository";
import { SkillValidationError } from "./piCompat";

const rawSkillMd = `---
name: page-summary
description: Summarize the current page when requested.
---

# Page Summary

Read references/output.md when formatting the result.`;

let databaseName = "";
let repository: BrowserSkillRepository;

beforeEach(() => {
  databaseName = `skill-test-${crypto.randomUUID()}`;
  repository = new BrowserSkillRepository(databaseName);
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

describe("BrowserSkillRepository", () => {
  it("安装、列出并读取 Skill 资源", async () => {
    const installed = await repository.putSkillPackage({
      version: "1.0.0",
      rawSkillMd,
      resources: [{ path: "references/output.md", content: "Use a bullet list." }],
    });

    expect(installed.name).toBe("page-summary");
    expect(installed.contentHash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(await repository.listActiveSkills()).toHaveLength(1);
    expect((await repository.getActiveSkill("page-summary"))?.version).toBe("1.0.0");
    expect((await repository.getResource("page-summary", "1.0.0", "references/output.md"))?.content)
      .toBe("Use a bullet list.");
  });

  it("撤销后目录、版本和资源均不可读取", async () => {
    await repository.putSkillPackage({ version: "1.0.0", rawSkillMd });
    await repository.setRevoked("page-summary", true);

    expect(await repository.listActiveSkills()).toEqual([]);
    expect(await repository.getSkillVersion("page-summary", "1.0.0")).toBeUndefined();
  });

  it("拒绝越界资源路径和错误哈希", async () => {
    await expect(repository.putSkillPackage({
      version: "1.0.0",
      rawSkillMd,
      resources: [{ path: "../secret.txt", content: "secret" }],
    })).rejects.toBeInstanceOf(SkillValidationError);

    await expect(repository.putSkillPackage({
      version: "1.0.0",
      rawSkillMd,
      contentHash: "sha256:deadbeef",
    })).rejects.toThrow("内容哈希不匹配");
  });

  it("拒绝用相同版本覆盖不同内容", async () => {
    await repository.putSkillPackage({ version: "1.0.0", rawSkillMd });
    await expect(repository.putSkillPackage({
      version: "1.0.0",
      rawSkillMd: rawSkillMd.replace("# Page Summary", "# Changed Instructions"),
    })).rejects.toThrow("版本内容必须保持不可变");
  });
});
