import { useEffect, useState, type ChangeEvent, type FormEvent, type ReactElement } from "react";
import { Eye, EyeSlash, X } from "@phosphor-icons/react";
import type { AgentSettings, ProviderId } from "../../types";
import { getProviderDefinition, getProviderModels, PROVIDERS } from "../../service/providerCatalog";
import styles from "./index.module.less";

export interface SettingsDialogProps {
  open: boolean;
  settings: AgentSettings;
  onClose: () => void;
  onSave: (settings: AgentSettings) => Promise<void>;
}

async function requestGatewayPermission(baseUrl: string): Promise<boolean> {
  if (!baseUrl || typeof chrome === "undefined" || !chrome.permissions) return true;
  const url = new URL(baseUrl);
  const originPattern = `${url.protocol}//${url.hostname}/*`;
  const hasPermission = await chrome.permissions.contains({ origins: [originPattern] });
  return hasPermission || chrome.permissions.request({ origins: [originPattern] });
}

export function SettingsDialog({ open, settings, onClose, onSave }: SettingsDialogProps): ReactElement | null {
  const [draft, setDraft] = useState(settings);
  const [showKey, setShowKey] = useState(false);
  const [formError, setFormError] = useState("");

  useEffect(() => setDraft(settings), [settings, open]);

  if (!open) return null;

  const handleProviderChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const provider = event.target.value as ProviderId;
    const definition = getProviderDefinition(provider);
    const models = getProviderModels(provider);
    const defaultModel = models.some((model) => model.id === definition.defaultModelId)
      ? definition.defaultModelId
      : models[0]?.id ?? "";
    setDraft((current) => ({
      ...current,
      provider,
      modelId: defaultModel,
      apiKey: "",
      baseUrl: "",
      apiProtocol: "openai-completions",
      customModelReasoning: false,
    }));
  };

  const availableModels = getProviderModels(draft.provider);
  const providerDefinition = getProviderDefinition(draft.provider);
  const selectedModel = availableModels.find((model) => model.id === draft.modelId);
  const supportsReasoning = draft.provider === "custom"
    ? draft.customModelReasoning
    : selectedModel?.reasoning === true;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError("");
    const normalized = {
      ...draft,
      apiKey: draft.apiKey.trim(),
      modelId: draft.modelId.trim(),
      baseUrl: draft.baseUrl.trim().replace(/\/$/, ""),
      // 不支持推理的模型必须关闭等级，避免向兼容性未知的接口发送额外参数。
      thinkingLevel: supportsReasoning ? draft.thinkingLevel : "off" as const,
    };
    try {
      const permissionGranted = await requestGatewayPermission(normalized.baseUrl);
      if (!permissionGranted) {
        setFormError("未获得该网关域名的访问权限，无法保存配置。");
        return;
      }
    } catch {
      setFormError("网关地址格式不正确，请填写完整的 http:// 或 https:// 地址。");
      return;
    }
    await onSave(normalized);
    onClose();
  };

  return (
    <div className={styles.backdrop} role="presentation" onMouseDown={onClose}>
      <section className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="settings-title" onMouseDown={(event) => event.stopPropagation()}>
        <header className={styles.header}>
          <div>
            <p className={styles.eyebrow}>PI RUNTIME</p>
            <h2 id="settings-title">模型与认证</h2>
          </div>
          <button className={styles.iconButton} type="button" aria-label="关闭设置" onClick={onClose}><X size={19} /></button>
        </header>
        <form className={styles.form} onSubmit={handleSubmit}>
          <label>
            <span>服务商</span>
            <select value={draft.provider} onChange={handleProviderChange}>
              {PROVIDERS.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}
            </select>
          </label>
          <label>
            <span>模型</span>
            <input value={draft.modelId} list="model-options" onChange={(event) => setDraft((current) => ({ ...current, modelId: event.target.value }))} required />
            <datalist id="model-options">
              {availableModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}{model.reasoning ? " · 支持思考" : ""}
                </option>
              ))}
            </datalist>
          </label>
          {draft.provider === "custom" && <label>
            <span>接口协议</span>
            <select value={draft.apiProtocol} onChange={(event) => setDraft((current) => ({ ...current, apiProtocol: event.target.value as AgentSettings["apiProtocol"] }))}>
              <option value="openai-completions">OpenAI Chat Completions Compatible</option>
              <option value="anthropic-messages">Anthropic Messages Compatible</option>
            </select>
          </label>}
          {draft.provider === "custom" && (
            <label className={styles.checkboxField}>
              <input
                type="checkbox"
                checked={draft.customModelReasoning}
                onChange={(event) => setDraft((current) => ({
                  ...current,
                  customModelReasoning: event.target.checked,
                }))}
              />
              <span>网关模型支持推理事件</span>
            </label>
          )}
          <label>
            <span>思考等级</span>
            <select
              value={supportsReasoning ? draft.thinkingLevel : "off"}
              disabled={!supportsReasoning}
              onChange={(event) => setDraft((current) => ({
                ...current,
                thinkingLevel: event.target.value as AgentSettings["thinkingLevel"],
              }))}
            >
              <option value="off">关闭</option>
              <option value="low">低</option>
              <option value="medium">中</option>
              <option value="high">高</option>
            </select>
            <small className={styles.fieldHint}>
              {supportsReasoning
                ? "思考内容会实时显示，并在正文开始输出时自动折叠。"
                : "当前模型未声明 reasoning 能力，请选择支持推理的模型。"}
            </small>
          </label>
          <label>
            <span>网关地址{draft.provider === "custom" ? "" : "（可选）"}</span>
            <input
              type="url"
              value={draft.baseUrl}
              onChange={(event) => setDraft((current) => ({ ...current, baseUrl: event.target.value }))}
              placeholder={draft.provider === "custom" ? "https://gateway.example.com/v1" : "留空则使用 Pi 默认地址"}
              required={draft.provider === "custom"}
            />
          </label>
          <label>
            <span>API Key</span>
            <div className={styles.secretField}>
              <input type={showKey ? "text" : "password"} value={draft.apiKey} onChange={(event) => setDraft((current) => ({ ...current, apiKey: event.target.value }))} placeholder={providerDefinition.keyPlaceholder} required={draft.provider !== "custom"} />
              <button type="button" aria-label={showKey ? "隐藏密钥" : "显示密钥"} onClick={() => setShowKey((value) => !value)}>{showKey ? <EyeSlash size={18} /> : <Eye size={18} />}</button>
            </div>
          </label>
          <p className={styles.notice}>选择 Pi Runtime 使用的模型供应商并完成认证。凭证仅保存在浏览器本地，请勿在共享电脑使用。</p>
          {formError && <p className={styles.errorMessage} role="alert">{formError}</p>}
          <button className={styles.saveButton} type="submit">保存并使用</button>
        </form>
      </section>
    </div>
  );
}
