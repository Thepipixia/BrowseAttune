import { Button } from "@jdi/jdi-design-react";
import { Eye, Lightbulb, Trash } from "@phosphor-icons/react";
import type { ReactElement } from "react";
import type { PerceptionDemoState, RememberedParameter } from "../../perception/types";
import styles from "./index.module.less";

export interface PerceptionDemoProps {
  state: PerceptionDemoState;
  onClear: () => void;
}

function pageLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return url;
  }
}

function recentParameters(parameters: Record<string, RememberedParameter>): RememberedParameter[] {
  return Object.values(parameters)
    .sort((left, right) => right.observedAt - left.observedAt)
    .slice(0, 8);
}

export function PerceptionDemo({ state, onClear }: PerceptionDemoProps): ReactElement {
  const context = state.context;
  const parameters = recentParameters(context?.rememberedParameters ?? {});

  return (
    <section className={styles.panel} aria-label="主动感知 Demo">
      <header className={styles.header}>
        <div className={styles.title}><Eye size={17} weight="fill" />主动感知 Demo</div>
        <Button
          type="text"
          size="mini"
          icon={<Trash size={14} />}
          disabled={!context && state.recommendations.length === 0}
          onClick={onClear}
        >
          清空
        </Button>
      </header>

      {context?.currentPage ? (
        <div className={styles.content}>
          <div className={styles.statusRow}>
            <span className={styles.statusDot} />
            <div>
              <strong>{context.currentPage.title}</strong>
              <small>{pageLabel(context.currentPage.url)}</small>
            </div>
          </div>

          <div className={styles.section}>
            <span className={styles.sectionLabel}>已记住的上下文参数</span>
            {parameters.length ? (
              <div className={styles.parameterList}>
                {parameters.map((parameter) => (
                  <div className={styles.parameter} key={parameter.name}>
                    <span>{parameter.name}</span>
                    <strong title={parameter.value}>{parameter.value}</strong>
                    <small>来自 {parameter.pageTitle}</small>
                  </div>
                ))}
              </div>
            ) : <p className={styles.muted}>当前动线还没有可记录的 URL 或表单参数。</p>}
          </div>

          {context.previousPages.length > 0 && (
            <div className={styles.section}>
              <span className={styles.sectionLabel}>之前经过的页面</span>
              <div className={styles.pageTrail}>
                {context.previousPages.slice(-3).map((page) => (
                  <span key={`${page.url}-${page.visitedAt}`}>{page.title}</span>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : <p className={styles.empty}>打开任意 HTTP/HTTPS 页面后，这里会自动显示上下文。</p>}

      {state.recommendations.length > 0 && (
        <div className={styles.recommendations}>
          <div className={styles.recommendationTitle}><Lightbulb size={16} weight="fill" />建议生成 Skill</div>
          {state.recommendations.map((recommendation) => (
            <div className={styles.recommendation} key={recommendation.signature}>
              <strong>{recommendation.label}</strong>
              <span>已重复 {recommendation.count} 次</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
