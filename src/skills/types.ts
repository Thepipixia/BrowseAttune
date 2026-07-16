export interface SkillDiagnostic {
  level: "warning" | "error";
  message: string;
}

export interface ParsedSkillDocument {
  name: string;
  description: string;
  body: string;
  rawContent: string;
  compatibility?: string;
  disableModelInvocation: boolean;
  diagnostics: SkillDiagnostic[];
}

export interface SkillMetadata {
  name: string;
  description: string;
  version: string;
  contentHash: string;
  location: string;
  compatibility?: string;
  disableModelInvocation: boolean;
}

export interface SkillResourceInput {
  path: string;
  content: string;
  mediaType?: string;
  contentHash?: string;
}

export interface SkillPackageInput {
  scope?: string;
  version: string;
  rawSkillMd: string;
  contentHash?: string;
  resources?: SkillResourceInput[];
  activate?: boolean;
}

export interface StoredSkill extends SkillMetadata {
  scope: string;
  packageHash: string;
  rawSkillMd: string;
  body: string;
  resourcePaths: string[];
  diagnostics: SkillDiagnostic[];
  installedAt: number;
}

export interface StoredSkillResource {
  scope: string;
  name: string;
  version: string;
  path: string;
  mediaType: string;
  content: string;
  contentHash: string;
}

export interface SkillActivation {
  name: string;
  version: string;
  contentHash: string;
  activatedAt: number;
}

export interface SkillRepository {
  listActiveSkills(scope?: string): Promise<SkillMetadata[]>;
  getActiveSkill(name: string, scope?: string): Promise<StoredSkill | undefined>;
  getSkillVersion(name: string, version: string, scope?: string): Promise<StoredSkill | undefined>;
  getResource(name: string, version: string, path: string, scope?: string): Promise<StoredSkillResource | undefined>;
}
