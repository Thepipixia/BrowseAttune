import { createSkillLocation, parseSkillDocument, SkillValidationError } from "./piCompat";
import type {
  SkillMetadata,
  SkillPackageInput,
  SkillRepository,
  StoredSkill,
  StoredSkillResource,
} from "./types";

const DATABASE_NAME = "piBrowserAgentSkills";
const DATABASE_VERSION = 1;
const DEFAULT_SCOPE = "default";
const CATALOG_STORE = "catalog";
const VERSION_STORE = "versions";
const RESOURCE_STORE = "resources";
const MAX_SKILL_BYTES = 512 * 1024;
const MAX_RESOURCE_BYTES = 1024 * 1024;
const MAX_TOTAL_RESOURCE_BYTES = 5 * 1024 * 1024;

interface CatalogRecord {
  scope: string;
  name: string;
  activeVersion: string;
  revoked: boolean;
  updatedAt: number;
}

interface SkillVersionRecord extends StoredSkill {}

interface SkillResourceRecord extends StoredSkillResource {}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB 请求失败"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB 事务失败"));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB 事务已中止"));
  });
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function normalizeHash(value: string): string {
  return value.startsWith("sha256:") ? value.toLowerCase() : `sha256:${value.toLowerCase()}`;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `sha256:${hex}`;
}

export function normalizeSkillResourcePath(path: string): string {
  const normalized = path.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  const parts = normalized.split("/").filter(Boolean);
  if (!parts.length || normalized.startsWith("/") || parts.some((part) => part === "." || part === "..")) {
    throw new SkillValidationError(`非法 Skill 资源路径：${path}`);
  }
  return parts.join("/");
}

export class BrowserSkillRepository implements SkillRepository {
  private databasePromise?: Promise<IDBDatabase>;

  constructor(private readonly databaseName = DATABASE_NAME) {}

  private openDatabase(): Promise<IDBDatabase> {
    if (this.databasePromise) return this.databasePromise;
    this.databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(this.databaseName, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(CATALOG_STORE)) {
          database.createObjectStore(CATALOG_STORE, { keyPath: ["scope", "name"] });
        }
        if (!database.objectStoreNames.contains(VERSION_STORE)) {
          database.createObjectStore(VERSION_STORE, { keyPath: ["scope", "name", "version"] });
        }
        if (!database.objectStoreNames.contains(RESOURCE_STORE)) {
          const resources = database.createObjectStore(RESOURCE_STORE, { keyPath: ["scope", "name", "version", "path"] });
          resources.createIndex("bySkillVersion", ["scope", "name", "version"], { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("无法打开 Skill 数据库"));
    });
    return this.databasePromise;
  }

  async putSkillPackage(input: SkillPackageInput): Promise<StoredSkill> {
    const scope = input.scope?.trim() || DEFAULT_SCOPE;
    const version = input.version.trim();
    if (!version || version.length > 100) throw new SkillValidationError("Skill version 无效");
    if (byteLength(input.rawSkillMd) > MAX_SKILL_BYTES) throw new SkillValidationError("SKILL.md 超过 512 KB 限制");

    // 所有内容先在事务外完成解析、限额和哈希校验，失败时不会污染当前可用版本。
    const parsed = parseSkillDocument(input.rawSkillMd);
    const contentHash = await sha256(input.rawSkillMd);
    if (input.contentHash && normalizeHash(input.contentHash) !== contentHash) {
      throw new SkillValidationError("SKILL.md 内容哈希不匹配");
    }

    let totalResourceBytes = 0;
    const seenPaths = new Set<string>();
    const resources: SkillResourceRecord[] = [];
    for (const resource of input.resources ?? []) {
      const path = normalizeSkillResourcePath(resource.path);
      if (seenPaths.has(path)) throw new SkillValidationError(`Skill 资源路径重复：${path}`);
      seenPaths.add(path);
      const size = byteLength(resource.content);
      if (size > MAX_RESOURCE_BYTES) throw new SkillValidationError(`Skill 资源超过 1 MB 限制：${path}`);
      totalResourceBytes += size;
      if (totalResourceBytes > MAX_TOTAL_RESOURCE_BYTES) throw new SkillValidationError("Skill 资源总大小超过 5 MB 限制");
      const resourceHash = await sha256(resource.content);
      if (resource.contentHash && normalizeHash(resource.contentHash) !== resourceHash) {
        throw new SkillValidationError(`Skill 资源内容哈希不匹配：${path}`);
      }
      resources.push({
        scope,
        name: parsed.name,
        version,
        path,
        mediaType: resource.mediaType?.trim() || "text/plain",
        content: resource.content,
        contentHash: resourceHash,
      });
    }

    const packageHash = await sha256(JSON.stringify({
      contentHash,
      resources: resources
        .map((resource) => ({ path: resource.path, contentHash: resource.contentHash }))
        .sort((left, right) => left.path.localeCompare(right.path)),
    }));

    const installedAt = Date.now();
    const storedSkill: SkillVersionRecord = {
      scope,
      packageHash,
      name: parsed.name,
      description: parsed.description,
      version,
      contentHash,
      location: createSkillLocation(parsed.name, version),
      compatibility: parsed.compatibility,
      disableModelInvocation: parsed.disableModelInvocation,
      rawSkillMd: input.rawSkillMd,
      body: parsed.body,
      resourcePaths: resources.map((resource) => resource.path),
      diagnostics: parsed.diagnostics,
      installedAt,
    };

    const database = await this.openDatabase();
    const transaction = database.transaction([CATALOG_STORE, VERSION_STORE, RESOURCE_STORE], "readwrite");
    const catalogStore = transaction.objectStore(CATALOG_STORE);
    const versionStore = transaction.objectStore(VERSION_STORE);
    const resourceStore = transaction.objectStore(RESOURCE_STORE);
    const existingVersion = await requestResult<SkillVersionRecord | undefined>(
      versionStore.get([scope, parsed.name, version]),
    );
    if (existingVersion && existingVersion.packageHash !== packageHash) {
      transaction.abort();
      throw new SkillValidationError(`Skill ${parsed.name}@${version} 已存在且内容不同，版本内容必须保持不可变`);
    }
    versionStore.put(storedSkill);

    const oldResourceKeys = await requestResult(
      resourceStore.index("bySkillVersion").getAllKeys(IDBKeyRange.only([scope, parsed.name, version])),
    );
    oldResourceKeys.forEach((key) => resourceStore.delete(key));
    resources.forEach((resource) => resourceStore.put(resource));

    if (input.activate !== false) {
      catalogStore.put({
        scope,
        name: parsed.name,
        activeVersion: version,
        revoked: false,
        updatedAt: installedAt,
      } satisfies CatalogRecord);
    }

    await transactionDone(transaction);
    return storedSkill;
  }

  async listActiveSkills(scope = DEFAULT_SCOPE): Promise<SkillMetadata[]> {
    const database = await this.openDatabase();
    const transaction = database.transaction([CATALOG_STORE, VERSION_STORE], "readonly");
    const catalogs = await requestResult<CatalogRecord[]>(transaction.objectStore(CATALOG_STORE).getAll());
    const versionStore = transaction.objectStore(VERSION_STORE);
    const skills = await Promise.all(
      catalogs
        .filter((catalog) => catalog.scope === scope && !catalog.revoked)
        .map((catalog) => requestResult<SkillVersionRecord | undefined>(versionStore.get([scope, catalog.name, catalog.activeVersion]))),
    );
    await transactionDone(transaction);
    return skills.filter((skill): skill is SkillVersionRecord => Boolean(skill)).map((skill) => ({
      name: skill.name,
      description: skill.description,
      version: skill.version,
      contentHash: skill.contentHash,
      location: skill.location,
      compatibility: skill.compatibility,
      disableModelInvocation: skill.disableModelInvocation,
    }));
  }

  async getActiveSkill(name: string, scope = DEFAULT_SCOPE): Promise<StoredSkill | undefined> {
    const database = await this.openDatabase();
    const transaction = database.transaction(CATALOG_STORE, "readonly");
    const catalog = await requestResult<CatalogRecord | undefined>(transaction.objectStore(CATALOG_STORE).get([scope, name]));
    await transactionDone(transaction);
    if (!catalog || catalog.revoked) return undefined;
    return this.getSkillVersion(name, catalog.activeVersion, scope);
  }

  async getSkillVersion(name: string, version: string, scope = DEFAULT_SCOPE): Promise<StoredSkill | undefined> {
    const database = await this.openDatabase();
    const transaction = database.transaction([CATALOG_STORE, VERSION_STORE], "readonly");
    const catalog = await requestResult<CatalogRecord | undefined>(transaction.objectStore(CATALOG_STORE).get([scope, name]));
    const skill = await requestResult<SkillVersionRecord | undefined>(transaction.objectStore(VERSION_STORE).get([scope, name, version]));
    await transactionDone(transaction);
    // 撤销优先于会话版本固定，确保旧对话不会继续恢复已下线指令。
    return !catalog || catalog.revoked ? undefined : skill;
  }

  async getResource(name: string, version: string, path: string, scope = DEFAULT_SCOPE): Promise<StoredSkillResource | undefined> {
    const skill = await this.getSkillVersion(name, version, scope);
    if (!skill) return undefined;
    const normalizedPath = normalizeSkillResourcePath(path);
    const database = await this.openDatabase();
    const transaction = database.transaction(RESOURCE_STORE, "readonly");
    const resource = await requestResult<SkillResourceRecord | undefined>(
      transaction.objectStore(RESOURCE_STORE).get([scope, name, version, normalizedPath]),
    );
    await transactionDone(transaction);
    return resource;
  }

  async setRevoked(name: string, revoked: boolean, scope = DEFAULT_SCOPE): Promise<void> {
    const database = await this.openDatabase();
    const transaction = database.transaction(CATALOG_STORE, "readwrite");
    const store = transaction.objectStore(CATALOG_STORE);
    const catalog = await requestResult<CatalogRecord | undefined>(store.get([scope, name]));
    if (catalog) store.put({ ...catalog, revoked, updatedAt: Date.now() } satisfies CatalogRecord);
    await transactionDone(transaction);
  }

  close(): void {
    void this.databasePromise?.then((database) => database.close());
    this.databasePromise = undefined;
  }
}

export const browserSkillRepository = new BrowserSkillRepository();
