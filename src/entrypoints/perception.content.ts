import type {
  CanonicalPageSnapshot,
  ObservationTrigger,
  PageParameter,
  PerceptionMessage,
  PerceptionObservation,
  RawInteractionTarget,
} from "../perception/types";

const MAX_PARAMETERS = 30;
const MAX_VALUE_LENGTH = 160;
const SENSITIVE_NAME_PATTERN = /(password|passwd|token|secret|cookie|authorization|credit|card|cvv)/i;

function compact(value: string | null | undefined, maxLength = MAX_VALUE_LENGTH): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function safeValue(name: string, value: string): string {
  return SENSITIVE_NAME_PATTERN.test(name) ? "（已隐藏）" : compact(value);
}

function routeKey(url: URL): string {
  const queryKeys = Array.from(new Set(url.searchParams.keys())).sort();
  return `${url.host}${url.pathname}${queryKeys.length ? `?${queryKeys.join("&")}` : ""}`;
}

function getControlName(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): string {
  const labels = Array.from(element.labels ?? []).map((label) => compact(label.textContent)).filter(Boolean);
  return compact(
    labels.join(" ")
    || element.getAttribute("aria-label")
    || element.getAttribute("placeholder")
    || element.name
    || element.id,
  );
}

function collectParameters(): PageParameter[] {
  const url = new URL(window.location.href);
  const parameters: PageParameter[] = [];
  url.searchParams.forEach((value, name) => {
    parameters.push({ name, value: safeValue(name, value), source: "url" });
  });
  const controls = Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    "input:not([type='hidden']):not([type='password']), textarea, select",
  ));
  for (const control of controls) {
    if (parameters.length >= MAX_PARAMETERS) break;
    const name = getControlName(control);
    if (!name) continue;
    const value = control instanceof HTMLSelectElement
      ? compact(control.selectedOptions[0]?.textContent || control.value)
      : safeValue(name, control.value);
    if (!value) continue;
    parameters.push({ name, value, source: "form" });
  }
  return parameters.slice(0, MAX_PARAMETERS);
}

function capturePage(): CanonicalPageSnapshot {
  const url = new URL(window.location.href);
  return {
    snapshotId: crypto.randomUUID(),
    capturedAt: Date.now(),
    url: url.href,
    title: document.title,
    routeKey: routeKey(url),
    parameters: collectParameters(),
  };
}

function accessibleName(element: HTMLElement): string {
  const control = element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const labels = "labels" in control
    ? Array.from(control.labels ?? []).map((label) => compact(label.textContent)).filter(Boolean).join(" ")
    : "";
  const ownName = element.getAttribute("aria-label")
    || element.getAttribute("title")
    || element.getAttribute("placeholder")
    || labels
    || element.innerText
    || element.textContent;
  return compact(ownName, 100);
}

function captureTarget(rawTarget: EventTarget | null, includeValue = false): RawInteractionTarget | undefined {
  const element = rawTarget instanceof HTMLElement ? rawTarget : undefined;
  if (!element) return undefined;
  const control = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
    ? element
    : undefined;
  const fieldName = control ? getControlName(control) : undefined;
  const value = includeValue && control
    ? safeValue(fieldName || control.name || control.id, control.value)
    : undefined;
  return {
    role: element.getAttribute("role") || element.tagName.toLowerCase(),
    name: accessibleName(element),
    fieldName: fieldName || undefined,
    value,
  };
}

function sendObservation(trigger: ObservationTrigger, target?: RawInteractionTarget): void {
  const observation: PerceptionObservation = {
    eventId: crypto.randomUUID(),
    observedAt: Date.now(),
    trigger,
    page: capturePage(),
    target,
  };
  const message: PerceptionMessage = { type: "perception:observe", observation };
  void chrome.runtime.sendMessage(message).catch(() => undefined);
}

export default defineContentScript({
  matches: ["http://*/*", "https://*/*"],
  runAt: "document_idle",
  main(ctx) {
    sendObservation("page_enter");

    ctx.addEventListener(document, "click", (event) => {
      sendObservation("click", captureTarget(event.target));
    }, { capture: true });

    ctx.addEventListener(document, "change", (event) => {
      sendObservation("change", captureTarget(event.target, true));
    }, { capture: true });

    ctx.addEventListener(document, "submit", (event) => {
      sendObservation("submit", captureTarget(event.target));
    }, { capture: true });

    let lastUrl = window.location.href;
    ctx.setInterval(() => {
      if (window.location.href === lastUrl) return;
      lastUrl = window.location.href;
      ctx.setTimeout(() => sendObservation("route_change"), 300);
    }, 500);
  },
});
