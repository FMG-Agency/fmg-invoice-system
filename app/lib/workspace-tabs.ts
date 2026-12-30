import type { CompanyKey, DocumentRecord } from "../types";

export type WorkspaceView = "crew-ledger" | "finance-home" | "client-ledger" | "treasury" | "manual-requests" | "trash" | "home" | "dashboard" | "tasks" | "standard-tasks" | "invoice" | "quotation" | "media-guide" | "work-order" | "production-directory" | "clients" | "client-portal-admin" | "employees" | "attendance" | "requests" | "categories" | "data" | "settings" | "users";
export type WorkspaceTab = { id: string; view: WorkspaceView; companyKey: CompanyKey; editing: DocumentRecord | null; orderId: number | null; crewId?:number|null; generation: number };
export type WorkspaceTabs = { tabs: WorkspaceTab[]; activeId: string; history: string[] };

export function initialWorkspaceTabs(): WorkspaceTabs {
  return { tabs: [{ id: "home", view: "home", companyKey: "fmg", editing: null, orderId: null, generation: 0 }], activeId: "home", history: [] };
}

export function selectWorkspaceTab(state: WorkspaceTabs, id: string, remember = true): WorkspaceTabs {
  if (id === state.activeId || !state.tabs.some(tab => tab.id === id)) return state;
  return { ...state, activeId: id, history: remember ? [...state.history.slice(-49), state.activeId] : state.history };
}

export function openWorkspaceTab(state: WorkspaceTabs, candidate: WorkspaceTab, forceNew = false): WorkspaceTabs {
  // Saved documents have a single editor; opening them again must not replace an unsaved draft.
  const existing = state.tabs.find(tab => tab.view === candidate.view && (
    candidate.editing ? tab.editing?.id === candidate.editing.id
      : !forceNew && !tab.editing && tab.orderId === candidate.orderId && (tab.crewId??null)===(candidate.crewId??null) &&
        (!['invoice', 'quotation'].includes(candidate.view) || tab.companyKey === candidate.companyKey)
  ));
  return existing ? selectWorkspaceTab(state, existing.id)
    : { tabs: [...state.tabs, candidate], activeId: candidate.id, history: [...state.history.slice(-49), state.activeId] };
}

export function closeWorkspaceTab(state: WorkspaceTabs, id: string): WorkspaceTabs {
  const index = state.tabs.findIndex(tab => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter(tab => tab.id !== id);
  if (!tabs.length) return initialWorkspaceTabs();
  const history = state.history.filter(item => item !== id && tabs.some(tab => tab.id === item));
  const activeId = state.activeId === id ? history.at(-1) ?? tabs[Math.min(index, tabs.length - 1)].id : state.activeId;
  return { tabs, activeId, history: history.filter(item => item !== activeId) };
}

export function backWorkspaceTab(state: WorkspaceTabs): WorkspaceTabs {
  const index = state.history.findLastIndex(id => id !== state.activeId && state.tabs.some(tab => tab.id === id));
  return index < 0 ? state : { ...state, activeId: state.history[index], history: state.history.slice(0, index) };
}

export function restrictWorkspaceTabs(state: WorkspaceTabs, allowed: WorkspaceView[]): WorkspaceTabs {
  const tabs = state.tabs.filter(tab => allowed.includes(tab.view));
  if (!tabs.length) return initialWorkspaceTabs();
  return { tabs, activeId: tabs.some(tab => tab.id === state.activeId) ? state.activeId : tabs[0].id, history: state.history.filter(id => tabs.some(tab => tab.id === id)) };
}
