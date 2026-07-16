import fillOpportunitySkillMd from "./fill-opportunity/SKILL.md?raw";
import { browserSkillRepository, type BrowserSkillRepository } from "../browserSkillRepository";

const FILL_OPPORTUNITY_VERSION = "1.0.0";

type BuiltinSkillInstaller = Pick<BrowserSkillRepository, "putSkillPackage">;

export async function installBuiltinSkills(repository: BuiltinSkillInstaller): Promise<void> {
  // 内置版本内容必须保持不可变；修改 SKILL.md 时需同步提升版本号。
  await repository.putSkillPackage({
    version: FILL_OPPORTUNITY_VERSION,
    rawSkillMd: fillOpportunitySkillMd,
  });
}

let installPromise: Promise<void> | undefined;

export function ensureBuiltinSkills(): Promise<void> {
  if (!installPromise) {
    installPromise = installBuiltinSkills(browserSkillRepository).catch((error: unknown) => {
      // 初始化失败后允许下一轮重试，避免一次 IndexedDB 瞬时故障永久禁用内置 Skill。
      installPromise = undefined;
      throw error;
    });
  }
  return installPromise;
}
