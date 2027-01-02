"use client";

import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from "react";

const WorkspaceActive = createContext(true);
const captureEvent = "fmg:workspace-capture-scroll";

/** Call immediately before changing the active tab, while its layout is intact. */
export function captureWorkspaceScroll() {
  window.dispatchEvent(new Event(captureEvent));
}

/** Global listeners in a page can ignore input intended for another open page. */
export function useWorkspaceActive() {
  return useContext(WorkspaceActive);
}

const editingSurface = 'form,.editor-layout,[role="dialog"],dialog,[contenteditable]:not([contenteditable="false"])';
const editableControl = 'input,textarea,select,[contenteditable]:not([contenteditable="false"])';

export function WorkspacePane({ id, active, onDirtyChange, children }: {
  id: string;
  active: boolean;
  onDirtyChange: (id: string, dirty: boolean) => void;
  children: ReactNode;
}) {
  const pane = useRef<HTMLElement>(null);
  const activeRef = useRef(active);
  const onDirtyRef = useRef(onDirtyChange);
  const scroll = useRef({ x: 0, y: 0 });
  const restoringScroll = useRef(false);
  const suspendedDialogs = useRef(new Set<HTMLDialogElement>());
  const dirtyControls = useRef(new Set<Element>());
  const dirty = useRef(false);
  useLayoutEffect(() => {
    activeRef.current = active;
    onDirtyRef.current = onDirtyChange;
  }, [active, onDirtyChange]);

  useLayoutEffect(() => {
    const node = pane.current;
    if (!node) return;
    let dirtyReportTimer: number | null = null;
    function reportDirty() {
      for (const control of dirtyControls.current) {
        if (!control.isConnected || !node!.contains(control)) dirtyControls.current.delete(control);
      }
      const next = dirtyControls.current.size > 0;
      if (next === dirty.current) return;
      dirty.current = next;
      onDirtyRef.current(id, next);
    }
    function scheduleDirtyReport() {
      if (dirtyReportTimer !== null) return;
      // A select emits native input before React's change handler. Updating the
      // parent during capture can restore its old controlled value before that
      // handler runs. Report after the complete input/change event sequence.
      dirtyReportTimer = window.setTimeout(() => {
        dirtyReportTimer = null;
        reportDirty();
      }, 0);
    }
    function edited(event: Event) {
      const target = event.target instanceof Element ? event.target.closest(editableControl) : null;
      if (!target || target.closest('[data-auto-reload-safe-input="true"]') || !target.closest(editingSurface)) return;
      dirtyControls.current.add(target);
      scheduleDirtyReport();
    }
    function suspendDialogs() {
      for (const dialog of node!.querySelectorAll<HTMLDialogElement>("dialog[open]")) {
        suspendedDialogs.current.add(dialog);
        // close() does not dispatch cancel, so the owner's React draft remains intact.
        dialog.close();
      }
    }
    function capture() {
      if (!activeRef.current || restoringScroll.current) return;
      scroll.current = { x: window.scrollX, y: window.scrollY };
    }
    function scrollChanged() {
      if (activeRef.current && !restoringScroll.current) scroll.current = { x: window.scrollX, y: window.scrollY };
    }
    const observer = new MutationObserver(() => {
      scheduleDirtyReport();
      if (!activeRef.current) suspendDialogs();
    });
    observer.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
    node.addEventListener("input", edited, true);
    node.addEventListener("change", edited, true);
    window.addEventListener("scroll", scrollChanged, { passive: true });
    window.addEventListener(captureEvent, capture);
    return () => {
      observer.disconnect();
      if (dirtyReportTimer !== null) window.clearTimeout(dirtyReportTimer);
      node.removeEventListener("input", edited, true);
      node.removeEventListener("change", edited, true);
      window.removeEventListener("scroll", scrollChanged);
      window.removeEventListener(captureEvent, capture);
    };
  }, [id]);

  useLayoutEffect(() => {
    const node = pane.current;
    if (!node) return;
    if (!active) {
      for (const dialog of node.querySelectorAll<HTMLDialogElement>("dialog[open]")) {
        suspendedDialogs.current.add(dialog);
        dialog.close();
      }
      return;
    }
    // Opening a modal may focus an input and move the page: restore scroll afterwards.
    for (const dialog of suspendedDialogs.current) {
      if (dialog.isConnected && node.contains(dialog) && !dialog.open) dialog.showModal();
    }
    suspendedDialogs.current.clear();
    const position = { ...scroll.current };
    restoringScroll.current = true;
    const restore = () => window.scrollTo({ left: position.x, top: position.y, behavior: "instant" });
    restore();
    // The browser can clamp/anchor the document while hidden panes change height.
    // Restore once layout has settled and ignore those synthetic scroll events.
    const frame = window.requestAnimationFrame(() => {
      restore();
      restoringScroll.current = false;
    });
    return () => { window.cancelAnimationFrame(frame); restoringScroll.current = false; };
  }, [active]);

  return <WorkspaceActive.Provider value={active}>
    <section ref={pane} id={`workspace-panel-${id}`} data-workspace-pane={id}
      className="workspace-pane" role="tabpanel" aria-labelledby={`workspace-tab-${id}`}
      hidden={!active} inert={!active} style={!active ? { display: "none" } : undefined}>
      {children}
    </section>
  </WorkspaceActive.Provider>;
}
