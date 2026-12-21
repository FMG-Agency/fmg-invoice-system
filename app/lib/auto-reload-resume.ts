export const AUTO_RELOAD_EVENT = "fmg:auto-reload";
const VIEW_KEY = "fmg:auto-reload-view";
const RESUME_MAX_AGE_MS = 5 * 60_000;

// Only the current section is retained, never credentials or form contents.
export function saveReloadView(storage: Pick<Storage, "setItem">, username: string, view: string, now = Date.now()) {
  try { storage.setItem(VIEW_KEY, JSON.stringify({ username, view, at: now })); } catch { /* Storage may be disabled. Reload still works. */ }
}

export function takeReloadView(storage: Pick<Storage, "getItem" | "removeItem">, username: string, allowedViews: readonly string[], now = Date.now()): string | null {
  try {
    const raw = storage.getItem(VIEW_KEY);
    storage.removeItem(VIEW_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || !("username" in value) || !("view" in value) || !("at" in value)) return null;
    return value.username === username && typeof value.view === "string" && allowedViews.includes(value.view)
      && typeof value.at === "number" && value.at <= now && now - value.at < RESUME_MAX_AGE_MS ? value.view : null;
  } catch { return null; }
}
