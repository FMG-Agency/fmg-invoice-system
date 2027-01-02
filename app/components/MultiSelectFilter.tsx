"use client";

import { ChevronDown, Check, Search, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { toggleFilterValue } from "../lib/filters";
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
  const visible = options.filter(option => option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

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
      const width = Math.min(Math.max(rect.width, 280), window.innerWidth - 24);
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const useAbove = below < 220 && above > below;
      const height = Math.min(420, Math.max(80, (useAbove ? above : below) - 6), window.innerHeight - 24);
      const rtl = getComputedStyle(button).direction === "rtl";
      node.style.width = `${width}px`;
      node.style.maxHeight = `${height}px`;
      node.style.left = `${Math.max(12, Math.min(rtl ? rect.right - width : rect.left, window.innerWidth - width - 12))}px`;
      node.style.top = `${useAbove ? Math.max(12, rect.top - Math.min(node.scrollHeight, height) - 6) : rect.bottom + 6}px`;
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
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      if (typeof node.hidePopover === "function" && node.matches(":popover-open")) node.hidePopover();
    };
  }, [open, disabled]);

  return <div ref={root} className={`${styles.control} ${className}`} data-auto-reload-safe-input="true">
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
