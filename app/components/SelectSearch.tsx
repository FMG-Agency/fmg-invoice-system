"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Search, X } from "lucide-react";
import { matchesOptionSearch } from "../lib/select-search";
import styles from "./SelectSearch.module.css";

type Choice = { index: number; value: string; label: string; group: string; disabled: boolean };
type Session = { select: HTMLSelectElement; host: HTMLDivElement; label: string };

function choicesFor(select: HTMLSelectElement): Choice[] {
  return Array.from(select.options).flatMap((option, index) => {
    const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
    if (option.hidden || group?.hidden) return [];
    return [{ index, value: option.value, label: option.label, group: group?.label || "", disabled: option.disabled || Boolean(group?.disabled) }];
  });
}

function selectLabel(select: HTMLSelectElement): string {
  const labelledBy = select.getAttribute("aria-labelledby")?.split(/\s+/).map(id => document.getElementById(id)?.textContent || "").join(" ").trim();
  if (select.getAttribute("aria-label") || labelledBy) return select.getAttribute("aria-label") || labelledBy!;
  const label = select.labels?.[0];
  if (label) {
    const copy = label.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("select,input,button,textarea,[data-select-search-host]").forEach(node => node.remove());
    if (copy.textContent?.trim()) return copy.textContent.trim();
  }
  return select.title || select.name || "Options";
}

/** Enhance the existing controls, preserving their form values, React handlers and access rules. */
export function SelectSearch() {
  const id = useId();
  const [session, setSession] = useState<Session | null>(null);
  const active = useRef<Session | null>(null);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(-1);
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const visible = choices.filter(option => matchesOptionSearch(option.label, query));
  const enabled = visible.filter(option => !option.disabled);

  function close(restoreFocus = false) {
    const current = active.current;
    active.current = null;
    setSession(null);
    if (restoreFocus && current?.select.isConnected) current.select.focus({ preventScroll: true });
  }

  function choose(index: number) {
    const select = active.current?.select;
    const option = select?.options[index];
    const expected = choices.find(choice => choice.index === index);
    if (!select || select.matches(":disabled") || !option || !expected || option.value !== expected.value || option.disabled || option.hidden || option.parentElement?.matches("optgroup:disabled,optgroup[hidden]")) return;
    const changed = select.selectedIndex !== index;
    // Dispatch on the original control, after setting the value and before any
    // owner rerender. This also retains normal form and workspace dirty tracking.
    close(true);
    if (changed) {
      select.selectedIndex = index;
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  useEffect(() => {
    function eligible(target: EventTarget | null) {
      return target instanceof HTMLSelectElement && !target.multiple && target.size <= 1
        && !target.matches(":disabled") && !target.closest('[inert],[hidden],[data-native-select="true"]') ? target : null;
    }
    function open(select: HTMLSelectElement, initial = "") {
      if (!select.parentElement) return;
      if (active.current?.select === select) return;
      const host = document.createElement("div");
      host.dataset.selectSearchHost = "true";
      // Inside the owner: works in native modal dialogs and outside-click boundaries.
      host.style.display = "contents";
      select.parentElement.appendChild(host);
      const next = { select, host, label: selectLabel(select) };
      const options = choicesFor(select);
      active.current = next;
      setChoices(options);
      setQuery(initial);
      setHighlight(initial ? options.find(option => !option.disabled && matchesOptionSearch(option.label, initial))?.index ?? -1 : select.selectedIndex);
      setSession(next);
    }
    function pointer(event: PointerEvent) {
      const select = eligible(event.target);
      if (!select || event.button !== 0) return;
      event.preventDefault();
      if (active.current?.select === select) close(true);
      else open(select);
    }
    function click(event: MouseEvent) {
      const select = eligible(event.target);
      if (!select) return;
      event.preventDefault();
      // Pointer opening is handled before the browser's native popup. A synthetic
      // click still opens it for assistive technology and associated labels.
      if (event.detail === 0 && active.current?.select !== select) open(select);
    }
    function keyboard(event: KeyboardEvent) {
      const select = eligible(event.target);
      if (!select || event.isComposing || event.ctrlKey || event.metaKey || event.altKey && event.key !== "ArrowDown") return;
      if (event.key.length === 1 || ["Enter", "ArrowDown", "ArrowUp", "F4"].includes(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        open(select, event.key.length === 1 && event.key !== " " ? event.key : "");
      }
    }
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("click", click, true);
    document.addEventListener("keydown", keyboard, true);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("keydown", keyboard, true);
    };
  }, []);

  useLayoutEffect(() => {
    if (!session || !panel.current) return;
    const { select, host } = session;
    const node = panel.current;
    if (!select.isConnected || !host.isConnected || select.matches(":disabled")) {
      queueMicrotask(() => { if (active.current === session) close(); });
      return () => host.remove();
    }
    // Legacy Worker ambient types override Element.remove; this is a browser DOM element.
    const anchor = select as unknown as HTMLElement;
    const previous = new Map(["aria-expanded", "aria-controls"].map(name => [name, select.getAttribute(name)]));
    select.setAttribute("aria-expanded", "true");
    select.setAttribute("aria-controls", `${id}-list`);
    function position() {
      if (active.current !== session) return;
      if (!select.isConnected || select.matches(":disabled") || select.closest("[hidden],[inert]") || !select.getClientRects().length) { close(); return; }
      const rect = select.getBoundingClientRect();
      const viewport = window.visualViewport;
      const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const leftEdge = (viewport?.offsetLeft || 0) + 8;
      const topEdge = (viewport?.offsetTop || 0) + 8;
      const rightEdge = (viewport?.offsetLeft || 0) + (viewport?.width || window.innerWidth) - 8;
      const bottomEdge = (viewport?.offsetTop || 0) + (viewport?.height || window.innerHeight) - 8;
      const width = Math.min(Math.max(rect.width, 280 * zoom), rightEdge - leftEdge);
      const below = bottomEdge - rect.bottom - 6;
      const above = rect.top - topEdge - 6;
      const aboveSelect = below < 220 * zoom && above > below;
      const height = Math.min(390 * zoom, Math.max(100 * zoom, aboveSelect ? above : below), bottomEdge - topEdge);
      node.style.width = `${width / zoom}px`;
      node.style.maxHeight = `${height / zoom}px`;
      node.style.direction = getComputedStyle(anchor).direction;
      const left = node.style.direction === "rtl" ? rect.right - width : rect.left;
      node.style.left = `${Math.max(leftEdge, Math.min(left, rightEdge - width)) / zoom}px`;
      const panelHeight = Math.min(node.scrollHeight * zoom, height);
      node.style.top = `${Math.max(topEdge, Math.min(aboveSelect ? rect.top - panelHeight - 6 : rect.bottom + 6, bottomEdge - panelHeight)) / zoom}px`;
    }
    if (typeof node.showPopover === "function") node.showPopover();
    position();
    input.current?.focus({ preventScroll: true });
    function outside(event: PointerEvent) {
      if (active.current !== session) return;
      if (event.target instanceof Node && event.target !== select && !host.contains(event.target)) close();
    }
    function focusChanged(event: FocusEvent) {
      if (active.current !== session) return;
      if (event.target instanceof Node && event.target !== select && !host.contains(event.target)) close();
    }
    function keys(event: KeyboardEvent) {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
    }
    const observer = new MutationObserver(() => { setChoices(choicesFor(select)); position(); });
    observer.observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["disabled", "hidden", "label", "value", "selected"] });
    // Workspace tabs hide their pane without unmounting it.
    const ownerObserver = new MutationObserver(position);
    for (let owner: HTMLElement | null = select.parentElement; owner; owner = owner.parentElement) ownerObserver.observe(owner, { attributes: true, attributeFilter: ["hidden", "inert", "open"] });
    const resize = new ResizeObserver(position);
    resize.observe(anchor);
    resize.observe(node);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", focusChanged, true);
    window.addEventListener("keydown", keys, true);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    window.visualViewport?.addEventListener("resize", position);
    return () => {
      observer.disconnect(); ownerObserver.disconnect(); resize.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", focusChanged, true);
      window.removeEventListener("keydown", keys, true);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      window.visualViewport?.removeEventListener("resize", position);
      if (typeof node.hidePopover === "function" && node.matches(":popover-open")) node.hidePopover();
      previous.forEach((value, name) => value === null ? select.removeAttribute(name) : select.setAttribute(name, value));
      host.remove();
    };
  }, [session, id]);

  useLayoutEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-option-index="${highlight}"]`)?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  if (!session) return null;
  const currentHighlight = enabled.some(option => option.index === highlight) ? highlight : enabled[0]?.index ?? -1;
  return createPortal(<div ref={panel} className={styles.panel} popover="manual" role="dialog" aria-label={`${session.label} options`} data-auto-reload-safe-input="true"
    onClick={event => { event.preventDefault(); event.stopPropagation(); }}>
    <div className={styles.heading}><strong>{session.label}</strong><button type="button" aria-label="Close options" onClick={() => close(true)}><X size={15}/></button></div>
    <div className={styles.search}><Search size={16}/><input ref={input} type="search" role="combobox" autoComplete="off" spellCheck={false}
      aria-label={`Search ${session.label}`} aria-expanded="true" aria-autocomplete="list" aria-controls={`${id}-list`} aria-activedescendant={currentHighlight >= 0 ? `${id}-option-${currentHighlight}` : undefined}
      placeholder="Type to search…" value={query} onChange={event => { const next = event.currentTarget.value; setQuery(next); setHighlight(choices.find(option => !option.disabled && matchesOptionSearch(option.label, next))?.index ?? -1); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          if (["Home", "End"].includes(event.key) && !event.ctrlKey) return;
          event.preventDefault(); event.stopPropagation();
          const index = enabled.findIndex(option => option.index === currentHighlight);
          const next = event.key === "Home" ? 0 : event.key === "End" ? enabled.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length;
          setHighlight(enabled[next]?.index ?? -1);
        } else if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); choose(currentHighlight); }
        else if (event.key === "Tab") { close(true); }
      }}/>{query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(""); setHighlight(session.select.selectedIndex); input.current?.focus(); }}><X size={14}/></button>}</div>
    <div ref={list} id={`${id}-list`} role="listbox" aria-label={session.label} className={styles.list}>
      {visible.map(option => <div key={option.index}>
        {option.group && (option.index === visible[0]?.index || visible[visible.indexOf(option) - 1]?.group !== option.group) && <div className={styles.group}>{option.group}</div>}
        <button type="button" role="option" id={`${id}-option-${option.index}`} data-option-index={option.index} tabIndex={-1}
          aria-selected={session.select.selectedIndex === option.index} disabled={option.disabled} className={`${styles.option} ${currentHighlight === option.index ? styles.highlight : ""}`}
          onMouseDown={event => event.preventDefault()} onMouseMove={() => { if (!option.disabled) setHighlight(option.index); }} onClick={() => choose(option.index)}>
          <span>{option.label || "—"}</span>{session.select.selectedIndex === option.index && <Check size={15}/>}</button>
      </div>)}
      {!visible.length && <p className={styles.empty} role="status">No matching options.</p>}
    </div>
    <div className={styles.hint} aria-live="polite">{visible.length} {visible.length === 1 ? "option" : "options"} · ↑ ↓ to move · Enter to select</div>
  </div>, session.host);
}
