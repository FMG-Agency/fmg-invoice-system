"use client";

import { Clock3, LoaderCircle, Pencil, Plus, RotateCcw, Save, ShieldCheck, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { emptyTaskTiming, taskDeadlineFromDuration, type TaskTiming, type TaskTimingPreset } from "../lib/task-timing";
import styles from "./TaskTimingFields.module.css";

type TimingValue = { startAt: string; deadlineAt: string; timing: TaskTiming };
type PresetsResponse = { presets: TaskTimingPreset[]; canManage: boolean; error?: string };
type PresetEditor = { id: number | null; name: string; hours: string; minutes: string };

function durationLabel(value: number) {
  const hours = Math.floor(value / 60);
  const minutes = value % 60;
  return [hours ? `${hours} ${hours === 1 ? "hour" : "hours"}` : "", minutes ? `${minutes} min` : ""].filter(Boolean).join(" ");
}

export function TaskTimingFields({ startAt, deadlineAt, timing, onChange, onBusyChange, disabled = false, existingPreset = false }: TimingValue & {
  onChange: (value: TimingValue) => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
  existingPreset?: boolean;
}) {
  const fieldId = useId();
  const [presets, setPresets] = useState<TaskTimingPreset[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [editor, setEditor] = useState<PresetEditor | null>(null);
  const [editorError, setEditorError] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);
  const [savedMessage, setSavedMessage] = useState("");
  const onBusyChangeRef = useRef(onBusyChange);
  const editingPreset = editor !== null;
  const busy = disabled || savingPreset;
  const permissionsReady = !loading && !loadError;
  const canManageTiming = Boolean(permissionsReady && canManage);
  const existingTimingLocked = existingPreset && !canManageTiming;
  const hasPreset = timing.presetId !== null;
  const canChangeStart = !existingTimingLocked && (!hasPreset || Boolean(permissionsReady));
  const canChangeDeadline = !existingTimingLocked && (!hasPreset || canManageTiming);
  const canSelectPreset = !busy && Boolean(permissionsReady) && !existingTimingLocked;
  const selectedPreset = presets.find(preset => preset.id === timing.presetId);
  const hasDuration = Boolean(timing.presetId && timing.durationMinutes && timing.durationMinutes > 0);
  const automatic = timing.mode === "duration" && hasDuration;
  const calculationError = automatic && startAt && !taskDeadlineFromDuration(startAt, timing.durationMinutes!)
    ? `This start time cannot produce an exact automatic deadline in Cairo. ${canManageTiming ? "Choose another start time or set the deadline manually." : existingTimingLocked ? "Ask an Admin or Sub Admin to review this task's timing." : "Choose another start time or select Manual deadline."}`
    : "";
  const defaultChanged = Boolean(selectedPreset && hasDuration && (selectedPreset.durationMinutes !== timing.durationMinutes || selectedPreset.name !== timing.presetName));

  useEffect(() => {
    onBusyChangeRef.current = onBusyChange;
    onBusyChange?.(editingPreset || savingPreset);
  }, [editingPreset, savingPreset, onBusyChange]);

  useEffect(() => () => { onBusyChangeRef.current?.(false); }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    setCanManage(false);
    void fetch("/api/task-presets", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const result = await response.json() as PresetsResponse;
        if (!response.ok || !Array.isArray(result.presets)) throw new Error(result.error || "Could not load saved task timings.");
        if (controller.signal.aborted) return;
        setPresets(result.presets);
        setCanManage(result.canManage === true);
      })
      .catch(error => {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "Could not load saved task timings.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [loadAttempt]);

  function selectPreset(value: string) {
    if (!canSelectPreset) return;
    setSavedMessage("");
    if (!value) {
      onChange({ startAt, deadlineAt, timing: emptyTaskTiming() });
      return;
    }
    const preset = presets.find(item => item.id === Number(value));
    if (!preset) return;
    onChange({ startAt, deadlineAt: taskDeadlineFromDuration(startAt, preset.durationMinutes), timing: {
      mode: "duration", presetId: preset.id, presetName: preset.name, durationMinutes: preset.durationMinutes,
    } });
  }

  function editPreset(preset?: TaskTimingPreset) {
    if (!canManageTiming || busy) return;
    setEditor({ id: preset?.id ?? null, name: preset?.name ?? "", hours: preset ? String(Math.floor(preset.durationMinutes / 60)) : "", minutes: preset ? String(preset.durationMinutes % 60) : "0" });
    setEditorError("");
    setSavedMessage("");
  }

  async function savePreset() {
    if (!editor || !canManageTiming || busy) return;
    const hours = editor.hours === "" ? 0 : Number(editor.hours);
    const minutes = editor.minutes === "" ? 0 : Number(editor.minutes);
    const durationMinutes = hours * 60 + minutes;
    if (!editor.name.trim() || editor.name.trim().length > 80) {
      setEditorError("Enter a task type name, up to 80 characters.");
      return;
    }
    if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || minutes < 0 || minutes > 59 || durationMinutes < 1 || durationMinutes > 43_200) {
      setEditorError("Choose a duration from 1 minute to 720 hours. Minutes must be between 0 and 59.");
      return;
    }
    setSavingPreset(true);
    setEditorError("");
    try {
      const response = await fetch("/api/task-presets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        action: editor.id ? "update" : "create", ...(editor.id ? { id: editor.id } : {}), name: editor.name.trim(), durationMinutes,
      }) });
      const result = await response.json() as PresetsResponse;
      if (!response.ok || !Array.isArray(result.presets)) throw new Error(result.error || "Could not save the task timing.");
      setPresets(result.presets);
      setCanManage(result.canManage === true);
      const saved = result.presets.find(preset => editor.id ? preset.id === editor.id : preset.name.toLocaleLowerCase() === editor.name.trim().toLocaleLowerCase());
      if (saved && !editor.id) {
        onChange({ startAt, deadlineAt: taskDeadlineFromDuration(startAt, saved.durationMinutes), timing: {
          mode: "duration", presetId: saved.id, presetName: saved.name, durationMinutes: saved.durationMinutes,
        } });
      } else if (saved && timing.presetId === saved.id) {
        onChange({ startAt, deadlineAt: automatic ? taskDeadlineFromDuration(startAt, saved.durationMinutes) : deadlineAt, timing: {
          ...timing, presetId: saved.id, presetName: saved.name, durationMinutes: saved.durationMinutes,
        } });
      }
      setEditor(null);
      setSavedMessage("Task timing saved. Other tasks keep their existing deadlines.");
    } catch (error) {
      setEditorError(error instanceof Error ? error.message : "Could not save the task timing.");
    } finally {
      setSavingPreset(false);
    }
  }

  return <section className={styles.timing} aria-labelledby={`${fieldId}-title`}>
    <div className={styles.heading}>
      <div className={styles.headingCopy}><span className={styles.icon}><Clock3 size={18} aria-hidden="true" /></span><div><h3 id={`${fieldId}-title`}>Task timing</h3><p>Choose a task type to calculate its deadline.</p></div></div>
      {canManageTiming && <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => editPreset()}><Plus size={14} aria-hidden="true" /> Add task type</button>}
    </div>

    <div className={styles.presetRow}>
      <label className={styles.field} htmlFor={`${fieldId}-preset`}><span>Saved task type</span><select id={`${fieldId}-preset`} value={timing.presetId ?? ""} disabled={!canSelectPreset} aria-describedby={existingTimingLocked ? `${fieldId}-lock` : undefined} onChange={event => selectPreset(event.target.value)}>
        <option value="">{loading ? "Loading task types…" : "Manual deadline"}</option>
        {timing.presetId && !selectedPreset && <option value={timing.presetId}>{timing.presetName || "Saved task type"}{timing.durationMinutes ? ` · ${durationLabel(timing.durationMinutes)}` : ""}</option>}
        {presets.map(preset => <option key={preset.id} value={preset.id}>{preset.id === timing.presetId && defaultChanged ? `${timing.presetName} · ${durationLabel(timing.durationMinutes!)} (this task)` : `${preset.name} · ${durationLabel(preset.durationMinutes)}`}</option>)}
      </select></label>
      {canManageTiming && selectedPreset && <button type="button" className={styles.editButton} disabled={busy} onClick={() => editPreset(selectedPreset)} aria-label={`Edit ${selectedPreset.name} timing`}><Pencil size={14} aria-hidden="true" /> Edit timing</button>}
    </div>

    {existingTimingLocked && <p id={`${fieldId}-lock`} className={styles.lockedNotice}><ShieldCheck size={14} aria-hidden="true" /><span>Only an Admin or Sub Admin can change the type, start or deadline of this saved task.</span></p>}
    {!existingTimingLocked && hasPreset && !canManageTiming && <p id={`${fieldId}-lock`} className={styles.lockedNotice}><ShieldCheck size={14} aria-hidden="true" /><span>The deadline is calculated from the saved duration. Only an Admin or Sub Admin can override it.</span></p>}

    {loadError && <div className={styles.error} role="alert"><span>{loadError} {existingTimingLocked || hasPreset ? "Saved task timing is locked until permissions can be checked." : "You can still set a manual start and deadline."}</span><button type="button" disabled={busy} onClick={() => setLoadAttempt(value => value + 1)}>Retry</button></div>}

    {editor && <div className={styles.editor} role="group" aria-label={editor.id ? "Edit saved task timing" : "Add saved task timing"} onKeyDown={event => {
      if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); void savePreset(); }
    }}>
      <div className={styles.editorHeading}><strong><ShieldCheck size={15} aria-hidden="true" /> {editor.id ? "Edit task type" : "New task type"}</strong><button type="button" className={styles.closeEditor} disabled={busy} onClick={() => setEditor(null)} aria-label="Close timing editor"><X size={16} aria-hidden="true" /></button></div>
      <div className={styles.editorFields}>
        <label className={styles.nameField}><span>Type name</span><input autoComplete="off" maxLength={80} value={editor.name} disabled={busy} onChange={event => setEditor(current => current ? { ...current, name: event.target.value } : current)} placeholder="For example: Motion graphics" /></label>
        <label><span>Hours</span><input inputMode="numeric" type="number" min={0} max={720} step={1} value={editor.hours} disabled={busy} onChange={event => setEditor(current => current ? { ...current, hours: event.target.value } : current)} placeholder="0" /></label>
        <label><span>Minutes</span><input inputMode="numeric" type="number" min={0} max={59} step={1} value={editor.minutes} disabled={busy} onChange={event => setEditor(current => current ? { ...current, minutes: event.target.value } : current)} placeholder="0" /></label>
      </div>
      <p>These timings are shared with the team. Only Admins and Sub Admins can add or edit them.</p>
      {editorError && <div className={styles.error} role="alert">{editorError}</div>}
      <div className={styles.editorActions}><button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => setEditor(null)}>Cancel</button><button type="button" className={styles.saveButton} disabled={busy} onClick={() => void savePreset()}>{savingPreset ? <LoaderCircle className={styles.spinning} size={15} aria-hidden="true" /> : <Save size={15} aria-hidden="true" />} {savingPreset ? "Saving…" : "Save timing"}</button></div>
    </div>}

    <div className={styles.dates}>
      <label className={styles.field} htmlFor={`${fieldId}-start`}><span>Start date & time <small>Cairo</small></span><input id={`${fieldId}-start`} required type="datetime-local" value={startAt} disabled={busy || !canChangeStart} aria-describedby={existingTimingLocked ? `${fieldId}-lock` : undefined} onChange={event => {
        if (busy || !canChangeStart) return;
        onChange({ startAt: event.target.value, deadlineAt: automatic ? taskDeadlineFromDuration(event.target.value, timing.durationMinutes!) : deadlineAt, timing });
      }} /></label>
      <label className={styles.field} htmlFor={`${fieldId}-deadline`}><span>Deadline <small>{automatic ? "Automatic" : "Manual"}</small></span><input id={`${fieldId}-deadline`} required type="datetime-local" min={startAt || undefined} value={deadlineAt} disabled={busy || existingTimingLocked} readOnly={!canChangeDeadline} aria-describedby={!canChangeDeadline ? `${fieldId}-lock` : undefined} onChange={event => {
        if (busy || !canChangeDeadline) return;
        onChange({ startAt, deadlineAt: event.target.value, timing: { ...timing, mode: "manual" } });
      }} /></label>
    </div>
    {calculationError && <div className={styles.error} role="alert">{calculationError}</div>}
    <div className={styles.summary}>
      <p><Clock3 size={14} aria-hidden="true" /><span>{hasDuration ? <><strong>{timing.presetName} · {durationLabel(timing.durationMinutes!)}</strong><br /></> : null}{automatic ? "Continuous time from the start, including nights and weekends." : canChangeDeadline ? "You control the deadline. Dates and times use Cairo time." : "This task keeps its saved deadline. Dates and times use Cairo time."}</span></p>
      {hasDuration && !automatic && canManageTiming && <button type="button" className={styles.recalculateButton} disabled={busy || !startAt} onClick={() => {
        if (busy || !startAt || !canManageTiming) return;
        onChange({ startAt, deadlineAt: taskDeadlineFromDuration(startAt, timing.durationMinutes!), timing: { ...timing, mode: "duration" } });
      }}><RotateCcw size={13} aria-hidden="true" /> Recalculate from duration</button>}
    </div>
    {defaultChanged && <div className={styles.defaultNotice}><span>The saved default is now {selectedPreset!.name} · {durationLabel(selectedPreset!.durationMinutes)}. This task keeps its original timing.</span>{canManageTiming && <button type="button" className={styles.recalculateButton} disabled={!canSelectPreset} onClick={() => selectPreset(String(selectedPreset!.id))}>Use current default</button>}</div>}
    {savedMessage && <p className={styles.savedMessage} role="status">{savedMessage}</p>}
  </section>;
}
