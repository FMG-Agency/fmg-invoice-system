export type AutomaticReloadTimings = {
  maxAgeMs: number;
  idleMs: number;
  countdownMs: number;
  postponeMs: number;
  checkEveryMs: number;
  mutationGraceMs: number;
};

export const AUTO_RELOAD_TIMINGS: Readonly<AutomaticReloadTimings> = {
  maxAgeMs: 15 * 60_000,
  idleMs: 60_000,
  countdownMs: 15_000,
  postponeMs: 5 * 60_000,
  checkEveryMs: 1_000,
  mutationGraceMs: 60_000,
};

type Options = {
  onCountdown: (seconds: number | null) => void;
  onReload: () => void;
  window?: Window;
  document?: Document;
  now?: () => number;
  timings?: Partial<AutomaticReloadTimings>;
};

const editingSurfaces = 'form,dialog[open],[role="dialog"],[aria-modal="true"],.editor-layout,[contenteditable]:not([contenteditable="false"]),[data-auto-reload-blocked="true"]';
const editableControls = 'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="hidden"]),textarea,select,[contenteditable]:not([contenteditable="false"])';

/** No data polling, session renewal, or credential handling: this only schedules a safe reload. */
export function startAutomaticReload(options: Options) {
  const hostWindow = options.window ?? (typeof window === 'undefined' ? undefined : window);
  const hostDocument = options.document ?? hostWindow?.document;
  if (!hostWindow || !hostDocument) return { postpone() {}, dispose() {} };
  const clock = options.now ?? Date.now;
  const timing = { ...AUTO_RELOAD_TIMINGS, ...options.timings };
  const startedAt = clock();
  let lastActivity = startedAt;
  let postponedUntil = 0;
  let mutationGraceUntil = 0;
  let pendingMutations = 0;
  let countdownEnd: number | null = null;
  let shownSeconds: number | null = null;
  let disposed = false;
  const dirtyTargets = new Set<Element>();
  const listeners: Array<[EventTarget, string, EventListener]> = [];
  const originalFetch = hostWindow.fetch;

  function announce(seconds: number | null) {
    if (shownSeconds === seconds) return;
    shownSeconds = seconds;
    options.onCountdown(seconds);
  }
  function cancelCountdown() { countdownEnd = null; announce(null); }
  function visible(element: Element) {
    if (!element.isConnected || !element.getClientRects().length) return false;
    const style = hostWindow!.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse';
  }
  function safeToReload(time: number) {
    if (hostDocument!.visibilityState !== 'visible' || hostWindow!.navigator.onLine === false || pendingMutations > 0 || time < mutationGraceUntil) return false;
    for (const target of dirtyTargets) if (!target.isConnected) dirtyTargets.delete(target);
    if (dirtyTargets.size) return false;
    if ([...hostDocument!.querySelectorAll(editingSurfaces)].some(visible)) return false;
    const focused = hostDocument!.activeElement;
    if (focused?.matches(editableControls) && !focused.hasAttribute('disabled') && !focused.hasAttribute('readonly')) return false;
    if ([...hostDocument!.querySelectorAll<HTMLInputElement>('input[type="file"]')].some(input => input.files && input.files.length > 0)) return false;
    if ([...hostDocument!.querySelectorAll<HTMLMediaElement>('video,audio')].some(media => !media.paused && !media.ended)) return false;
    return true;
  }
  function tick() {
    if (disposed) return;
    const time = clock();
    if (time - startedAt < timing.maxAgeMs || time - lastActivity < timing.idleMs || time < postponedUntil || !safeToReload(time)) {
      cancelCountdown();
      return;
    }
    if (countdownEnd === null) countdownEnd = time + timing.countdownMs;
    if (time >= countdownEnd) {
      // Re-read all guards at the point of navigation, including edits made during the countdown.
      if (!safeToReload(clock())) { cancelCountdown(); return; }
      dispose();
      options.onReload();
      return;
    }
    announce(Math.ceil((countdownEnd - time) / 1_000));
  }
  function activity(event: Event) {
    if (!event.isTrusted || disposed) return;
    const target = event.target as Element | null;
    // Keep the notice mounted between pointerdown/keydown and its postpone click.
    if (target?.nodeType === 1 && target.closest('[data-auto-reload-control="true"]')) return;
    lastActivity = clock();
    cancelCountdown();
  }
  function edited(event: Event) {
    if (!event.isTrusted || disposed) return;
    const target = event.target as Element | null;
    const editable = target?.nodeType === 1 ? target.closest(editableControls) : null;
    if (editable && !editable.closest('[data-auto-reload-safe-input="true"]')) dirtyTargets.add(editable);
    lastActivity = clock();
    cancelCountdown();
  }
  function listen(target: EventTarget, name: string, listener: EventListener) {
    target.addEventListener(name, listener, { capture: true, passive: true });
    listeners.push([target, name, listener]);
  }
  function environmentChanged() {
    if (disposed) return;
    cancelCountdown();
    tick();
  }
  function mutationFinished() {
    pendingMutations = Math.max(0, pendingMutations - 1);
    if (!disposed) mutationGraceUntil = clock() + timing.mutationGraceMs;
  }
  const trackedFetch: typeof hostWindow.fetch = function(input, init) {
    const requestMethod = typeof input === 'object' && input !== null && 'method' in input ? String(input.method) : 'GET';
    const mutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(init?.method ?? requestMethod).toUpperCase());
    if (disposed || !mutating) return originalFetch.call(hostWindow, input, init);
    pendingMutations += 1;
    cancelCountdown();
    try { return originalFetch.call(hostWindow, input, init).finally(mutationFinished); }
    catch (error) { mutationFinished(); throw error; }
  };
  hostWindow.fetch = trackedFetch;
  for (const name of ['pointerdown', 'keydown', 'scroll', 'touchstart']) listen(hostDocument, name, activity);
  for (const name of ['input', 'change']) listen(hostDocument, name, edited);
  listen(hostDocument, 'visibilitychange', environmentChanged);
  for (const name of ['offline', 'online', 'focus', 'pageshow']) listen(hostWindow, name, environmentChanged);
  listen(hostWindow, 'pagehide', cancelCountdown);
  const timer = hostWindow.setInterval(tick, timing.checkEveryMs);
  // Cancel promptly when a dialog/editor appears without a pointer event.
  const Observer = (hostWindow as Window & { MutationObserver: typeof MutationObserver }).MutationObserver;
  const observer = new Observer(() => {
    if (!disposed && countdownEnd !== null && !safeToReload(clock())) cancelCountdown();
  });
  observer.observe(hostDocument.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'style', 'class', 'open', 'contenteditable', 'data-auto-reload-blocked'] });

  function dispose() {
    if (disposed) return;
    disposed = true;
    hostWindow!.clearInterval(timer);
    observer.disconnect();
    for (const [target, name, listener] of listeners) target.removeEventListener(name, listener, true);
    if (hostWindow!.fetch === trackedFetch) hostWindow!.fetch = originalFetch;
    dirtyTargets.clear();
    cancelCountdown();
  }
  return {
    postpone() {
      if (disposed) return;
      postponedUntil = clock() + timing.postponeMs;
      lastActivity = clock();
      cancelCountdown();
    },
    dispose,
  };
}
