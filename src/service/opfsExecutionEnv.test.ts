import { beforeEach, describe, expect, it } from "vitest";
import { JsonlSessionRepo } from "@earendil-works/pi-agent-core";
import { OpfsExecutionEnv } from "./opfsExecutionEnv";

function namedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

function chunkText(chunk: FileSystemWriteChunkType): string {
  if (typeof chunk === "string") return chunk;
  if (chunk instanceof ArrayBuffer) return new TextDecoder().decode(chunk);
  if (ArrayBuffer.isView(chunk)) return new TextDecoder().decode(chunk);
  throw new Error("测试 OPFS 只支持字符串和二进制写入");
}

class MemoryFileHandle {
  readonly kind = "file" as const;
  private content = "";

  constructor(readonly name: string) {}

  async getFile(): Promise<File> {
    const content = this.content;
    return {
      size: new TextEncoder().encode(content).byteLength,
      lastModified: 1,
      text: async () => content,
      arrayBuffer: async () => new TextEncoder().encode(content).buffer,
    } as File;
  }

  async createWritable(options?: FileSystemCreateWritableOptions): Promise<FileSystemWritableFileStream> {
    let position = 0;
    if (!options?.keepExistingData) this.content = "";
    const handle = this;
    return {
      async seek(nextPosition: number): Promise<void> {
        position = nextPosition;
      },
      async write(chunk: FileSystemWriteChunkType): Promise<void> {
        const next = chunkText(chunk);
        handle.content = `${handle.content.slice(0, position)}${next}${handle.content.slice(position + next.length)}`;
        position += next.length;
      },
      async close(): Promise<void> {},
    } as FileSystemWritableFileStream;
  }
}

class MemoryDirectoryHandle {
  readonly kind = "directory" as const;
  private readonly children = new Map<string, MemoryDirectoryHandle | MemoryFileHandle>();

  constructor(readonly name: string) {}

  async getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions): Promise<FileSystemDirectoryHandle> {
    const existing = this.children.get(name);
    if (existing instanceof MemoryDirectoryHandle) return existing as unknown as FileSystemDirectoryHandle;
    if (existing) throw namedError("TypeMismatchError", "类型不匹配");
    if (!options?.create) throw namedError("NotFoundError", "目录不存在");
    const directory = new MemoryDirectoryHandle(name);
    this.children.set(name, directory);
    return directory as unknown as FileSystemDirectoryHandle;
  }

  async getFileHandle(name: string, options?: FileSystemGetFileOptions): Promise<FileSystemFileHandle> {
    const existing = this.children.get(name);
    if (existing instanceof MemoryFileHandle) return existing as unknown as FileSystemFileHandle;
    if (existing) throw namedError("TypeMismatchError", "类型不匹配");
    if (!options?.create) throw namedError("NotFoundError", "文件不存在");
    const file = new MemoryFileHandle(name);
    this.children.set(name, file);
    return file as unknown as FileSystemFileHandle;
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.children.delete(name)) throw namedError("NotFoundError", "路径不存在");
  }

  async *entries(): AsyncIterableIterator<[string, FileSystemDirectoryHandle | FileSystemFileHandle]> {
    for (const [name, handle] of this.children) {
      yield [name, handle as unknown as FileSystemDirectoryHandle | FileSystemFileHandle];
    }
  }
}

describe("OpfsExecutionEnv", () => {
  let env: OpfsExecutionEnv;

  beforeEach(() => {
    const root = new MemoryDirectoryHandle("");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { storage: { getDirectory: async () => root as unknown as FileSystemDirectoryHandle } },
    });
    env = new OpfsExecutionEnv();
  });

  it("支持 Pi JSONL 所需的创建、追加、读取和目录枚举", async () => {
    expect(await env.exists("/sessions/missing/nested")).toEqual({ ok: true, value: false });
    expect((await env.createDir("/sessions", { recursive: true })).ok).toBe(true);
    expect(await env.exists("/sessions/--browser--")).toEqual({ ok: true, value: false });
    expect((await env.writeFile("/sessions/a.jsonl", "first\n")).ok).toBe(true);
    expect((await env.appendFile("/sessions/a.jsonl", "second\n")).ok).toBe(true);

    const content = await env.readTextFile("/sessions/a.jsonl");
    expect(content).toEqual({ ok: true, value: "first\nsecond\n" });
    const entries = await env.listDir("/sessions");
    expect(entries.ok && entries.value.map((entry) => entry.name)).toEqual(["a.jsonl"]);
  });

  it("可直接驱动 Pi 原生 JsonlSessionRepo", async () => {
    const repo = new JsonlSessionRepo({ fs: env, sessionsRoot: "/sessions" });
    const session = await repo.create({ id: crypto.randomUUID(), cwd: "/browser" });
    await session.appendMessage({ role: "user", content: "你好", timestamp: 1 });

    const listed = await repo.list({ cwd: "/browser" });
    expect(listed).toHaveLength(1);
    const restored = await repo.open(listed[0]!);
    expect((await restored.buildContext()).messages).toMatchObject([{ role: "user", content: "你好" }]);
  });
});
