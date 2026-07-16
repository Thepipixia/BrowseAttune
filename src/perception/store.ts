import type {
  ContextPage,
  PerceptionContext,
  PerceptionDemoState,
  PerceptionObservation,
  RememberedParameter,
  TrajectoryRecord,
  TrajectoryStep,
} from "./types";

const CONTEXTS_KEY = "perceptionDemoContexts";
const TRAJECTORIES_KEY = "perceptionDemoTrajectories";
export const SKILL_RECOMMENDATION_THRESHOLD = 3;

type ContextMap = Record<string, PerceptionContext>;
type TrajectoryMap = Record<string, TrajectoryRecord>;

function normalizeActionName(value: string): string {
  return value
    .toLowerCase()
    .replace(/obg\d+[a-z0-9]*/gi, "{id}")
    .replace(/\d{4,}/g, "{number}")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function toContextPage(observation: PerceptionObservation): ContextPage {
  return {
    title: observation.page.title || "未命名页面",
    url: observation.page.url,
    routeKey: observation.page.routeKey,
    visitedAt: observation.observedAt,
  };
}

function mergeParameters(
  current: Record<string, RememberedParameter>,
  observation: PerceptionObservation,
): Record<string, RememberedParameter> {
  const next = { ...current };
  for (const parameter of observation.page.parameters) {
    next[parameter.name] = {
      ...parameter,
      pageTitle: observation.page.title || "未命名页面",
      pageUrl: observation.page.url,
      observedAt: observation.observedAt,
    };
  }
  const target = observation.target;
  if (observation.trigger === "change" && target?.fieldName && target.value !== undefined) {
    next[target.fieldName] = {
      name: target.fieldName,
      value: target.value,
      source: "form",
      pageTitle: observation.page.title || "未命名页面",
      pageUrl: observation.page.url,
      observedAt: observation.observedAt,
    };
  }
  return next;
}

function createStep(observation: PerceptionObservation): TrajectoryStep | undefined {
  if (observation.trigger === "page_enter" || observation.trigger === "route_change") return undefined;
  const rawName = observation.target?.name || observation.target?.fieldName || observation.trigger;
  const name = normalizeActionName(rawName);
  return name ? { trigger: observation.trigger, name } : undefined;
}

function trajectorySignature(startRoute: string, endRoute: string, steps: TrajectoryStep[]): string {
  const actionKey = steps.map((step) => `${step.trigger}:${step.name}`).join(">");
  return `${startRoute}|${actionKey}|${endRoute}`;
}

function trajectoryLabel(start: ContextPage, endRoute: string, steps: TrajectoryStep[]): string {
  const actions = steps.map((step) => step.name).join(" → ");
  const destination = endRoute === start.routeKey ? "当前页面" : endRoute;
  return `${start.title}：${actions} → ${destination}`;
}

function finalizeTrajectory(
  context: PerceptionContext,
  endRoute: string,
  trajectories: TrajectoryMap,
  now: number,
): TrajectoryMap {
  if (!context.currentPage || context.activeSteps.length === 0) return trajectories;
  const signature = trajectorySignature(context.currentPage.routeKey, endRoute, context.activeSteps);
  const existing = trajectories[signature];
  const count = (existing?.count ?? 0) + 1;
  return {
    ...trajectories,
    [signature]: {
      signature,
      label: trajectoryLabel(context.currentPage, endRoute, context.activeSteps),
      steps: context.activeSteps,
      count,
      firstSeenAt: existing?.firstSeenAt ?? now,
      lastSeenAt: now,
      recommended: count > SKILL_RECOMMENDATION_THRESHOLD,
    },
  };
}

export function applyObservation(
  current: PerceptionContext | undefined,
  trajectories: TrajectoryMap,
  tabId: number,
  observation: PerceptionObservation,
): { context: PerceptionContext; trajectories: TrajectoryMap } {
  const base: PerceptionContext = current ?? {
    tabId,
    previousPages: [],
    rememberedParameters: {},
    activeSteps: [],
    updatedAt: observation.observedAt,
  };
  const isPageTransition = (observation.trigger === "page_enter" || observation.trigger === "route_change")
    && Boolean(base.currentPage)
    && base.currentPage?.url !== observation.page.url;
  let nextTrajectories = trajectories;
  let previousPages = base.previousPages;
  let activeSteps = base.activeSteps;

  if (isPageTransition && base.currentPage) {
    nextTrajectories = finalizeTrajectory(base, observation.page.routeKey, trajectories, observation.observedAt);
    previousPages = [...base.previousPages, base.currentPage].slice(-5);
    activeSteps = [];
  }

  const step = createStep(observation);
  if (step) activeSteps = [...activeSteps, step].slice(-12);

  if (observation.trigger === "submit") {
    const contextWithSubmit = { ...base, activeSteps, currentPage: base.currentPage ?? toContextPage(observation) };
    nextTrajectories = finalizeTrajectory(
      contextWithSubmit,
      contextWithSubmit.currentPage.routeKey,
      nextTrajectories,
      observation.observedAt,
    );
    activeSteps = [];
  }

  return {
    context: {
      tabId,
      currentPage: toContextPage(observation),
      previousPages,
      rememberedParameters: mergeParameters(base.rememberedParameters, observation),
      activeSteps,
      updatedAt: observation.observedAt,
    },
    trajectories: nextTrajectories,
  };
}

async function loadSessionContexts(): Promise<ContextMap> {
  const result = await chrome.storage.session.get(CONTEXTS_KEY);
  return (result[CONTEXTS_KEY] as ContextMap | undefined) ?? {};
}

async function loadTrajectories(): Promise<TrajectoryMap> {
  const result = await chrome.storage.local.get(TRAJECTORIES_KEY);
  return (result[TRAJECTORIES_KEY] as TrajectoryMap | undefined) ?? {};
}

function recommendationsFrom(trajectories: TrajectoryMap): TrajectoryRecord[] {
  return Object.values(trajectories)
    .filter((trajectory) => trajectory.recommended)
    .sort((left, right) => right.lastSeenAt - left.lastSeenAt)
    .slice(0, 5);
}

export async function recordObservation(tabId: number, observation: PerceptionObservation): Promise<PerceptionDemoState> {
  const [contexts, trajectories] = await Promise.all([loadSessionContexts(), loadTrajectories()]);
  const result = applyObservation(contexts[String(tabId)], trajectories, tabId, observation);
  contexts[String(tabId)] = result.context;
  await Promise.all([
    chrome.storage.session.set({ [CONTEXTS_KEY]: contexts }),
    chrome.storage.local.set({ [TRAJECTORIES_KEY]: result.trajectories }),
  ]);
  return { context: result.context, recommendations: recommendationsFrom(result.trajectories) };
}

export async function getPerceptionDemoState(tabId: number): Promise<PerceptionDemoState> {
  const [contexts, trajectories] = await Promise.all([loadSessionContexts(), loadTrajectories()]);
  return {
    context: contexts[String(tabId)],
    recommendations: recommendationsFrom(trajectories),
  };
}

export async function clearPerceptionDemoState(tabId: number): Promise<PerceptionDemoState> {
  const contexts = await loadSessionContexts();
  delete contexts[String(tabId)];
  await Promise.all([
    chrome.storage.session.set({ [CONTEXTS_KEY]: contexts }),
    chrome.storage.local.remove(TRAJECTORIES_KEY),
  ]);
  return { recommendations: [] };
}
