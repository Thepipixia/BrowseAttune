import { MagicWand } from "@phosphor-icons/react";
import type { ReactElement } from "react";
import type { SkillMetadata } from "../../skills/types";
import styles from "./index.module.less";

const SKILL_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  "fill-opportunity": "一键回填商机",
};

export interface SkillCommandMenuProps {
  skills: SkillMetadata[];
  selectedIndex: number;
  onSelect: (skill: SkillMetadata) => void;
  onSelectedIndexChange: (index: number) => void;
}

export function getSkillCommandQuery(value: string): string | undefined {
  if (/^\/[^\s]*$/.test(value)) return value.slice(1);
  if (/^\/skill:[^\s]*$/.test(value)) return value.slice("/skill:".length);
  return undefined;
}

export function filterSkillCommands(skills: SkillMetadata[], query: string): SkillMetadata[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const searchableQuery = normalizedQuery.startsWith("skill:")
    ? normalizedQuery.slice("skill:".length)
    : normalizedQuery;
  if (!searchableQuery) return skills;
  return skills.filter((skill) => {
    const displayName = SKILL_DISPLAY_NAMES[skill.name] ?? skill.name;
    return [skill.name, displayName, skill.description]
      .some((value) => value.toLocaleLowerCase().includes(searchableQuery));
  });
}

export function SkillCommandMenu({
  skills,
  selectedIndex,
  onSelect,
  onSelectedIndexChange,
}: SkillCommandMenuProps): ReactElement {
  return (
    <div className={styles.panel} role="menu" aria-label="Skills">
      <div className={styles.sectionLabel}>Skills</div>
      <div className={styles.skillList}>
        {skills.map((skill, index) => {
          const selected = index === selectedIndex;
          return (
            <button
              key={`${skill.name}@${skill.version}`}
              className={`${styles.skillItem} ${selected ? styles.skillItemSelected : ""}`}
              type="button"
              role="menuitem"
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => onSelectedIndexChange(index)}
              onClick={() => onSelect(skill)}
            >
              <span className={styles.skillIcon} aria-hidden="true"><MagicWand size={18} /></span>
              <span className={styles.skillContent}>
                <span className={styles.skillTitle}>{SKILL_DISPLAY_NAMES[skill.name] ?? skill.name}</span>
                <span className={styles.skillDescription}>{skill.description}</span>
              </span>
              <span className={styles.skillCommand}>/{skill.name}</span>
            </button>
          );
        })}
      </div>
      <div className={styles.hint}>↑↓ 选择 · Enter 确认 · Esc 关闭</div>
    </div>
  );
}
