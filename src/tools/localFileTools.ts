import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import { listLocalDirectory, readLocalTextFile } from "../service/localFileSystem";

const listDirectoryParameters = Type.Object({
  path: Type.Optional(Type.String({ description: "工作目录内的相对目录路径；根目录使用空字符串" })),
});

const readFileParameters = Type.Object({
  path: Type.String({ description: "工作目录内的相对文件路径" }),
  offset: Type.Optional(Type.Integer({ minimum: 0, description: "从第几个字符开始读取，默认 0" })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100_000, description: "最多返回字符数，默认 30000" })),
});

export function createLocalFileTools(root: FileSystemDirectoryHandle): AgentTool[] {
  const listDirectoryTool: AgentTool<typeof listDirectoryParameters> = {
    name: "list_directory",
    label: "查看本地目录",
    description: "列出用户已授权工作目录中的文件和子目录。只能使用相对路径。",
    parameters: listDirectoryParameters,
    execute: async (_toolCallId, parameters) => {
      const entries = await listLocalDirectory(root, parameters.path ?? "");
      const text = entries.length
        ? entries.map((entry) => `${entry.kind === "directory" ? "[目录]" : "[文件]"} ${entry.name}`).join("\n")
        : "目录为空";
      return { content: [{ type: "text", text }], details: { path: parameters.path ?? "", entries } };
    },
  };

  const readFileTool: AgentTool<typeof readFileParameters> = {
    name: "read_file",
    label: "读取本地文件",
    description: "读取用户已授权工作目录内的文本文件。只能使用相对路径，支持按字符分页读取。",
    parameters: readFileParameters,
    execute: async (_toolCallId, parameters) => {
      const result = await readLocalTextFile(root, parameters.path, parameters.offset, parameters.limit);
      const rangeEnd = result.offset + result.returnedCharacters;
      const metadata = `文件：${result.path}\n大小：${result.size} 字节\n字符范围：${result.offset}-${rangeEnd}${result.truncated ? "（仍有后续内容）" : ""}`;
      return {
        content: [{ type: "text", text: `${metadata}\n\n${result.content}` }],
        details: result,
      };
    },
  };

  return [listDirectoryTool, readFileTool];
}
