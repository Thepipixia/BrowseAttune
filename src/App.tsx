import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { Button, Sender, type SenderFooterRenderContext } from "@jdi/jdi-design-react";
import { Check, Copy, FolderOpen, GearSix, List, NotePencil, Plus, SidebarSimple, Trash, X } from "@phosphor-icons/react";
import { AgentWorkLog } from "./components/AgentWorkLog";
import { PerceptionDemo } from "./components/PerceptionDemo";
import { SettingsDialog } from "./components/SettingsDialog";
import { filterSkillCommands, getSkillCommandQuery, SkillCommandMenu } from "./components/SkillCommandMenu";
import { chooseLocalWorkspace, getLocalWorkspacePermission, loadLocalWorkspace, supportsLocalDirectoryAccess } from "./service/localFileSystem";
import { releasePiAgentSession, resolvePiModel, runPiAgent, type ToolCallProgressEvent } from "./service/piAgent";
import {
  createPiConversation,
  deletePiConversation,
  listPiConversations,
  migrateLegacyConversations,
  renamePiConversation,
  requestPersistentOpfs,
} from "./service/piSessions";
import type { AgentSettings, AgentWorkLogEntry, ChatMessage, Conversation, ToolCallActivity } from "./types";
import { clearLegacyConversations, defaultSettings, loadActiveConversationId, loadConversations, loadSettings, saveActiveConversationId, saveSettings } from "./utils/storage";
import { themeCssVariables } from "./assets/css/theme";
import { browserSkillRepository } from "./skills/browserSkillRepository";
import { ensureBuiltinSkills } from "./skills/builtin";
import type { SkillMetadata } from "./skills/types";
import type { PerceptionDemoState, PerceptionMessage, PerceptionRuntimeEvent } from "./perception/types";
import styles from "./App.module.less";

function createConversation(): Conversation {
  const now = Date.now();
  return { id: crypto.randomUUID(), title: "新对话", createdAt: now, updatedAt: now, messages: [] };
}

function messageText(message: ChatMessage): string {
  return message.content || (message.status === "streaming" ? "正在思考…" : "");
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function createToolCallActivity(
  event: Extract<ToolCallProgressEvent, { type: "start" }>,
  workspaceName?: string,
): ToolCallActivity {
  const path = stringValue(event.arguments.path);
  const mode = stringValue(event.arguments.mode);
  const skillName = stringValue(event.arguments.name);

  if (event.toolName === "read_current_page") {
    return {
      id: event.id,
      toolName: event.toolName,
      verb: "Read",
      target: mode === "selection" ? "当前选区" : "当前 Chrome 页面",
      status: "running",
      startedAt: event.timestamp,
    };
  }

  if (event.toolName === "list_directory") {
    const target = [workspaceName ?? "本地工作目录", path].filter(Boolean).join("/");
    return { id: event.id, toolName: event.toolName, verb: "List", target, status: "running", startedAt: event.timestamp };
  }

  if (event.toolName === "read_file") {
    return { id: event.id, toolName: event.toolName, verb: "Read", target: path ?? "本地文件", status: "running", startedAt: event.timestamp };
  }

  if (event.toolName === "activate_skill") {
    return { id: event.id, toolName: event.toolName, verb: "Load Skill", target: skillName ?? "Skill", status: "running", startedAt: event.timestamp };
  }

  if (event.toolName === "read_skill_resource") {
    const target = [skillName ?? "Skill", path].filter(Boolean).join("/");
    return { id: event.id, toolName: event.toolName, verb: "Read", target, status: "running", startedAt: event.timestamp };
  }

  return { id: event.id, toolName: event.toolName, verb: "Run", target: event.toolName, status: "running", startedAt: event.timestamp };
}

function finishToolCallActivity(
  activity: ToolCallActivity,
  event: Extract<ToolCallProgressEvent, { type: "end" }>,
): ToolCallActivity {
  const pageTitle = stringValue(event.details.title);
  return {
    ...activity,
    target: activity.toolName === "read_current_page" && pageTitle ? pageTitle : activity.target,
    status: event.isError ? "error" : "success",
    finishedAt: event.timestamp,
    errorMessage: event.errorMessage,
  };
}

function appendThinkingDelta(entries: AgentWorkLogEntry[] | undefined, delta: string): AgentWorkLogEntry[] {
  const current = entries ?? [];
  const last = current.at(-1);
  if (last?.type === "thinking") {
    return [
      ...current.slice(0, -1),
      { ...last, content: last.content + delta },
    ];
  }
  return [...current, { id: crypto.randomUUID(), type: "thinking", content: delta }];
}

function updateWorkLogTool(
  entries: AgentWorkLogEntry[] | undefined,
  toolCallId: string,
  updater: (toolCall: ToolCallActivity) => ToolCallActivity,
): AgentWorkLogEntry[] | undefined {
  return entries?.map((entry) => entry.type === "tool" && entry.toolCall.id === toolCallId
    ? { ...entry, toolCall: updater(entry.toolCall) }
    : entry);
}

export default function App(): ReactElement {
  const [settings, setSettings] = useState<AgentSettings>(defaultSettings);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState("");
  const [input, setInput] = useState("");
  const [isReady, setIsReady] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string>();
  const [workspaceHandle, setWorkspaceHandle] = useState<FileSystemDirectoryHandle>();
  const [workspacePermission, setWorkspacePermission] = useState<PermissionState>("prompt");
  const [workspaceError, setWorkspaceError] = useState("");
  const [availableSkills, setAvailableSkills] = useState<SkillMetadata[]>([]);
  const [selectedSkillIndex, setSelectedSkillIndex] = useState(0);
  const [commandMenuDismissed, setCommandMenuDismissed] = useState(false);
  const [perceptionState, setPerceptionState] = useState<PerceptionDemoState>({ recommendations: [] });
  const abortRef = useRef<AbortController | undefined>(undefined);
  const activeTabIdRef = useRef<number | undefined>(undefined);
  const endRef = useRef<HTMLDivElement>(null);
  const initializedRef = useRef(false);

  const activeConversation = useMemo(() => conversations.find((item) => item.id === activeId), [activeId, conversations]);
  const skillCommandQuery = useMemo(() => getSkillCommandQuery(input), [input]);
  const filteredSkills = useMemo(
    () => skillCommandQuery === undefined ? [] : filterSkillCommands(availableSkills, skillCommandQuery),
    [availableSkills, skillCommandQuery],
  );
  const commandMenuOpen = !commandMenuDismissed && skillCommandQuery !== undefined && filteredSkills.length > 0;

  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    const skillsPromise = ensureBuiltinSkills().then(() => browserSkillRepository.listActiveSkills());
    void Promise.all([
      loadSettings(),
      loadConversations(),
      loadActiveConversationId(),
      loadLocalWorkspace().catch(() => undefined),
      skillsPromise,
    ]).then(async ([storedSettings, storedConversations, storedActiveId, storedWorkspace, storedSkills]) => {
      await requestPersistentOpfs();
      await migrateLegacyConversations(storedConversations, resolvePiModel(storedSettings));
      const persistedConversations = await listPiConversations();
      const initialConversations = persistedConversations.length ? persistedConversations : [await createPiConversation()];
      await clearLegacyConversations();
      const initialId = initialConversations.some((item) => item.id === storedActiveId) ? storedActiveId ?? initialConversations[0]!.id : initialConversations[0]!.id;
      setSettings(storedSettings);
      setConversations(initialConversations);
      setActiveId(initialId);
      setAvailableSkills(storedSkills);
      if (storedWorkspace) {
        setWorkspaceHandle(storedWorkspace);
        setWorkspacePermission(await getLocalWorkspacePermission(storedWorkspace));
      }
    }).catch((error: unknown) => {
      setWorkspaceError(error instanceof Error ? `会话存储初始化失败：${error.message}` : "会话存储初始化失败");
    }).finally(() => setIsReady(true));
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: isRunning ? "smooth" : "auto" });
  }, [activeConversation?.messages, isRunning]);

  useEffect(() => {
    setSelectedSkillIndex(0);
  }, [skillCommandQuery]);

  useEffect(() => {
    const refresh = async (): Promise<void> => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab.id === undefined) return;
      activeTabIdRef.current = tab.id;
      const message: PerceptionMessage = { type: "perception:get_state", tabId: tab.id };
      let state = await chrome.runtime.sendMessage(message) as PerceptionDemoState | undefined;
      if (!state?.context && tab.url && /^https?:/i.test(tab.url)) {
        const bootstrapMessage: PerceptionMessage = { type: "perception:bootstrap", tabId: tab.id };
        await chrome.runtime.sendMessage(bootstrapMessage);
        await new Promise((resolve) => window.setTimeout(resolve, 250));
        state = await chrome.runtime.sendMessage(message) as PerceptionDemoState | undefined;
      }
      if (state && !("error" in state)) setPerceptionState(state);
    };
    const handleRuntimeMessage = (rawMessage: unknown): void => {
      const event = rawMessage as Partial<PerceptionRuntimeEvent>;
      if (
        event.type === "perception:state_updated"
        && event.tabId === activeTabIdRef.current
        && event.state
      ) {
        setPerceptionState(event.state);
      }
    };
    const handleTabActivated = (): void => {
      void refresh();
    };
    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
    chrome.tabs.onActivated.addListener(handleTabActivated);
    void refresh();
    return () => {
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
      chrome.tabs.onActivated.removeListener(handleTabActivated);
    };
  }, []);

  const clearPerceptionState = useCallback((): void => {
    const tabId = activeTabIdRef.current;
    if (tabId === undefined) return;
    const message: PerceptionMessage = { type: "perception:clear", tabId };
    void chrome.runtime.sendMessage(message).then((state: PerceptionDemoState | undefined) => {
      if (state) setPerceptionState(state);
    });
  }, []);

  const persistConversations = useCallback((updater: (current: Conversation[]) => Conversation[]): void => {
    setConversations(updater);
  }, []);

  const updateActiveMessages = useCallback((updater: (messages: ChatMessage[]) => ChatMessage[]): void => {
    persistConversations((current) => current.map((conversation) => conversation.id === activeId ? { ...conversation, messages: updater(conversation.messages), updatedAt: Date.now() } : conversation));
  }, [activeId, persistConversations]);

  const createNewChat = useCallback((): void => {
    if (isRunning) abortRef.current?.abort();
    const conversation = createConversation();
    void createPiConversation(conversation.id).then(() => {
      persistConversations((current) => [conversation, ...current]);
      setActiveId(conversation.id);
      void saveActiveConversationId(conversation.id);
      setSidebarOpen(false);
    }).catch((error: unknown) => {
      setWorkspaceError(error instanceof Error ? `新建会话失败：${error.message}` : "新建会话失败");
    });
  }, [isRunning, persistConversations]);

  const selectConversation = useCallback((id: string): void => {
    if (isRunning) return;
    setActiveId(id);
    void saveActiveConversationId(id);
    setSidebarOpen(false);
  }, [isRunning]);

  const deleteConversation = useCallback((id: string): void => {
    void (async () => {
      await releasePiAgentSession(id);
      await deletePiConversation(id);
      const remaining = conversations.filter((item) => item.id !== id);
      const next = remaining.length ? remaining : [await createPiConversation()];
      persistConversations(() => next);
      if (id === activeId) {
        setActiveId(next[0]!.id);
        await saveActiveConversationId(next[0]!.id);
      }
    })().catch((error: unknown) => {
      setWorkspaceError(error instanceof Error ? `删除会话失败：${error.message}` : "删除会话失败");
    });
  }, [activeId, conversations, persistConversations]);

  const sendMessage = useCallback(async (content?: string): Promise<void> => {
    const prompt = (content ?? input).trim();
    if (!prompt || isRunning || !activeConversation) return;
    if (!settings.apiKey) {
      setSettingsOpen(true);
      return;
    }

    const userMessage: ChatMessage = { id: crypto.randomUUID(), role: "user", content: prompt, createdAt: Date.now(), status: "done" };
    const assistantId = crypto.randomUUID();
    const assistantMessage: ChatMessage = { id: assistantId, role: "assistant", content: "", createdAt: Date.now(), status: "streaming" };
    const history = activeConversation.messages;
    setInput("");
    setIsRunning(true);
    updateActiveMessages((messages) => [...messages, userMessage, assistantMessage]);

    if (activeConversation.messages.length === 0) {
      const title = prompt.slice(0, 24);
      persistConversations((current) => current.map((conversation) => conversation.id === activeId ? { ...conversation, title } : conversation));
      void renamePiConversation(activeConversation.id, title);
    }

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await runPiAgent({
        conversationId: activeConversation.id,
        settings,
        history,
        prompt,
        workspaceHandle: workspacePermission === "granted" ? workspaceHandle : undefined,
        signal: controller.signal,
        onDelta: (delta) => updateActiveMessages((messages) => messages.map((message) => message.id === assistantId ? { ...message, content: message.content + delta } : message)),
        onThinkingDelta: (delta) => updateActiveMessages((messages) => messages.map((message) => message.id === assistantId
          ? {
              ...message,
              reasoningContent: `${message.reasoningContent ?? ""}${delta}`,
              workLogEntries: appendThinkingDelta(message.workLogEntries, delta),
            }
          : message)),
        onToolCall: (event) => updateActiveMessages((messages) => messages.map((message) => {
          if (message.id !== assistantId) return message;
          if (event.type === "start") {
            const toolCalls = message.toolCalls ?? [];
            if (toolCalls.some((toolCall) => toolCall.id === event.id)) return message;
            // Tool Call 开始前产生的文本属于执行说明；清空 content 后，后续 Completion 文本就是最终正文。
            const executionContent = [message.executionContent, message.content]
              .filter((item): item is string => Boolean(item?.trim()))
              .join("\n\n");
            const toolCall = createToolCallActivity(event, workspaceHandle?.name);
            const narrativeEntry: AgentWorkLogEntry[] = message.content.trim()
              ? [{ id: crypto.randomUUID(), type: "narrative", content: message.content }]
              : [];
            return {
              ...message,
              content: "",
              executionContent,
              toolCalls: [...toolCalls, toolCall],
              workLogEntries: [
                ...(message.workLogEntries ?? []),
                ...narrativeEntry,
                { id: event.id, type: "tool", toolCall },
              ],
            };
          }
          return {
            ...message,
            toolCalls: (message.toolCalls ?? []).map((toolCall) => toolCall.id === event.id ? finishToolCallActivity(toolCall, event) : toolCall),
            workLogEntries: updateWorkLogTool(
              message.workLogEntries,
              event.id,
              (toolCall) => finishToolCallActivity(toolCall, event),
            ),
          };
        })),
      });
      const finishedAt = Date.now();
      updateActiveMessages((messages) => messages.map((message) => message.id === assistantId ? {
        ...message,
        status: "done",
        finishedAt,
        skillActivations: result.skillActivations.length ? result.skillActivations : message.skillActivations,
        toolCalls: message.toolCalls?.map((toolCall) => toolCall.status === "running"
          ? { ...toolCall, status: "error", finishedAt, errorMessage: "工具执行状态未正常结束" }
          : toolCall),
        workLogEntries: message.workLogEntries?.map((entry) => entry.type === "tool" && entry.toolCall.status === "running"
          ? {
              ...entry,
              toolCall: { ...entry.toolCall, status: "error", finishedAt, errorMessage: "工具执行状态未正常结束" },
            }
          : entry),
      } : message));
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "未知错误";
      const finishedAt = Date.now();
      updateActiveMessages((messages) => messages.map((message) => message.id === assistantId ? {
        ...message,
        content: controller.signal.aborted ? "已停止生成" : `请求失败：${detail}`,
        status: "error",
        finishedAt,
        toolCalls: message.toolCalls?.map((toolCall) => toolCall.status === "running"
          ? { ...toolCall, status: controller.signal.aborted ? "cancelled" : "error", finishedAt, errorMessage: controller.signal.aborted ? undefined : detail }
          : toolCall),
        workLogEntries: message.workLogEntries?.map((entry) => entry.type === "tool" && entry.toolCall.status === "running"
          ? {
              ...entry,
              toolCall: {
                ...entry.toolCall,
                status: controller.signal.aborted ? "cancelled" : "error",
                finishedAt,
                errorMessage: controller.signal.aborted ? undefined : detail,
              },
            }
          : entry),
      } : message));
    } finally {
      abortRef.current = undefined;
      setIsRunning(false);
    }
  }, [activeConversation, activeId, input, isRunning, persistConversations, settings, updateActiveMessages, workspaceHandle, workspacePermission]);

  const handleSenderChange = useCallback((value: string): void => {
    setInput(value);
    setCommandMenuDismissed(false);
  }, []);

  const selectSkillCommand = useCallback((skill: SkillMetadata): void => {
    setInput(`/skill:${skill.name} `);
    setCommandMenuDismissed(true);
  }, []);

  const handleSenderKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (!commandMenuOpen) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setSelectedSkillIndex((current) => (current + direction + filteredSkills.length) % filteredSkills.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      const skill = filteredSkills[selectedSkillIndex];
      if (skill) selectSkillCommand(skill);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setCommandMenuDismissed(true);
    }
  }, [commandMenuOpen, filteredSkills, selectSkillCommand, selectedSkillIndex]);

  const handleSenderSubmit = useCallback((value: string): void => {
    void sendMessage(value);
  }, [sendMessage]);

  const handleSenderCancel = useCallback((): void => {
    abortRef.current?.abort();
  }, []);

  const selectLocalWorkspace = useCallback(async (): Promise<void> => {
    setWorkspaceError("");
    try {
      const handle = await chooseLocalWorkspace();
      setWorkspaceHandle(handle);
      setWorkspacePermission("granted");
    } catch (error: unknown) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setWorkspaceError(error instanceof Error ? error.message : "无法授权本地目录");
    }
  }, []);

  const renderSenderFooter = useCallback((context: SenderFooterRenderContext): ReactNode => {
    const { renderModel, renderSendButton } = context;
    const directorySupported = supportsLocalDirectoryAccess();
    const directoryReady = workspacePermission === "granted";
    const directoryLabel = workspaceHandle
      ? directoryReady ? workspaceHandle.name : "重新授权目录"
      : "本地目录";

    return (
      <Sender.FooterLayout
        left={(
          <>
            <Button
              className={directoryReady ? styles.workspaceButtonActive : styles.workspaceButton}
              type="text"
              size="mini"
              icon={<FolderOpen size={16} weight={directoryReady ? "fill" : "regular"} />}
              disabled={!directorySupported || isRunning}
              title={directorySupported ? "选择 Agent 可读取的本地目录" : "当前浏览器不支持目录访问"}
              onClick={() => void selectLocalWorkspace()}
            >
              {directoryLabel}
            </Button>
            {renderModel()}
          </>
        )}
        right={renderSendButton()}
      />
    );
  }, [isRunning, selectLocalWorkspace, workspaceHandle, workspacePermission]);

  const copyMessage = async (message: ChatMessage): Promise<void> => {
    await navigator.clipboard.writeText(message.content);
    setCopiedId(message.id);
    window.setTimeout(() => setCopiedId(undefined), 1200);
  };

  const handleSettingsSave = async (nextSettings: AgentSettings): Promise<void> => {
    setSettings(nextSettings);
    await saveSettings(nextSettings);
  };

  if (!isReady) return <main className={styles.loading} style={themeCssVariables}>正在唤醒 Pi…</main>;

  return (
    <main className={styles.app} style={themeCssVariables}>
      <header className={styles.topbar}>
        <button className={styles.topIconButton} type="button" aria-label="打开对话列表" onClick={() => setSidebarOpen(true)}><List size={21} /></button>
        <button className={styles.titleButton} type="button" onClick={() => setSidebarOpen(true)}>{activeConversation?.title ?? "新对话"}<SidebarSimple size={15} /></button>
        <button className={styles.topIconButton} type="button" aria-label="新对话" onClick={createNewChat}><NotePencil size={21} /></button>
      </header>

      <section className={styles.messages} aria-live="polite">
        <PerceptionDemo state={perceptionState} onClear={clearPerceptionState} />
        {activeConversation?.messages.length ? activeConversation.messages.map((message) => (
          <article key={message.id} className={message.role === "user" ? styles.userMessage : styles.assistantMessage}>
            {message.role === "assistant" && (
              message.status === "streaming"
              || Boolean(message.toolCalls?.length)
              || Boolean(message.reasoningContent)
              || Boolean(message.executionContent)
              || Boolean(message.workLogEntries?.length)
            ) ? (
              <>
                <AgentWorkLog
                  entries={message.workLogEntries ?? []}
                  startedAt={message.createdAt}
                  finishedAt={message.finishedAt}
                  running={message.status === "streaming"}
                  finalAnswerStarted={Boolean(message.content)}
                />
                {message.content && (
                  <div className={`${styles.messageContent} ${styles.finalAnswer}`}>
                    {messageText(message)}
                  </div>
                )}
              </>
            ) : (
              <div className={styles.messageContent}>{messageText(message)}</div>
            )}
            <div className={styles.messageMeta}>
              <time>{new Date(message.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
              {message.content && <button type="button" aria-label="复制消息" onClick={() => void copyMessage(message)}>{copiedId === message.id ? <Check size={15} /> : <Copy size={15} />}</button>}
            </div>
          </article>
        )) : (
          <div className={styles.emptyState}>
            <div className={styles.piMark}>π</div>
            <h1>你好</h1>
            <p>有什么想让我帮你处理的？</p>
          </div>
        )}
        <div ref={endRef} />
      </section>

      <div className={styles.senderWrapper}>
        {commandMenuOpen && (
          <SkillCommandMenu
            skills={filteredSkills}
            selectedIndex={selectedSkillIndex}
            onSelect={selectSkillCommand}
            onSelectedIndexChange={setSelectedSkillIndex}
          />
        )}
        <Sender
          value={input}
          models={[]}
          loading={isRunning}
          placeholder="Do anything"
          onChange={handleSenderChange}
          onKeyDown={handleSenderKeyDown}
          onSubmit={handleSenderSubmit}
          onCancel={handleSenderCancel}
          footerRender={renderSenderFooter}
        />
        {workspaceError && <div className={styles.workspaceError} role="alert">{workspaceError}</div>}
      </div>

      <aside className={`${styles.sidebar} ${sidebarOpen ? styles.sidebarOpen : ""}`} inert={!sidebarOpen}>
        <header><strong>对话</strong><button type="button" aria-label="关闭列表" onClick={() => setSidebarOpen(false)}><X size={19} /></button></header>
        <button className={styles.newChatButton} type="button" onClick={createNewChat}><Plus size={18} />新对话</button>
        <div className={styles.conversationList}>{conversations.map((conversation) => <div key={conversation.id} className={`${styles.conversationItem} ${conversation.id === activeId ? styles.activeConversation : ""}`}><button type="button" onClick={() => selectConversation(conversation.id)}><span>{conversation.title}</span><small>{conversation.messages.length} 条消息</small></button><button className={styles.deleteButton} type="button" aria-label={`删除 ${conversation.title}`} onClick={() => deleteConversation(conversation.id)}><Trash size={15} /></button></div>)}</div>
        <button className={styles.settingsButton} type="button" onClick={() => setSettingsOpen(true)}><GearSix size={18} />模型与认证</button>
      </aside>
      {sidebarOpen && <button className={styles.sidebarBackdrop} type="button" aria-label="关闭列表" onClick={() => setSidebarOpen(false)} />}

      <SettingsDialog open={settingsOpen} settings={settings} onClose={() => setSettingsOpen(false)} onSave={handleSettingsSave} />
    </main>
  );
}
