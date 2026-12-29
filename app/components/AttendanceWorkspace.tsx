"use client";

import { useEffect, useRef, useState } from "react";
import type { HrState } from "../types";
import { AttendancePanel, type HrMutation } from "./HrPanels";

type AttendanceWorkspaceProps = {
  initialState: HrState;
  isAdmin: boolean;
  showToast: (message: string) => void;
  onUnauthorized?: () => void;
};

/** Each workspace tab owns its selected month and attendance snapshot. */
export function AttendanceWorkspace({ initialState, isAdmin, showToast, onUnauthorized }: AttendanceWorkspaceProps) {
  const [state, setState] = useState<HrState>(() => initialState);
  const [pending, setPending] = useState(0);
  const sequence = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; sequence.current += 1; };
  }, []);

  async function readState(response: Response, fallback: string): Promise<HrState> {
    if (response.status === 401) {
      if (mounted.current) onUnauthorized?.();
      throw new Error("Your session expired. Please sign in again.");
    }
    const result = await response.json() as HrState | { error?: string };
    if (!response.ok) throw new Error("error" in result && result.error ? result.error : fallback);
    if (!("month" in result) || !/^\d{4}-\d{2}$/.test(result.month) || !result.policy
      || !Array.isArray(result.employees) || !Array.isArray(result.attendance)
      || !Array.isArray(result.imports) || !Array.isArray(result.adjustments) || !Array.isArray(result.payroll)) {
      throw new Error(fallback);
    }
    return result;
  }

  const mutate: HrMutation = async body => {
    const request = ++sequence.current;
    setPending(value => value + 1);
    try {
      const response = await fetch("/api/hr", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await readState(response, "Could not save HR changes.");
      if (mounted.current && request === sequence.current) setState(result);
      return result;
    } finally {
      if (mounted.current) setPending(value => Math.max(0, value - 1));
    }
  };

  async function loadMonth(month: string) {
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    const request = ++sequence.current;
    setPending(value => value + 1);
    try {
      const response = await fetch(`/api/hr?month=${encodeURIComponent(month)}`, { cache: "no-store" });
      const result = await readState(response, "Could not load this payroll month.");
      if (mounted.current && request === sequence.current) setState(result);
    } catch (error) {
      if (mounted.current && request === sequence.current) showToast(error instanceof Error ? error.message : "Could not load this payroll month.");
    } finally {
      if (mounted.current) setPending(value => Math.max(0, value - 1));
    }
  }

  function applyImportedState(next: HrState) {
    // An import chooses its own month; older fetches must not replace that result.
    sequence.current += 1;
    if (mounted.current) setState(next);
  }

  return <AttendancePanel
    isAdmin={isAdmin}
    state={state}
    mutate={mutate}
    busy={pending > 0}
    onMonthChange={loadMonth}
    onStateChange={applyImportedState}
    showToast={showToast}
  />;
}
