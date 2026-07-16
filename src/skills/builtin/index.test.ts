import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrowserSkillRepository } from "../browserSkillRepository";
import { installBuiltinSkills } from ".";

let databaseName = "";
let repository: BrowserSkillRepository;

beforeEach(() => {
  databaseName = `builtin-skill-test-${crypto.randomUUID()}`;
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

describe("内置 Skills", () => {
  it("安装一键回填商机 Skill 且重复安装保持幂等", async () => {
    await installBuiltinSkills(repository);
    await installBuiltinSkills(repository);

    const skills = await repository.listActiveSkills();
    const skill = await repository.getActiveSkill("fill-opportunity");

    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({ name: "fill-opportunity", version: "1.0.0" });
    expect(skill?.rawSkillMd).toContain("https://beta-ljai.jd.com/oppoCreate/check");
    expect(skill?.rawSkillMd).toContain("AI一键填");
    expect(skill?.rawSkillMd).toContain("仅单击一次");
  });
});
