export type ObservationTrigger = "page_enter" | "route_change" | "click" | "change" | "submit";

export interface PageParameter {
  name: string;
  value: string;
  source: "url" | "form";
}

export interface CanonicalPageSnapshot {
  snapshotId: string;
  capturedAt: number;
  url: string;
  title: string;
  routeKey: string;
  parameters: PageParameter[];
}

export interface RawInteractionTarget {
  role: string;
  name: string;
  fieldName?: string;
  value?: string;
}

export interface PerceptionObservation {
  eventId: string;
  observedAt: number;
  trigger: ObservationTrigger;
  page: CanonicalPageSnapshot;
  target?: RawInteractionTarget;
}

export interface RememberedParameter extends PageParameter {
  pageTitle: string;
  pageUrl: string;
  observedAt: number;
}

export interface ContextPage {
  title: string;
  url: string;
  routeKey: string;
  visitedAt: number;
}

export interface TrajectoryStep {
  trigger: Exclude<ObservationTrigger, "page_enter" | "route_change">;
  name: string;
}

export interface PerceptionContext {
  tabId: number;
  currentPage?: ContextPage;
  previousPages: ContextPage[];
  rememberedParameters: Record<string, RememberedParameter>;
  activeSteps: TrajectoryStep[];
  updatedAt: number;
}

export interface TrajectoryRecord {
  signature: string;
  label: string;
  steps: TrajectoryStep[];
  count: number;
  firstSeenAt: number;
  lastSeenAt: number;
  recommended: boolean;
}

export interface PerceptionDemoState {
  context?: PerceptionContext;
  recommendations: TrajectoryRecord[];
}

export type PerceptionMessage =
  | { type: "perception:observe"; observation: PerceptionObservation }
  | { type: "perception:get_state"; tabId: number }
  | { type: "perception:bootstrap"; tabId: number }
  | { type: "perception:clear"; tabId: number };

export type PerceptionRuntimeEvent = {
  type: "perception:state_updated";
  tabId: number;
  state: PerceptionDemoState;
};
