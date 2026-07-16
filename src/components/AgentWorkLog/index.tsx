import { memo, useEffect, useId, useState, type ReactElement } from "react";
import { Button } from "@jdi/jdi-design-react";
import { CaretDown, CheckCircle, SpinnerGap, WarningCircle, XCircle } from "@phosphor-icons/react";
import type { AgentWorkLogEntry, ToolCallStatus } from "../../types";
import styles from "./index.module.less";

export interface AgentWorkLogProps {
  entries: AgentWorkLogEntry[];
  startedAt: number;
  finishedAt?: number;
  running: boolean;
  finalAnswerStarted: boolean;
}

interface ToolStatusIconProps {
  status: ToolCallStatus;
}

function ToolStatusIcon({ status }: ToolStatusIconProps): ReactElement {
  if (status === "running") {
    return <SpinnerGap className={styles.spinner} size={16} aria-label="执行中" />;
  }
  if (status === "success") {
    return <CheckCircle className={styles.successIcon} size={16} weight="fill" aria-label="已完成" />;
  }
  if (status === "cancelled") {
    return <XCircle className={styles.cancelledIcon} size={16} aria-label="已停止" />;
  }
  return <WarningCircle className={styles.errorIcon} size={16} weight="fill" aria-label="执行失败" />;
}

function formatDuration(totalSeconds: number): string {
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export const AgentWorkLog = memo(function AgentWorkLog({
  entries,
  startedAt,
  finishedAt,
  running,
  finalAnswerStarted,
}: AgentWorkLogProps): ReactElement {
  const [expanded, setExpanded] = useState(() => !finalAnswerStarted);
  const [now, setNow] = useState(Date.now());
  const contentId = useId();

  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    // 正文开始后收起过程，避免过程信息和最终答案同时争夺阅读焦点。
    if (finalAnswerStarted) {
      setExpanded(false);
      return;
    }
    if (running) setExpanded(true);
  }, [finalAnswerStarted, running]);

  const elapsedMilliseconds = Math.max(0, (finishedAt ?? now) - startedAt);
  const elapsedSeconds = Math.round(elapsedMilliseconds / 1000);
  const durationLabel = `${running ? "思考中" : "思考了"} ${formatDuration(elapsedSeconds)}`;
  const hasDetails = entries.length > 0 || running;

  return (
    <section className={styles.workLog} aria-label="Agent 执行过程">
      <Button
        className={styles.headerButton}
        type="text"
        size="small"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setExpanded((current) => !current)}
      >
        <span>{durationLabel}</span>
        <CaretDown className={`${styles.caret} ${expanded ? styles.caretExpanded : ""}`} size={17} />
      </Button>

      <div className={styles.divider} />

      {expanded && hasDetails && (
        <div className={styles.details} id={contentId} aria-live="polite">
          {entries.length === 0 && running && (
            <div className={styles.thinking}>正在分析并选择合适的工具…</div>
          )}
          {entries.map((entry) => {
            if (entry.type !== "tool") {
              return (
                <div className={entry.type === "thinking" ? styles.thinking : styles.narrative} key={entry.id}>
                  {entry.content}
                </div>
              );
            }
            const { toolCall } = entry;
            return (
              <div className={`${styles.toolEntry} ${styles.toolTimelineEntry}`} key={entry.id}>
                <div className={styles.toolRow}>
                  <span className={styles.brand}>JDi</span>
                  <span className={styles.verb}>{toolCall.verb}</span>
                  <span className={styles.target}>“{toolCall.target}”</span>
                  <ToolStatusIcon status={toolCall.status} />
                </div>
                {toolCall.status === "error" && toolCall.errorMessage && (
                  <div className={styles.toolError}>{toolCall.errorMessage}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
});
