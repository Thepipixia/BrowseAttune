import { defineConfig } from "wxt";

export default defineConfig({
  srcDir: "src",
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "Pi Browser Agent",
    description: "在浏览器侧原生运行的 Pi Agent 对话面板",
    version: "0.1.0",
    minimum_chrome_version: "120",
    permissions: ["storage", "unlimitedStorage", "activeTab", "scripting"],
    host_permissions: [
      "https://*/*",
      "http://*/*",
      "https://api.openai.com/*",
      "https://api.anthropic.com/*",
      "https://generativelanguage.googleapis.com/*",
      "https://api.deepseek.com/*",
      "https://api.groq.com/*",
      "https://api.x.ai/*",
      "https://api.mistral.ai/*",
      "https://openrouter.ai/*",
    ],
    action: {
      default_title: "打开 Pi Agent",
    },
  },
  vite: () => ({
    build: {
      target: "chrome120",
      sourcemap: true,
    },
  }),
});
