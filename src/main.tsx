import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConfigProvider } from "@jdi/jdi-design-react";
import "@jdi/jdi-design-react/style.css";
import App from "./App";
import { theme } from "./assets/css/theme";

const root = document.getElementById("root");
if (!root) throw new Error("找不到应用挂载节点");

createRoot(root).render(
  <StrictMode>
    <ConfigProvider theme={{ token: { colorPrimary: theme.color.accent } }}>
      <App />
    </ConfigProvider>
  </StrictMode>,
);
