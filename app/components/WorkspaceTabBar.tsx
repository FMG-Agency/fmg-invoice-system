"use client";

import { useEffect, useRef, useState, type ElementType, type KeyboardEvent } from "react";
import { Layers2, Plus, Search, X } from "lucide-react";
import "../workspace-tabs.css";

export type WorkspaceTabItem = {
  id: string;
  label: string;
  subtitle?: string;
  dirty?: boolean;
  icon?: ElementType;
};

export type WorkspaceTabChoice = { id: string; label: string; icon?: ElementType };

type Props = {
  tabs: WorkspaceTabItem[];
  activeId: string;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  choices: WorkspaceTabChoice[];
  onNew: (view: string) => void;
};

export function WorkspaceTabBar({ tabs, activeId, onSelect, onClose, choices, onNew }: Props) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState("");
  const pickerRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    const list = listRef.current;
    const selected = buttonRefs.current.get(activeId)?.parentElement;
    if (!list || !selected) return;
    // Only move the strip horizontally; switching pages must not reset their scroll.
    function revealActiveTab() {
      if (!list || !selected) return;
      const listRect = list.getBoundingClientRect();
      const selectedRect = selected.getBoundingClientRect();
      if (selectedRect.left < listRect.left) list.scrollLeft -= listRect.left - selectedRect.left;
      else if (selectedRect.right > listRect.right) list.scrollLeft += selectedRect.right - listRect.right;
    }
    revealActiveTab();
    const resize = new ResizeObserver(revealActiveTab);
    resize.observe(list);
    return () => resize.disconnect();
  }, [activeId, tabs.length]);

  useEffect(() => {
    if (!pickerOpen) return;
    searchRef.current?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !pickerRef.current?.contains(event.target)) setPickerOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setPickerOpen(false);
      addRef.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [pickerOpen]);

  function select(id: string) {
    setPickerOpen(false);
    onSelect(id);
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else if (event.key === "Delete") {
      event.preventDefault();
      onClose(tabs[index].id);
      return;
    } else return;
    event.preventDefault();
    select(tabs[next].id);
    buttonRefs.current.get(tabs[next].id)?.focus();
  }

  const filteredChoices = choices.filter(choice => choice.label.toLowerCase().includes(query.trim().toLowerCase()));

  return <div className="workspace-tabs" aria-label="Open workspace pages">
    <span className="workspace-tabs-mark" title={`${tabs.length} open ${tabs.length === 1 ? "page" : "pages"}`}><Layers2 size={16} aria-hidden="true" /><span className="sr-only">{tabs.length} open pages</span></span>
    <div className="workspace-tabs-list" ref={listRef} role="tablist" aria-label="Workspace tabs" aria-orientation="horizontal">
      {tabs.map((tab, index) => {
        const Icon = tab.icon;
        const selected = tab.id === activeId;
        const detail = [tab.label, tab.subtitle, tab.dirty ? "Unsaved changes" : ""].filter(Boolean).join(" · ");
        return <div key={tab.id} className={`workspace-tab${selected ? " is-active" : ""}${tab.dirty ? " is-dirty" : ""}`} role="presentation">
          <button type="button" className="workspace-tab-select" id={`workspace-tab-${tab.id}`} role="tab" aria-selected={selected} aria-controls={`workspace-panel-${tab.id}`} aria-label={detail} title={detail} tabIndex={selected ? 0 : -1}
            ref={node => { if (node) buttonRefs.current.set(tab.id, node); else buttonRefs.current.delete(tab.id); }}
            onClick={() => select(tab.id)} onKeyDown={event => navigate(event, index)}
            onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onClose(tab.id); } }}>
            {Icon && <Icon size={15} aria-hidden="true" />}
            <span className="workspace-tab-copy"><strong>{tab.label}</strong>{tab.subtitle && <small>{tab.subtitle}</small>}</span>
            {tab.dirty && <span className="workspace-tab-dirty" aria-hidden="true" />}
          </button>
          <button type="button" className="workspace-tab-close" aria-label={`Close ${tab.label}`} title={`Close ${tab.label}${tab.dirty ? " · unsaved changes" : ""}`} onClick={() => onClose(tab.id)}><X size={14} aria-hidden="true" /></button>
        </div>;
      })}
    </div>
    <div className="workspace-tabs-add-wrap" ref={pickerRef}>
      <button type="button" className="workspace-tabs-add" ref={addRef} aria-label="Open a new tab" title="Open a new tab" aria-expanded={pickerOpen} aria-controls="workspace-tab-picker" aria-haspopup="dialog" onClick={() => { setQuery(""); setPickerOpen(open => !open); }}><Plus size={19} aria-hidden="true" /></button>
      {pickerOpen && <div className="workspace-tab-picker" id="workspace-tab-picker" role="dialog" aria-label="Open a new tab">
        <header><div><strong>Open a new tab</strong><span>Keep your other pages right where you left them.</span></div><button type="button" aria-label="Close page picker" onClick={() => { setPickerOpen(false); addRef.current?.focus(); }}><X size={17} /></button></header>
        <label className="workspace-tab-picker-search"><Search size={16} aria-hidden="true" /><input ref={searchRef} data-auto-reload-safe-input="true" aria-label="Find a page" value={query} onChange={event => setQuery(event.target.value)} placeholder="Find a page…" /></label>
        <div className="workspace-tab-picker-options">
          {filteredChoices.map(choice => { const Icon = choice.icon; return <button key={choice.id} type="button" onClick={() => { setPickerOpen(false); setQuery(""); onNew(choice.id); }}><span>{Icon ? <Icon size={17} aria-hidden="true" /> : <Layers2 size={17} aria-hidden="true" />}</span><strong>{choice.label}</strong><Plus size={14} aria-hidden="true" /></button>; })}
          {!filteredChoices.length && <p>No matching pages.</p>}
        </div>
      </div>}
    </div>
  </div>;
}
