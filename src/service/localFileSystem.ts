const DATABASE_NAME = "piBrowserAgentFiles";
const DATABASE_VERSION = 1;
const HANDLE_STORE = "handles";
const WORKSPACE_HANDLE_KEY = "workspace";
const MAX_FILE_BYTES = 1024 * 1024;
const DEFAULT_READ_CHARACTERS = 30_000;
const MAX_READ_CHARACTERS = 100_000;
const MAX_DIRECTORY_ENTRIES = 200;

export interface LocalDirectoryEntry {
  name: string;
  kind: "directory" | "file";
}

export interface LocalFileReadResult {
  path: string;
  content: string;
  size: number;
  offset: number;
  returnedCharacters: number;
  truncated: boolean;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(HANDLE_STORE)) {
        database.createObjectStore(HANDLE_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("无法打开本地文件授权存储"));
  });
}

async function runHandleRequest<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(HANDLE_STORE, mode);
      const request = operation(transaction.objectStore(HANDLE_STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("本地文件授权存储操作失败"));
    });
  } finally {
    database.close();
  }
}

function splitRelativePath(path: string): string[] {
  const normalizedPath = path.trim().replaceAll("\\", "/");
  const parts = normalizedPath.split("/").filter((part) => part && part !== ".");
  if (parts.some((part) => part === "..")) {
    throw new Error("路径不能超出已授权的工作目录");
  }
  return parts;
}

async function resolveDirectory(
  root: FileSystemDirectoryHandle,
  path: string,
): Promise<FileSystemDirectoryHandle> {
  let current = root;
  for (const part of splitRelativePath(path)) {
    current = await current.getDirectoryHandle(part);
  }
  return current;
}

async function assertReadPermission(handle: FileSystemDirectoryHandle): Promise<void> {
  const permission = await handle.queryPermission({ mode: "read" });
  if (permission !== "granted") {
    throw new Error("本地目录授权已失效，请点击目录按钮重新授权");
  }
}

export function supportsLocalDirectoryAccess(): boolean {
  return typeof window.showDirectoryPicker === "function" && typeof indexedDB !== "undefined";
}

export async function chooseLocalWorkspace(): Promise<FileSystemDirectoryHandle> {
  if (!supportsLocalDirectoryAccess()) {
    throw new Error("当前浏览器不支持本地目录访问，请使用新版 Chrome 或 Edge");
  }

  // 选择器必须在用户点击事件的调用链中立即触发，否则浏览器会拒绝弹窗。
  const handle = await window.showDirectoryPicker({ id: "pi-agent-workspace", mode: "read" });
  await runHandleRequest("readwrite", (store) => store.put(handle, WORKSPACE_HANDLE_KEY));
  return handle;
}

export async function loadLocalWorkspace(): Promise<FileSystemDirectoryHandle | undefined> {
  if (!supportsLocalDirectoryAccess()) return undefined;
  return runHandleRequest<FileSystemDirectoryHandle | undefined>(
    "readonly",
    (store) => store.get(WORKSPACE_HANDLE_KEY),
  );
}

export async function getLocalWorkspacePermission(
  handle: FileSystemDirectoryHandle,
): Promise<PermissionState> {
  return handle.queryPermission({ mode: "read" });
}

export async function listLocalDirectory(
  root: FileSystemDirectoryHandle,
  path = "",
): Promise<LocalDirectoryEntry[]> {
  await assertReadPermission(root);
  const directory = await resolveDirectory(root, path);
  const entries: LocalDirectoryEntry[] = [];

  for await (const [name, handle] of directory.entries()) {
    entries.push({ name, kind: handle.kind });
    if (entries.length >= MAX_DIRECTORY_ENTRIES) break;
  }

  return entries.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
}

export async function readLocalTextFile(
  root: FileSystemDirectoryHandle,
  path: string,
  offset = 0,
  limit = DEFAULT_READ_CHARACTERS,
): Promise<LocalFileReadResult> {
  await assertReadPermission(root);
  const parts = splitRelativePath(path);
  const fileName = parts.pop();
  if (!fileName) throw new Error("必须提供工作目录内的文件路径");

  const directory = await resolveDirectory(root, parts.join("/"));
  const fileHandle = await directory.getFileHandle(fileName);
  const file = await fileHandle.getFile();
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`文件过大（${file.size} 字节），当前只允许读取 1 MB 以内的文件`);
  }

  const content = await file.text();
  if (content.includes("\0")) throw new Error("检测到二进制文件，当前只支持读取文本文件");

  const safeOffset = Math.max(0, Math.trunc(offset));
  const safeLimit = Math.min(MAX_READ_CHARACTERS, Math.max(1, Math.trunc(limit)));
  const selectedContent = content.slice(safeOffset, safeOffset + safeLimit);
  return {
    path: parts.length ? `${parts.join("/")}/${fileName}` : fileName,
    content: selectedContent,
    size: file.size,
    offset: safeOffset,
    returnedCharacters: selectedContent.length,
    truncated: safeOffset + selectedContent.length < content.length,
  };
}
