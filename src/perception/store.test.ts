import { describe, expect, it } from "vitest";
import { applyObservation, SKILL_RECOMMENDATION_THRESHOLD } from "./store";
import type { PerceptionContext, PerceptionObservation, TrajectoryRecord } from "./types";

type TrajectoryMap = Record<string, TrajectoryRecord>;

function observation(
  trigger: PerceptionObservation["trigger"],
  url: string,
  title: string,
  targetName?: string,
): PerceptionObservation {
  const parsed = new URL(url);
  return {
    eventId: crypto.randomUUID(),
    observedAt: Date.now(),
    trigger,
    page: {
      snapshotId: crypto.randomUUID(),
      capturedAt: Date.now(),
      url,
      title,
      routeKey: `${parsed.host}${parsed.pathname}?${Array.from(parsed.searchParams.keys()).sort().join("&")}`,
      parameters: Array.from(parsed.searchParams.entries()).map(([name, value]) => ({ name, value, source: "url" })),
    },
    target: targetName ? { role: "link", name: targetName } : undefined,
  };
}

describe("perception demo store", () => {
  it("进入新页面后保留之前页面的参数", () => {
    let context: PerceptionContext | undefined;
    let trajectories: TrajectoryMap = {};
    ({ context, trajectories } = applyObservation(
      context,
      trajectories,
      1,
      observation("page_enter", "https://example.com/list?oppoCode=OBG001&mode=attachment", "商机列表"),
    ));
    ({ context } = applyObservation(
      context,
      trajectories,
      1,
      observation("page_enter", "https://example.com/details", "商机详情"),
    ));

    expect(context.rememberedParameters.oppoCode?.value).toBe("OBG001");
    expect(context.rememberedParameters.mode?.value).toBe("attachment");
    expect(context.previousPages.at(-1)?.title).toBe("商机列表");
  });

  it("同一动线超过三次后生成 Skill 推荐", () => {
    let context: PerceptionContext | undefined;
    let trajectories: TrajectoryMap = {};

    for (let index = 0; index <= SKILL_RECOMMENDATION_THRESHOLD; index += 1) {
      ({ context, trajectories } = applyObservation(
        context,
        trajectories,
        1,
        observation("page_enter", `https://example.com/list?oppoCode=OBG00${index}`, "商机列表"),
      ));
      ({ context, trajectories } = applyObservation(
        context,
        trajectories,
        1,
        observation("click", `https://example.com/list?oppoCode=OBG00${index}`, "商机列表", "查看详情"),
      ));
      ({ context, trajectories } = applyObservation(
        context,
        trajectories,
        1,
        observation("page_enter", `https://example.com/details?oppoCode=OBG00${index}`, "商机详情"),
      ));
    }

    const records = Object.values(trajectories);
    expect(records).toHaveLength(1);
    expect(records[0]?.count).toBe(SKILL_RECOMMENDATION_THRESHOLD + 1);
    expect(records[0]?.recommended).toBe(true);
  });
});
