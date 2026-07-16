import {
  ExecutionError,
  FileError,
  err,
  ok,
  type ExecutionEnv,
  type FileInfo,
  type Result,
} from "@earendil-works/pi-agent-core";

const ROOT_PATH = "/";

function normalizePath(path: string, cwd = ROOT_PATH): string {
  const source = path.startsWith("/") ? path : `${cwd}/${path}`;
  const parts: string[] = [];
  for (const part of source.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return `/${parts.join("/")}`;
}

function pathParts(path: string): string[] {
  return normalizePath(path).slice(1).split("/").filter(Boolean);
}

function abortError(path?: string): FileError {
  return new FileError("aborted", "OPFS 操作已取消", path);
}

function errorName(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const name = (error as { name?: unknown }).name;
  return typeof name === "string" ? name : undefined;
}

function mapFileError(error: unknown, path: string): FileError {
  if (error instanceof FileError) return error;
  const cause = error instanceof Error ? error : new Error(String(error));
  if (cause.name === "NotFoundError") return new FileError("not_found", `路径不存在：${path}`, path, cause);
  if (cause.name === "NotAllowedError" || cause.name === "SecurityError") {
    return new FileError("permission_denied", `没有权限访问：${path}`, path, cause);
  }
  if (cause.name === "TypeMismatchError") return new FileError("invalid", `路径类型不匹配：${path}`, path, cause);
  return new FileError("unknown", `OPFS 操作失败：${cause.message}`, path, cause);
}

function checkAbort(signal: AbortSignal | undefined, path?: string): void {
  if (signal?.aborted) throw abortError(path);
}

function toWritableContent(content: string | Uint8Array): string | ArrayBuffer {
  if (typeof content === "string") return content;
  // 复制到普通 ArrayBuffer，避免 SharedArrayBuffer 类型进入 File System API。
  const copy = new Uint8Array(content.byteLength);
  copy.set(content);
  return copy.buffer;
}

export class OpfsExecutionEnv implements ExecutionEnv {
  readonly cwd = ROOT_PATH;
  private rootPromise?: Promise<FileSystemDirectoryHandle>;

  private getRoot(): Promise<FileSystemDirectoryHandle> {
    this.rootPromise ??= navigator.storage.getDirectory();
    return this.rootPromise;
  }

  private async getDirectory(path: string, create = false): Promise<FileSystemDirectoryHandle> {
    let directory = await this.getRoot();
    for (const part of pathParts(path)) {
      directory = await directory.getDirectoryHandle(part, { create });
    }
    return directory;
  }

  private async getParent(path: string, create = false): Promise<{ directory: FileSystemDirectoryHandle; name: string }> {
    const parts = pathParts(path);
    const name = parts.pop();
    if (!name) throw new FileError("invalid", "根目录不能作为文件操作目标", ROOT_PATH);
    const directory = await this.getDirectory(`/${parts.join("/")}`, create);
    return { directory, name };
  }

  private async result<T>(path: string, signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<Result<T, FileError>> {
    try {
      checkAbort(signal, path);
      const value = await operation();
      checkAbort(signal, path);
      return ok(value);
    } catch (error: unknown) {
      return err(mapFileError(error, path));
    }
  }

  absolutePath(path: string, abortSignal?: AbortSignal): Promise<Result<string, FileError>> {
    return this.result(path, abortSignal, async () => normalizePath(path, this.cwd));
  }

  joinPath(parts: string[], abortSignal?: AbortSignal): Promise<Result<string, FileError>> {
    return this.result(parts.join("/"), abortSignal, async () => normalizePath(parts.join("/"), this.cwd));
  }

  readTextFile(path: string, abortSignal?: AbortSignal): Promise<Result<string, FileError>> {
    return this.result(path, abortSignal, async () => {
      const { directory, name } = await this.getParent(path);
      return (await (await directory.getFileHandle(name)).getFile()).text();
    });
  }

  readTextLines(path: string, options?: { maxLines?: number; abortSignal?: AbortSignal }): Promise<Result<string[], FileError>> {
    return this.result(path, options?.abortSignal, async () => {
      const { directory, name } = await this.getParent(path);
      const text = await (await (await directory.getFileHandle(name)).getFile()).text();
      const lines = text.split("\n");
      return options?.maxLines === undefined ? lines : lines.slice(0, options.maxLines);
    });
  }

  readBinaryFile(path: string, abortSignal?: AbortSignal): Promise<Result<Uint8Array, FileError>> {
    return this.result(path, abortSignal, async () => {
      const { directory, name } = await this.getParent(path);
      const buffer = await (await (await directory.getFileHandle(name)).getFile()).arrayBuffer();
      return new Uint8Array(buffer);
    });
  }

  writeFile(path: string, content: string | Uint8Array, abortSignal?: AbortSignal): Promise<Result<void, FileError>> {
    return this.result(path, abortSignal, async () => {
      const { directory, name } = await this.getParent(path, true);
      const writable = await (await directory.getFileHandle(name, { create: true })).createWritable();
      try {
        await writable.write(toWritableContent(content));
      } finally {
        await writable.close();
      }
    });
  }

  appendFile(path: string, content: string | Uint8Array, abortSignal?: AbortSignal): Promise<Result<void, FileError>> {
    return this.result(path, abortSignal, async () => {
      const { directory, name } = await this.getParent(path, true);
      const handle = await directory.getFileHandle(name, { create: true });
      const size = (await handle.getFile()).size;
      const writable = await handle.createWritable({ keepExistingData: true });
      try {
        await writable.seek(size);
        await writable.write(toWritableContent(content));
      } finally {
        await writable.close();
      }
    });
  }

  fileInfo(path: string, abortSignal?: AbortSignal): Promise<Result<FileInfo, FileError>> {
    return this.result(path, abortSignal, async () => {
      const normalized = normalizePath(path, this.cwd);
      if (normalized === ROOT_PATH) {
        return { name: "/", path: ROOT_PATH, kind: "directory", size: 0, mtimeMs: 0 };
      }
      const { directory, name } = await this.getParent(normalized);
      try {
        const file = await (await directory.getFileHandle(name)).getFile();
        return { name, path: normalized, kind: "file", size: file.size, mtimeMs: file.lastModified };
      } catch (error: unknown) {
        if (errorName(error) !== "TypeMismatchError") throw error;
        await directory.getDirectoryHandle(name);
        return { name, path: normalized, kind: "directory", size: 0, mtimeMs: 0 };
      }
    });
  }

  listDir(path: string, abortSignal?: AbortSignal): Promise<Result<FileInfo[], FileError>> {
    return this.result(path, abortSignal, async () => {
      const normalized = normalizePath(path, this.cwd);
      const directory = await this.getDirectory(normalized);
      const entries: FileInfo[] = [];
      for await (const [name, handle] of directory.entries()) {
        checkAbort(abortSignal, normalized);
        const childPath = normalizePath(`${normalized}/${name}`);
        if (handle.kind === "file") {
          const file = await handle.getFile();
          entries.push({ name, path: childPath, kind: "file", size: file.size, mtimeMs: file.lastModified });
        } else {
          entries.push({ name, path: childPath, kind: "directory", size: 0, mtimeMs: 0 });
        }
      }
      return entries;
    });
  }

  async canonicalPath(path: string, abortSignal?: AbortSignal): Promise<Result<string, FileError>> {
    const normalized = normalizePath(path, this.cwd);
    const existence = await this.exists(normalized, abortSignal);
    if (!existence.ok) return existence;
    return existence.value
      ? ok(normalized)
      : err(new FileError("not_found", `路径不存在：${normalized}`, normalized));
  }

  exists(path: string, abortSignal?: AbortSignal): Promise<Result<boolean, FileError>> {
    return this.result(path, abortSignal, async () => {
      const normalized = normalizePath(path, this.cwd);
      if (normalized === ROOT_PATH) return true;
      try {
        const { directory, name } = await this.getParent(normalized);
        await directory.getFileHandle(name);
        return true;
      } catch (fileError: unknown) {
        if (errorName(fileError) === "TypeMismatchError") {
          const { directory, name } = await this.getParent(normalized);
          await directory.getDirectoryHandle(name);
          return true;
        }
        // 不存在是 exists() 的正常结果；父目录不存在也必须返回 false，而不是上抛。
        if (errorName(fileError) === "NotFoundError") return false;
        throw fileError;
      }
    });
  }

  createDir(path: string, options?: { recursive?: boolean; abortSignal?: AbortSignal }): Promise<Result<void, FileError>> {
    return this.result(path, options?.abortSignal, async () => {
      const normalized = normalizePath(path, this.cwd);
      if (options?.recursive === false) {
        const { directory, name } = await this.getParent(normalized);
        await directory.getDirectoryHandle(name, { create: true });
        return;
      }
      await this.getDirectory(normalized, true);
    });
  }

  remove(path: string, options?: { recursive?: boolean; force?: boolean; abortSignal?: AbortSignal }): Promise<Result<void, FileError>> {
    return this.result(path, options?.abortSignal, async () => {
      const normalized = normalizePath(path, this.cwd);
      if (normalized === ROOT_PATH) throw new FileError("invalid", "不能删除 OPFS 根目录", normalized);
      const { directory, name } = await this.getParent(normalized);
      try {
        await directory.removeEntry(name, { recursive: options?.recursive ?? false });
      } catch (error: unknown) {
        if (options?.force && errorName(error) === "NotFoundError") return;
        throw error;
      }
    });
  }

  async createTempDir(prefix = "tmp-", abortSignal?: AbortSignal): Promise<Result<string, FileError>> {
    const path = normalizePath(`/tmp/${prefix}${crypto.randomUUID()}`);
    const result = await this.createDir(path, { recursive: true, abortSignal });
    return result.ok ? ok(path) : result;
  }

  async createTempFile(options?: { prefix?: string; suffix?: string; abortSignal?: AbortSignal }): Promise<Result<string, FileError>> {
    const path = normalizePath(`/tmp/${options?.prefix ?? ""}${crypto.randomUUID()}${options?.suffix ?? ""}`);
    const result = await this.writeFile(path, "", options?.abortSignal);
    return result.ok ? ok(path) : result;
  }

  exec(): Promise<Result<{ stdout: string; stderr: string; exitCode: number }, ExecutionError>> {
    return Promise.resolve(err(new ExecutionError("shell_unavailable", "浏览器扩展环境不提供 Shell")));
  }

  cleanup(): Promise<void> {
    return Promise.resolve();
  }
}

export const opfsExecutionEnv = new OpfsExecutionEnv();
