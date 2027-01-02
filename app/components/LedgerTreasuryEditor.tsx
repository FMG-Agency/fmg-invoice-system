"use client";

import { ArrowDownLeft, ArrowUpRight, CheckCircle2, Info, LoaderCircle, RefreshCw, Wallet, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { TreasuryKind, TreasuryState } from "../lib/treasury";
import type { LedgerTreasuryEditContext } from "../lib/client-ledger-types";
import styles from "./LedgerTreasuryEditor.module.css";

type EditContext = LedgerTreasuryEditContext;
type Draft = {
  date: string; kind: TreasuryKind; categoryId: string; subcategoryId: string; methodId: string;
  amount: string; amountSign: 1 | -1; description: string; party: string; reference: string;
  clientId: string; workOrderId: string; postToClientAccount: boolean;
  sameDescription: boolean; ledgerDescription: string; sameCategory: boolean; ledgerCategory: string;
};

function draftFromContext(context: EditContext): Draft {
  const entry = context.entry;
  return {
    date: entry.date, kind: entry.kind, categoryId: String(entry.categoryId),
    subcategoryId: entry.subcategoryId ? String(entry.subcategoryId) : "", methodId: String(entry.methodId),
    amount: (Math.abs(entry.amountCents) / 100).toFixed(2), amountSign: entry.amountCents < 0 ? -1 : 1,
    description: entry.description, party: entry.party, reference: entry.reference,
    clientId: entry.clientId ? String(entry.clientId) : "", workOrderId: entry.workOrderId ? String(entry.workOrderId) : "",
    postToClientAccount: Boolean(entry.postToClientAccount), sameDescription: context.ledger.description === null,
    ledgerDescription: context.ledger.description ?? entry.description,
    sameCategory: context.ledger.category == null, ledgerCategory: context.ledger.category ?? context.ledger.defaultCategory,
  };
}

function amountCents(input: string, sign: 1 | -1): number | null {
  const value = input.trim().replace(/[٠-٩]/g, character => String(character.charCodeAt(0) - 1632))
    .replace(/[۰-۹]/g, character => String(character.charCodeAt(0) - 1776)).replace(/٫/g, ".");
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const cents = Number(whole || 0) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents > 0 && cents <= 100_000_000_000 ? cents * sign : null;
}

function validDate(date: string) {
  if (!/^20\d{2}-(0[1-9]|1[0-2])-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function LedgerTreasuryEditor({ transactionId, clientId, treasuryEntryId, onClose, onSaved, clientOptions }: {
  transactionId: number; clientId: number; treasuryEntryId: string;
  onClose: () => void; onSaved: () => void;
  clientOptions?: {id: number; name: string}[];
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const mutationLock = useRef(false);
  const titleId = useId();
  const amountId = useId();
  const [context, setContext] = useState<EditContext | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog?.open) dialog?.showModal();
    return () => dialog?.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError("");
    const query = new URLSearchParams({ transactionId: String(transactionId), clientId: String(clientId) });
    void fetch(`/api/client-ledger/treasury-entry?${query}`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const result = await response.json() as EditContext & { error?: string };
        if (!response.ok) throw new Error(result.error || "تعذر تحميل حركة الخزنة الأصلية.");
        if (!result.state || !result.entry || !result.ledger || result.entry.id !== treasuryEntryId) throw new Error("تعذر مطابقة الحركة بمصدرها في الخزنة. حدّث كشف الحساب وحاول مرة أخرى.");
        if (controller.signal.aborted) return;
        setContext(result); setDraft(draftFromContext(result)); setConflict(false);
      })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "تعذر تحميل الحركة."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [transactionId, clientId, treasuryEntryId, loadAttempt]);

  function change(values: Partial<Draft>) {
    if (!saving && !loading) setDraft(current => current ? { ...current, ...values } : current);
  }
  function reloadSource() {
    if (saving || loading) return;
    if (draft && !window.confirm("تحميل أحدث بيانات الحركة سيستبدل التعديلات المكتوبة هنا. هل تريد إعادة التحميل ومراجعة النسخة الحالية؟")) return;
    setLoadAttempt(value => value + 1);
  }
  function changeAmount(input: string) {
    if (!draft) return;
    const value = input.replace(/−/g, "-");
    change(/^\s*[+-]/.test(value)
      ? { amount: value.replace(/^\s*[+-]/, ""), amountSign: value.trimStart().startsWith("-") ? -1 : 1 }
      : { amount: value });
  }

  async function save() {
    if (!context || !draft || saving || loading || conflict || mutationLock.current) return;
    const cents = amountCents(draft.amount, draft.amountSign);
    if (cents === null) { setError("أدخل مبلغًا غير صفر بحد أقصى رقمين بعد العلامة العشرية ومليار جنيه، واختر موجب أو سالب."); return; }
    if (!validDate(draft.date)) { setError("اختر تاريخًا صحيحًا للحركة."); return; }
    if (!draft.categoryId || !draft.subcategoryId || !draft.methodId) { setError("اختر التصنيف الرئيسي والفرعي وطريقة الدفع."); return; }
    if (!draft.description.trim()) { setError("اكتب بيان الحركة في الخزنة."); return; }
    if (!draft.sameDescription && !draft.ledgerDescription.trim()) { setError("اكتب الاسم المخصص لكشف الحساب أو استخدم نفس بيان الخزنة."); return; }
    if (!draft.sameCategory && !draft.ledgerCategory.trim()) { setError("اكتب التصنيف / المصدر في كشف الحساب، أو استعد التصنيف التلقائي."); return; }
    mutationLock.current = true; setSaving(true); setError("");
    try {
      const destinationMonth = draft.date.slice(0, 7);
      let destinationVersion: number | undefined;
      if (destinationMonth !== context.state.month) {
        const response = await fetch(`/api/treasury?month=${encodeURIComponent(destinationMonth)}`, { cache: "no-store" });
        const destination = await response.json() as TreasuryState & { error?: string };
        if (!response.ok) throw new Error(destination.error || "تعذر مراجعة شهر الحركة الجديد.");
        if (!destination.openingSet) throw new Error(`حدد الرصيد الافتتاحي لشهر ${destinationMonth} في الخزنة أولًا، ثم احفظ الحركة.`);
        if (!Number.isSafeInteger(destination.version) || destination.month !== destinationMonth) throw new Error("تعذر التحقق من بيانات الشهر الجديد. حاول مرة أخرى.");
        destinationVersion = destination.version;
      }
      const response = await fetch("/api/treasury", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
          action: "save", editing: true, id: context.entry.id, month: context.state.month, version: context.state.version,
          ...(destinationVersion !== undefined ? { destinationVersion } : {}),
          date: draft.date, kind: draft.kind, categoryId: Number(draft.categoryId), subcategoryId: Number(draft.subcategoryId),
          methodId: Number(draft.methodId), amountCents: cents, description: draft.description,
          party: draft.party, reference: draft.reference, clientId: Number(draft.clientId) || null,
          workOrderId: Number(draft.workOrderId) || null,
          postToClientAccount: draft.kind === "income" && Boolean(draft.clientId) && draft.postToClientAccount,
          ledgerSource: { ...context.ledger, description: draft.sameDescription ? null : draft.ledgerDescription, category: draft.sameCategory ? null : draft.ledgerCategory },
        }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) {
        if (response.status === 409) {
          setConflict(true);
          throw new Error("الحركة أو رصيد الشهر اتغيّر أثناء التعديل. تعديلاتك ما زالت محفوظة هنا؛ حمّل أحدث البيانات وراجعها قبل الحفظ.");
        }
        throw new Error(result.error || "تعذر حفظ الحركة.");
      }
      onSaved();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "تعذر حفظ الحركة."); }
    finally { mutationLock.current = false; setSaving(false); }
  }

  const linked = Boolean(draft?.kind === "income" && draft.clientId && draft.postToClientAccount);
  const movedClient = linked && Number(draft?.clientId) !== clientId;
  const selectedCents = draft ? amountCents(draft.amount, draft.amountSign) : null;

  return <dialog ref={dialogRef} className={styles.dialog} dir="rtl" aria-labelledby={titleId} data-workspace-busy={saving ? "true" : undefined} onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <header className={styles.header}>
      <span className={styles.headerIcon}><Wallet size={23} aria-hidden="true" /></span>
      <div><small>FMG · FINANCE</small><h2 id={titleId}>تعديل حركة الخزنة</h2><p>عدّل الحركة الأصلية، ويتحدّث كشف الحساب معها.</p></div>
      <button type="button" disabled={saving} onClick={onClose} aria-label="إغلاق تعديل الحركة"><X size={20} /></button>
    </header>
    <form className={styles.form} onSubmit={event => { event.preventDefault(); void save(); }}>
      {error && <div className={styles.error} role="alert"><p>{error}</p>{(!draft || conflict) && <button type="button" disabled={saving || loading} onClick={reloadSource}><RefreshCw size={15} />{conflict ? "تحميل أحدث بيانات الحركة" : "إعادة المحاولة"}</button>}</div>}
      {loading && <p className={styles.loading} role="status"><LoaderCircle size={18} className={styles.spin} />جاري تحميل حركة الخزنة…</p>}
      {context && draft && <>
        <div className={styles.source}><span>الحركة الأصلية</span><strong>{context.entry.description}</strong><small><bdi>{context.entry.date}</bdi> · {context.entry.methodName} · {context.entry.author}</small></div>
        <fieldset disabled={saving || loading} className={styles.fields}>
          <section className={styles.section} aria-label="تفاصيل الحركة">
            <div className={styles.sectionHeading}><span>01</span><div><h3>تفاصيل الحركة</h3><p>المبلغ والتاريخ والتصنيف في الخزنة.</p></div></div>
            <div className={styles.kind} role="group" aria-label="نوع حركة الخزنة">
              <button type="button" aria-pressed={draft.kind === "income"} onClick={() => change({ kind: "income", categoryId: "", subcategoryId: "" })}><ArrowDownLeft size={17} />إيراد</button>
              <button type="button" aria-pressed={draft.kind === "expense"} onClick={() => change({ kind: "expense", categoryId: "", subcategoryId: "" })}><ArrowUpRight size={17} />مصروف</button>
            </div>
            <div className={styles.grid}>
              <label>التاريخ<input type="date" required min="2000-01-01" max="2099-12-31" value={draft.date} onChange={event => change({ date: event.target.value })} />{validDate(draft.date) && draft.date.slice(0, 7) !== context.state.month && <small>ستنتقل الحركة إلى خزنة شهر <bdi>{draft.date.slice(0, 7)}</bdi>، ويجب تسجيل رصيده الافتتاحي أولًا.</small>}</label>
              <div className={styles.amountField}><label htmlFor={amountId}>المبلغ · EGP</label><div className={styles.amountControl}><input id={amountId} autoFocus required type="text" inputMode="decimal" dir="ltr" maxLength={20} value={draft.amount} placeholder="0.00" aria-invalid={Boolean(draft.amount) && selectedCents === null} onChange={event => changeAmount(event.target.value)} /><div className={styles.signs} role="group" aria-label="إشارة المبلغ"><button type="button" aria-pressed={draft.amountSign === 1} onClick={() => change({ amountSign: 1 })}><b aria-hidden="true">+</b>موجب</button><button type="button" aria-pressed={draft.amountSign === -1} onClick={() => change({ amountSign: -1 })}><b aria-hidden="true">−</b>سالب</button></div></div><small className={styles.amountHint}>{draft.kind === "income" ? draft.amountSign < 0 ? "إيراد سالب: يقلّل رصيد الخزنة وسداد العميل." : "إيراد موجب: يزيد رصيد الخزنة." : draft.amountSign < 0 ? "مصروف سالب: يرجع المبلغ إلى رصيد الخزنة." : "مصروف موجب: يخصم من رصيد الخزنة."}</small></div>
              <label>التصنيف الرئيسي<select required value={draft.categoryId} onChange={event => change({ categoryId: event.target.value, subcategoryId: "" })}><option value="">اختر التصنيف الرئيسي</option>{context.state.categories.filter(category => category.kind === draft.kind).map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
              <label>التصنيف الفرعي<select required disabled={!draft.categoryId} value={draft.subcategoryId} onChange={event => change({ subcategoryId: event.target.value })}><option value="">اختر التصنيف الفرعي</option>{context.state.subcategories.filter(category => String(category.categoryId) === draft.categoryId).map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
              <label>طريقة الدفع<select required value={draft.methodId} onChange={event => change({ methodId: event.target.value })}><option value="">اختر طريقة الدفع</option>{context.state.methods.map(method => <option key={method.id} value={method.id}>{method.name}</option>)}</select></label>
              <label>رقم التحويل / المرجع<input maxLength={200} value={draft.reference} onChange={event => change({ reference: event.target.value })} placeholder="اختياري" /></label>
              <label className={styles.wide}>البيان في الخزنة<textarea required rows={2} maxLength={500} value={draft.description} onChange={event => change({ description: event.target.value })} /></label>
            </div>
          </section>
          <section className={styles.section} aria-label="ربط الحركة بحساب العميل">
            <div className={styles.sectionHeading}><span>02</span><div><h3>العميل وأمر الشغل</h3><p>حدد الحساب المرتبط بالحركة وكيف تظهر فيه.</p></div></div>
            <div className={styles.grid}>
              <label>العميل<select value={draft.clientId} onChange={event => change({ clientId: event.target.value, workOrderId: "" })}><option value="">بدون ربط بعميل</option>{(clientOptions ?? context.state.clients).map(client => <option key={client.id} value={client.id}>{client.name}</option>)}</select></label>
              <label>أمر الشغل<select value={draft.workOrderId} onChange={event => { const order = context.state.orders.find(item => String(item.id) === event.target.value); change({ workOrderId: event.target.value, ...(order ? { clientId: String(order.clientId) } : {}) }); }}><option value="">بدون ربط بأمر شغل</option>{context.state.orders.filter(order => !draft.clientId || String(order.clientId) === draft.clientId).map(order => <option key={order.id} value={order.id}>WO-{String(order.id).padStart(4, "0")} · {order.name}</option>)}</select></label>
              <label className={styles.wide}>اسم الطرف / المستفيد<input maxLength={200} value={draft.party} onChange={event => change({ party: event.target.value })} placeholder="اختياري" /></label>
            </div>
            {draft.kind === "income" && draft.clientId && <label className={styles.check}><input type="checkbox" checked={draft.postToClientAccount} onChange={event => change({ postToClientAccount: event.target.checked })} /><span>تسجيل الحركة في حساب العميل<small>{draft.amountSign < 0 ? "تظهر كتسوية دائنة بالقيمة السالبة." : "تظهر كسداد في الدائن، مرتبط بنفس حركة الخزنة."}</small></span></label>}
            {(!linked || movedClient) && <p className={styles.notice}><Info size={16} /><span>{movedClient ? "ستنتقل الحركة من حساب العميل الحالي إلى حساب العميل المحدد." : "لن تظهر هذه الحركة في كشف حساب العميل بعد الحفظ، وستظل موجودة في الخزنة."}</span></p>}
          </section>
          <section className={styles.section} aria-label="بيانات الحركة في كشف الحساب">
            <div className={styles.sectionHeading}><span>03</span><div><h3>بيانات الحركة في كشف الحساب</h3><p>عدّل الاسم والتصنيف الظاهرين للعميل.</p></div></div>
            <label className={styles.check}><input type="checkbox" checked={draft.sameDescription} onChange={event => change({ sameDescription: event.target.checked })} /><span>استخدام نفس بيان الخزنة في كشف الحساب</span></label>
            {!draft.sameDescription && <label className={styles.customName}>الاسم المخصص لكشف الحساب<textarea required rows={3} maxLength={2000} value={draft.ledgerDescription} onChange={event => change({ ledgerDescription: event.target.value })} /><small>الاسم المخصص السابق محفوظ، ولا يتغير مع تعديل بيان الخزنة.</small></label>}
            <div className={styles.ledgerCategory}>
              <label>التصنيف / المصدر في كشف الحساب<input required={!draft.sameCategory} maxLength={200} value={draft.sameCategory ? context.ledger.defaultCategory : draft.ledgerCategory} onChange={event => change({ ledgerCategory: event.target.value, sameCategory: false })} placeholder="مثال: دفعة تصوير أو تسوية حساب" /></label>
              <div><small>التصنيف التلقائي الحالي: <strong>{context.ledger.defaultCategory || "—"}</strong></small><button type="button" disabled={draft.sameCategory} onClick={() => change({ sameCategory: true })}><RefreshCw size={13} />استعادة التصنيف التلقائي</button></div>
              <p>{draft.sameCategory ? "التصنيف الظاهر هو الحالي؛ التصنيف النهائي يُحسب تلقائيًا عند الحفظ حسب بيانات الحركة." : "التصنيف مخصص لهذه الحركة في كشف الحساب."} مصدر الحركة يظل الخزنة، وتصنيفات الخزنة أعلاه مستقلة عنه.</p>
            </div>
          </section>
        </fieldset>
      </>}
      <footer className={styles.footer}><button type="button" disabled={saving} onClick={onClose}>إلغاء</button><button type="submit" className={styles.primary} disabled={!context || !draft || saving || loading || conflict}>{saving ? <LoaderCircle size={16} className={styles.spin} /> : <CheckCircle2 size={16} />}{saving ? "جاري الحفظ…" : "حفظ التعديلات"}</button></footer>
    </form>
  </dialog>;
}
