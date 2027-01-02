"use client";

import { ChevronDown, Check, Search, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { toggleFilterValue } from "../lib/filters";
import { matchesOptionSearch } from "../lib/select-search";
import styles from "./MultiSelectFilter.module.css";

export type FilterOption = { value: string; label: string; disabled?: boolean };
type Props = {
  label: string;
  value: readonly string[];
  onChange: (values: string[]) => void;
  options: readonly FilterOption[];
  allLabel?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
};

export function MultiSelectFilter({ label, value, onChange, options, allLabel = "All", ariaLabel, disabled = false, className = "" }: Props) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const focusSearchFromKey = useRef(false);
  const selection = useRef(value);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  useLayoutEffect(() => { selection.current = value; }, [value]);
  function updateSelection(next: string[]) {
    // Keep consecutive checkbox events cumulative even before the owner renders.
    selection.current = next;
    onChange(next);
  }
  const selectedLabels = value.map(item => options.find(option => option.value === item)?.label ?? item);
  const summary = value.length ? selectedLabels[0] : allLabel;
  const visible = options.filter(option => matchesOptionSearch(option.label, query));

  function searchFromKeyboard(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (disabled || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing || event.target === search.current) return;
    const fromTrigger = event.target === trigger.current;
    if (!open && !fromTrigger) return;
    const printable = event.key.length === 1 && event.key !== " ";
    const backspace = open && event.key === "Backspace";
    const arrow = fromTrigger && (event.key === "ArrowDown" || event.key === "ArrowUp");
    if (!printable && !backspace && !arrow) return;
    event.preventDefault();
    event.stopPropagation();
    focusSearchFromKey.current = true;
    if (printable) setQuery(current => (open ? current : "") + event.key);
    else if (backspace) setQuery(current => Array.from(current).slice(0, -1).join(""));
    else if (!open) setQuery("");
    setOpen(true);
    // When already open, focus also works if the query stayed unchanged.
    search.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    if (!open || disabled) {
      if (typeof node.hidePopover === "function" && node.matches(":popover-open")) node.hidePopover();
      return;
    }
    // The top layer escapes clipped cards while keeping the DOM inside its owner
    // (including the notification bell's outside-click boundary).
    if (typeof node.showPopover === "function" && !node.matches(":popover-open")) node.showPopover();
    function position() {
      const button = trigger.current;
      if (!button || !node) return;
      const rect = button.getBoundingClientRect();
      const viewport = window.visualViewport;
      const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const leftEdge = (viewport?.offsetLeft || 0) + 12;
      const topEdge = (viewport?.offsetTop || 0) + 12;
      const rightEdge = (viewport?.offsetLeft || 0) + (viewport?.width || window.innerWidth) - 12;
      const bottomEdge = (viewport?.offsetTop || 0) + (viewport?.height || window.innerHeight) - 12;
      const width = Math.min(Math.max(rect.width, 280 * zoom), rightEdge - leftEdge);
      const below = bottomEdge - rect.bottom - 6;
      const above = rect.top - topEdge - 6;
      const useAbove = below < 220 * zoom && above > below;
      const height = Math.min(420 * zoom, Math.max(80 * zoom, useAbove ? above : below), bottomEdge - topEdge);
      const rtl = getComputedStyle(button).direction === "rtl";
      node.style.width = `${width / zoom}px`;
      node.style.maxHeight = `${height / zoom}px`;
      node.style.direction = rtl ? "rtl" : "ltr";
      node.style.left = `${Math.max(leftEdge, Math.min(rtl ? rect.right - width : rect.left, rightEdge - width)) / zoom}px`;
      const panelHeight = Math.min(node.scrollHeight * zoom, height);
      node.style.top = `${Math.max(topEdge, Math.min(useAbove ? rect.top - panelHeight - 6 : rect.bottom + 6, bottomEdge - panelHeight)) / zoom}px`;
    }
    position();
    search.current?.focus();
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    }
    function keyboard(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", keyboard, true);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    const resize = new ResizeObserver(position);
    resize.observe(node);
    if (trigger.current) resize.observe(trigger.current);
    return () => {
      resize.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
      if (typeof node.hidePopover === "function" && node.matches(":popover-open")) node.hidePopover();
    };
  }, [open, disabled]);

  useLayoutEffect(() => {
    if (!open || disabled || !focusSearchFromKey.current || !search.current) return;
    focusSearchFromKey.current = false;
    search.current.focus({ preventScroll: true });
    search.current.setSelectionRange(query.length, query.length);
  }, [open, disabled, query]);

  return <div ref={root} className={`${styles.control} ${className}`} data-auto-reload-safe-input="true" onKeyDown={searchFromKeyboard}>
    <span className={styles.label}>{label}</span>
    <button ref={trigger} type="button" className={styles.trigger} disabled={disabled} aria-label={ariaLabel || label}
      aria-haspopup="dialog" aria-expanded={open && !disabled} aria-controls={id} title={value.length ? selectedLabels.join(", ") : allLabel}
      onClick={() => { setQuery(""); setOpen(current => !current); }}>
      <span className={styles.summary}>{summary}</span>{value.length > 1 && <b className={styles.count}>+{value.length - 1}</b>}<ChevronDown size={15}/>
    </button>
    <div ref={panel} id={id} role="dialog" aria-label={`${label} options`} popover="manual" hidden={!open || disabled} className={styles.panel}
      onBlur={event => { if (event.relatedTarget instanceof Node && !root.current?.contains(event.relatedTarget)) setOpen(false); }}>
      <header><div><strong>{label}</strong><small>{value.length ? `${value.length} selected` : "All values"}</small></div>
        {value.length > 0 && <button type="button" className={styles.clear} onClick={() => updateSelection([])}>Clear</button>}
        <button type="button" className={styles.close} aria-label={`Close ${label} filter`} onClick={() => {setOpen(false);trigger.current?.focus();}}><X size={15}/></button>
      </header>
      <div className={styles.search}><Search size={15}/><input ref={search} type="search" aria-label={`Search ${label}`} placeholder="Search options…" value={query} onChange={event => setQuery(event.currentTarget.value)}/></div>
      <div className={styles.options} role="group" aria-label={`${label} choices`}>
        <button type="button" className={styles.all} aria-pressed={value.length === 0} onClick={() => updateSelection([])}><span className={styles.allCheck}>{value.length === 0 && <Check size={13}/>}</span>{allLabel}</button>
        {visible.map(option => <label key={option.value} className={`${styles.option} ${value.includes(option.value) ? styles.selected : ""}`}>
          <input type="checkbox" disabled={option.disabled} checked={value.includes(option.value)} onChange={() => updateSelection(toggleFilterValue(selection.current, option.value))}/><span>{option.label}</span>
        </label>)}
        {!visible.length && <p className={styles.empty}>No matching options.</p>}
      </div>
    </div>
  </div>;
}
