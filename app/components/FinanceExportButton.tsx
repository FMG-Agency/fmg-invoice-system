"use client";

import { ChevronDown, Download, FileSpreadsheet, FileText, LoaderCircle, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FinanceReport } from "../lib/finance-export";
import styles from "./FinanceExportButton.module.css";
import { useWorkspaceActive } from "./WorkspacePane";

export function FinanceExportButton({ getReport, disabled = false, label = "تصدير الظاهر", onSuccess }: {
  getReport: () => FinanceReport;
  disabled?: boolean;
  label?: string;
  onSuccess?: (message: string) => void;
}) {
  const workspaceActive = useWorkspaceActive();
  const [open, setOpen] = useState(false);
  const [portalTarget, setPortalTarget] = useState<Element | null>(null);
  const [format, setFormat] = useState<"pdf" | "xlsx" | null>(null);
  const [error, setError] = useState("");
  const [report, setReport] = useState<FinanceReport | null>(null);
  const locked = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleId = useId(), descriptionId = useId();
  useEffect(() => {
    const element = dialog.current;
    if (open && workspaceActive) element?.showModal();
    return () => element?.close();
  }, [open, workspaceActive]);

  function close() {
    if (locked.current) return;
    setOpen(false);
    trigger.current?.focus();
  }

  async function download(next: "pdf" | "xlsx") {
    if (locked.current || !report) return;
    locked.current = true; setFormat(next); setError("");
    try {
      const { exportFinanceReport } = await import("../lib/finance-export");
      await exportFinanceReport(report, next);
      locked.current = false;
      close();
      onSuccess?.(`تم تجهيز ملف ${next === "pdf" ? "PDF" : "Excel"} للتحميل.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تجهيز الملف. حاول مرة أخرى.");
    } finally { locked.current = false; setFormat(null); }
  }

  return <>
    <button ref={trigger} type="button" className={styles.trigger} disabled={disabled || Boolean(format)} aria-haspopup="dialog" aria-expanded={open}
      onClick={event => { setPortalTarget(event.currentTarget.closest('[data-workspace-pane]') ?? document.body); setReport(getReport()); setError(""); setOpen(true); }}>
      <Download size={16} /><span>{label}</span><ChevronDown size={14} />
    </button>
    {open && report && createPortal(<dialog ref={dialog} className={styles.dialog} dir="rtl" aria-labelledby={titleId} aria-describedby={descriptionId}
      onCancel={event => { event.preventDefault(); close(); }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <header><span className={styles.icon}><Download size={23} /></span><div><small>FMG · FINANCE EXPORT</small><h2 id={titleId}>تصدير الشيت</h2></div><button className={styles.close} type="button" aria-label="إغلاق خيارات التصدير" onClick={close} disabled={Boolean(format)}><X size={19} /></button></header>
      <div className={styles.body}>
        <p id={descriptionId}>اختار الصيغة المناسبة. الملف يحتفظ بالفلاتر والترتيب الظاهرين وقت فتح التصدير.</p>
        <div className={styles.report}><strong>{report.title}</strong>{report.subtitle && <span>{report.subtitle}</span>}</div>
        <div className={styles.options}>
          <button type="button" className={styles.option} disabled={Boolean(format)} onClick={() => void download("pdf")}>
            <span className={styles.fileIcon}>{format === "pdf" ? <LoaderCircle className={styles.spin} size={24} /> : <FileText size={24} />}</span>
            <span><strong>PDF</strong><small>نسخة مرتبة للطباعة والمشاركة</small></span><Download size={16} />
          </button>
          <button type="button" className={styles.option} disabled={Boolean(format)} onClick={() => void download("xlsx")}>
            <span className={styles.fileIcon}>{format === "xlsx" ? <LoaderCircle className={styles.spin} size={24} /> : <FileSpreadsheet size={24} />}</span>
            <span><strong>Excel</strong><small>شيت منسق بالأرقام قابل للتعديل</small></span><Download size={16} />
          </button>
        </div>
        {format && <p className={styles.progress} role="status">جاري تجهيز {format === "pdf" ? "PDF" : "Excel"}…</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
      <footer>هوية FMG · أسود وأصفر · الأرصدة والفترة موضحة داخل الملف</footer>
    </dialog>, portalTarget ?? document.body)}
  </>;
}
