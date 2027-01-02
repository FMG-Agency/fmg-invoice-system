"use client";
import {RequestLimitsPanel} from "./RequestLimitsPanel";
import {requestAllowance} from "../lib/request-limit-policy";
import { matchesFilter } from "../lib/filters";
import { MultiSelectFilter } from "./MultiSelectFilter";

import {
  AlarmClock,
  ArrowRight,
  BriefcaseBusiness,
  CalendarDays,
  Check,
  Clock3,
  FileCheck2,
  Paperclip,
  Plus,
  Route,
  ShieldAlert,
  Sunrise,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { EmployeeLeaveKind, EmployeeRequest, EmployeeRequestType, RequestsState } from "../types";

const emptyState: RequestsState = {
  requests: [],
  reviewers: [],
  overtimeStartsAt: "19:15",
  workdayStartsAt: "11:00",
  overtimeApprovalAfter: "22:00",
  earlyOvertimeMultiplier: 2.5,
  urgentLeaveDeadline: "12:00",
  urgentLeaveYearLimit: 12,
  sickReportAfterDays: 2,
  resortLeaveDays: 7,
  resortNoticeDays: 14,
  normalLeaveNoticeDays: 2,
  employeeId: null,
  employeeName: "",
  isAdmin: false,
  userId: 0,
  pendingCount: 0,
};

type RequestDraft = {
  type: EmployeeRequestType;
  dayType:"normal"|"holiday";
  reason:"sick"|"normal"|"other";
  leaveKind: EmployeeLeaveKind;
  dateFrom: string;
  dateTo: string;
  startTime: string;
  endTime: string;
  details: string;
  attachmentName: string;
  attachmentType: string;
  attachmentBase64: string;
};

const requestCategories = [{type:"early_leave",label:"Arrival / departure permission"},{type:"leave",label:"Absence permission"},{type:"overtime",label:"Overtime"},{type:"friday_work",label:"Friday work"},{type:"friday_exchange",label:"Friday exchange"},{type:"mission",label:"Assignment / mission"}] as const;
const categoryFor = (type:EmployeeRequestType) => type==="late_arrival"?"early_leave":type==="early_arrival"?"overtime":type;
const leaveKinds: EmployeeLeaveKind[] = ["vacation", "occasional_leave", "resort_leave", "sick_leave", "urgent_leave", "normal_leave"];

function today() {
  const value = new Date();
  return new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function blankDraft(): RequestDraft {
  return {
    type: "leave",dayType:"normal",reason:"normal",
    leaveKind: "vacation",
    dateFrom: today(),
    dateTo: today(),
    startTime: "",
    endTime: "",
    details: "",
    attachmentName: "",
    attachmentType: "",
    attachmentBase64: "",
  };
}

function requestLabel(type: EmployeeRequestType) {
  return {
    friday_work: "Friday work",
    friday_exchange: "Friday exchange",
    leave: "Leave request",
    late_arrival: "Late arrival permission", early_leave: "Early-leave excuse",
    mission: "Work mission",
    overtime: "Overtime approval",
    early_arrival: "Urgent early arrival",
  }[type];
}

function leaveLabel(kind: EmployeeLeaveKind) {
  return {
    vacation: "Annual vacation",
    occasional_leave: "Religious / occasional holiday",
    resort_leave: "Resort leave",
    sick_leave: "Sick leave",
    urgent_leave: "Urgent leave",
    normal_leave: "Normal leave",
  }[kind];
}

function requestDescription(type: EmployeeRequestType, state: RequestsState) {
  return {
    friday_work: "Friday hours ×2 after approval",
    friday_exchange: "Work Friday and take another day off",
    leave: "Administrator chooses paid or unpaid",
    early_leave: "Approval prevents the half-day deduction",
    late_arrival: "Permission excuses the late-arrival deduction",
    mission: "Attendance covered; holiday hours ×2",
    overtime: `Manager approval is required after ${timeLabel(state.overtimeApprovalAfter)}`,
    early_arrival: `Approved urgent work is paid ×${state.earlyOvertimeMultiplier}`,
  }[type];
}

function dateLabel(value: string) {
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(`${value}T12:00:00`));
}

function minutesLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hours ? `${hours}h ` : ""}${rest ? `${rest}m` : hours ? "" : "0m"}`.trim();
}

function timeLabel(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return value;
  const suffix = hours >= 12 ? "PM" : "AM";
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

function dateSpanDays(from: string, to: string) {
  return Math.round((new Date(`${to}T12:00:00Z`).getTime() - new Date(`${from}T12:00:00Z`).getTime()) / 86_400_000) + 1;
}

function typeIcon(type: EmployeeRequestType, size: number) {
  if (type === "leave") return <CalendarDays size={size} />;
  if (type === "early_leave") return <Clock3 size={size} />;
  if (type === "overtime") return <AlarmClock size={size} />;
  if (type === "early_arrival") return <Sunrise size={size} />;
  return <BriefcaseBusiness size={size} />;
}

function policyNote(draft: RequestDraft, state: RequestsState) {
  if(draft.type === "friday_work") return "Choose a Friday and the hours worked. Paid approval adds the actual hours ×2 to Paid weekend in attendance, without exchanging your day off. Past Fridays are allowed.";
  if(draft.dateFrom < today()) return "Past dates are allowed. This request stays pending until an administrator reviews it; only approved requests affect attendance and payroll. Any required medical report must still be attached.";
  if (draft.type === "friday_exchange") return "Friday becomes a normal working day. The replacement date becomes your weekly paid day off, after administrator approval.";
  if (draft.type === "late_arrival") return "Administrator approval excuses the late-arrival deduction when marked paid.";
  if (draft.type === "mission") return "Approved assignments count as attendance. Additional working-day hours are ×1; work on the weekly holiday is ×2.";
  if (draft.type === "overtime") return `Automatic overtime starts at ${timeLabel(state.overtimeStartsAt)}. Arrival must be no later than 11:30 AM on every day. Time after ${timeLabel(state.overtimeApprovalAfter)} still requires written manager approval.`;
  if (draft.type === "early_arrival") return `Submit at least one day before the task. Only approved time before ${timeLabel(state.workdayStartsAt)} is paid at ×${state.earlyOvertimeMultiplier} and shown separately as Early Mission Time.`;
  if (draft.type !== "leave") return "Approved early leave is recorded as excused and does not trigger the half-day deduction.";
  if (draft.leaveKind === "sick_leave") return `A medical report is required when sick leave exceeds ${state.sickReportAfterDays} days.`;
  if (draft.leaveKind === "urgent_leave") return `Submit by ${timeLabel(state.urgentLeaveDeadline)} on the day, with a maximum of ${state.urgentLeaveYearLimit} urgent requests per year.`;
  if (draft.leaveKind === "resort_leave") return `Maximum ${state.resortLeaveDays} days per request, submitted at least ${state.resortNoticeDays} days in advance.`;
  if (draft.leaveKind === "normal_leave") return `Normal leave must be submitted at least ${state.normalLeaveNoticeDays} days in advance and approved.`;
  return "The reviewer will decide whether this leave is paid or unpaid before approval.";
}

function RequestModal({ title, description, onClose, children }: { title: string; description: string; onClose: () => void; children: React.ReactNode }) {
  return <div className="modal-layer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="modal-card request-modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal-heading"><div><span className="eyebrow">EMPLOYEE REQUEST</span><h2>{title}</h2><p>{description}</p></div><button className="icon-button" onClick={onClose} aria-label="Close"><X size={19} /></button></div>
      {children}
    </section>
  </div>;
}

export function RequestsPanel({ showToast }: { showToast: (message: string) => void }) {
  const [state, setState] = useState<RequestsState>(emptyState);
  const [limitsOpen,setLimitsOpen]=useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pendingReviewer, setPendingReviewer] = useState<{requestId: number; value: string} | null>(null);
  const refreshGeneration = useRef(0);
  const [filter, setFilter] = useState<"all" | "mine" | "review" | "pending" | "decided">("all");
  const [bothOvertime,setBothOvertime]=useState(false);
  const [earlyTimes,setEarlyTimes]=useState({startTime:"09:00",endTime:"11:00"});
  const [createOpen, setCreateOpen] = useState(false);
  const [reviewing, setReviewing] = useState<EmployeeRequest | null>(null);
  const [decisionNote, setDecisionNote] = useState("");
  const [reviewLeavePaid, setReviewLeavePaid] = useState(true);
  const [employeeFilter,setEmployeeFilter]=useState<string[]>([]);
  const [monthFilter,setMonthFilter]=useState("");
  const [applyMonth,setApplyMonth]=useState(today().slice(0,7));
  const [editingRequest,setEditingRequest]=useState<EmployeeRequest|null>(null);
  const [draft, setDraft] = useState<RequestDraft>(blankDraft);

  useEffect(() => {
    let cancelled = false;
    async function refresh(showError: boolean) {
      const generation = refreshGeneration.current;
      try {
        const response = await fetch("/api/requests", { cache: "no-store" });
        const result = await response.json() as RequestsState | { error?: string };
        if (!response.ok) throw new Error("error" in result && result.error ? result.error : "Could not load requests.");
        if (!cancelled && generation === refreshGeneration.current) setState(result as RequestsState);
      } catch (error) {
        if (!cancelled && showError) showToast(error instanceof Error ? error.message : "Could not load requests.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void refresh(true);
    const interval = window.setInterval(() => { void refresh(false); }, 20_000);
    return () => { cancelled = true; window.clearInterval(interval); };
    // Requests refresh in the background so decisions reach employees without a manual reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function mutate(body: Record<string, unknown>, success: string) {
    refreshGeneration.current += 1;
    setSaving(true);
    try {
      const response = await fetch("/api/requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json() as RequestsState | { error?: string };
      if (!response.ok) throw new Error("error" in result && result.error ? result.error : "Could not update the request.");
      setState(result as RequestsState);
      showToast(success);
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not update the request.");
      return false;
    } finally {
      refreshGeneration.current += 1;
      setSaving(false);
    }
  }

  async function assignReviewer(requestId: number, value: string) {
    setPendingReviewer({requestId, value});
    try {
      await mutate({action: "assign", id: requestId, reviewerId: value ? Number(value) : null}, value ? "Request shared for viewing; the administrator still makes the decision." : "Request returned to administrator review.");
    } finally {
      setPendingReviewer(null);
    }
  }

  async function chooseAttachment(file?: File) {
    if (!file) {
      setDraft((current) => ({ ...current, attachmentName: "", attachmentType: "", attachmentBase64: "" }));
      return;
    }
    if (!["application/pdf", "image/jpeg", "image/png"].includes(file.type)) {
      showToast("Attachments must be PDF, JPG, or PNG files.");
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      showToast("The attachment must be no larger than 3 MB.");
      return;
    }
    const attachmentBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error("Could not read the attachment."));
      reader.readAsDataURL(file);
    });
    setDraft((current) => ({ ...current, attachmentName: file.name, attachmentType: file.type, attachmentBase64 }));
  }

  async function createRequest(event: React.FormEvent) {
    event.preventDefault();
    const sickDays = draft.type === "leave" && draft.leaveKind === "sick_leave" ? dateSpanDays(draft.dateFrom, draft.dateTo) : 0;
    if (!editingRequest && sickDays > state.sickReportAfterDays && !draft.attachmentBase64) {
      showToast(`Attach a medical report for sick leave longer than ${state.sickReportAfterDays} days.`);
      return;
    }
    const saved = await mutate(editingRequest?{action:"edit",id:editingRequest.id,version:editingRequest.updatedAt,data:draft,leavePaid:reviewLeavePaid}:{ action: "create", data: {...draft,bothOvertime,earlyStartTime:earlyTimes.startTime,earlyEndTime:earlyTimes.endTime} }, editingRequest?"Request updated; attendance recalculated.":"Your request was sent to the administrator.");
    if (saved) {
      setBothOvertime(false);
      setEditingRequest(null);
      setCreateOpen(false);
      setDraft(blankDraft());
    }
  }

  async function decide(decision: "approved" | "rejected") {
    if (!reviewing) return;
    const saved = await mutate({ action: "decide", id: reviewing.id, decision, note: decisionNote, leavePaid: reviewLeavePaid }, decision === "approved" ? (!state.isAdmin && reviewing.approvalSteps?.length ? "Approval recorded. Attendance updates after all required approvals." : "Request approved and attendance/payroll updated.") : "Request rejected and returned to the employee.");
    if (saved) { setReviewing(null); setDecisionNote(""); }
  }

  async function deleteRequest(request: EmployeeRequest) {
    const appliedNote = request.status === "approved" ? " Its approved payroll effect will be removed." : "";
    if (!window.confirm(`Delete employee request #${request.id}? It can be restored from Trash for 7 days.${appliedNote}`)) return;
    await mutate({ action: "delete", id: request.id }, `Request #${request.id} deleted.`);
  }

  const visibleRequests = useMemo(() => state.requests.filter((request) => {
    if(!matchesFilter(employeeFilter, request.employeeId)) return false;
    if(monthFilter && !(request.type==="friday_exchange"?[request.dateFrom,request.dateTo].some(d=>d.startsWith(monthFilter)):request.dateFrom.slice(0,7)<=monthFilter && request.dateTo.slice(0,7)>=monthFilter)) return false;
    if (filter === "mine") return state.employeeId !== null && request.employeeId === state.employeeId;
    if (filter === "review") return request.status === "pending" && (request.canReview || state.isAdmin || request.assignedReviewerId === state.userId);
    if (filter === "pending") return request.status === "pending";
    if (filter === "decided") return request.status !== "pending";
    return true;
  }).sort((a,b)=>a.employeeName.localeCompare(b.employeeName)||a.employeeId-b.employeeId||b.dateFrom.slice(0,7).localeCompare(a.dateFrom.slice(0,7))||b.dateFrom.localeCompare(a.dateFrom)), [filter, state,employeeFilter,monthFilter]);

  const approved = state.requests.filter((request) => request.status === "approved").length;
  const approvedOvertime = state.requests
    .filter((request) => request.status === "approved" && ["mission", "friday_work", "overtime", "early_arrival"].includes(request.type))
    .reduce((sum, request) => sum + request.durationMinutes, 0);
  const canCreate = Boolean(state.employeeId);
  const quotaChecks=(bothOvertime?[draft.type,"early_arrival" as EmployeeRequestType]:[draft.type]).map(type=>requestAllowance(state.requests,state.requestLimits||[],state.employeeId??-1,type,draft.dateFrom.slice(0,7),state.sharedUsage));

  return <>
    {state.isAdmin&&<div className="request-limits-launch"><button type="button" className="secondary-button" onClick={()=>setLimitsOpen(true)}><ShieldAlert size={17}/> Request limits · حدود الطلبات</button></div>}
    {limitsOpen&&state.isAdmin&&<RequestLimitsPanel state={state} saving={saving} onClose={()=>setLimitsOpen(false)} onSave={(employeeId,rules)=>mutate({action:"saveLimits",employeeId,rules},"Monthly request limits saved.")} />}
    <section className="request-summary-grid">
      <article className="panel request-summary"><span className="request-summary-icon yellow"><Clock3 size={21} /></span><div><small>PENDING</small><strong>{state.pendingCount}</strong><p>Waiting for a decision</p></div></article>
      <article className="panel request-summary"><span className="request-summary-icon"><FileCheck2 size={21} /></span><div><small>APPROVED</small><strong>{approved}</strong><p>Reflected in attendance</p></div></article>
      <article className="panel request-summary"><span className="request-summary-icon dark"><AlarmClock size={21} /></span><div><small>APPROVED WORK TIME</small><strong>{minutesLabel(approvedOvertime)}</strong><p>Requested mission & overtime hours</p></div></article>
      <button className="primary-button request-create" onClick={() => {setBothOvertime(false);setEditingRequest(null);setDraft(blankDraft());setCreateOpen(true);}} disabled={!canCreate}><Plus size={17} /> New request</button>
    </section>

    {!loading && !canCreate && <section className="request-link-warning"><ShieldAlert size={20} /><div><strong>Your account is not linked to an employee profile.</strong><p>An administrator can link it from Users & Access. Requests follow their assigned approval policy. Only administrators can edit requests.</p></div></section>}

    <section className="panel data-panel requests-panel">
      <div className="request-organizer"><MultiSelectFilter className="field" label="Employee" ariaLabel="Filter requests by employee" value={employeeFilter} onChange={setEmployeeFilter} allLabel="All employees" options={Array.from(new Map(state.requests.map(r=>[r.employeeId,r.employeeName]))).sort((a,b)=>a[1].localeCompare(b[1])).map(([id,name])=>({value:String(id),label:name}))} /><label className="field"><span>Month</span><input type="month" value={monthFilter} onChange={e=>setMonthFilter(e.target.value)}/></label><span>{visibleRequests.length} requests</span>{state.isAdmin&&<div className="request-apply"><label className="field"><span>Uploaded sheet month</span><input type="month" value={applyMonth} onChange={e=>setApplyMonth(e.target.value)}/></label><button className="primary-button" disabled={saving||!applyMonth} onClick={()=>void mutate({action:"apply",month:applyMonth},"Approved requests applied. Reopen Attendance or export the updated sheet.")}>Apply approved requests to sheet</button></div>}</div>
      <div className="data-tabs request-tabs">
        <button className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>All <span>{state.requests.length}</span></button>
        {state.employeeId && <button className={filter === "mine" ? "active" : ""} onClick={() => setFilter("mine")}>My requests <span>{state.requests.filter((request) => request.employeeId === state.employeeId).length}</span></button>}
        {(state.isAdmin || state.requests.some((request) => request.canReview || request.assignedReviewerId === state.userId)) && <button className={filter === "review" ? "active" : ""} onClick={() => setFilter("review")}>Needs review <span>{state.requests.filter((request) => request.status === "pending" && (request.canReview || state.isAdmin || request.assignedReviewerId === state.userId)).length}</span></button>}
        <button className={filter === "pending" ? "active" : ""} onClick={() => setFilter("pending")}>Pending</button>
        <button className={filter === "decided" ? "active" : ""} onClick={() => setFilter("decided")}>Decided</button>
      </div>

      {loading ? <div className="empty-panel"><div className="empty-icon"><Clock3 size={24} /></div><h3>Loading employee requests…</h3></div> : visibleRequests.length ? <div className="request-list">{visibleRequests.map((request,index) => {
        const canReview = request.canReview ?? (request.status === "pending" && state.isAdmin);
        const ownRequest = state.employeeId !== null && request.employeeId === state.employeeId && request.requesterUserId === state.userId;
        return <Fragment key={request.id}>{(index===0||visibleRequests[index-1].employeeId!==request.employeeId||visibleRequests[index-1].dateFrom.slice(0,7)!==request.dateFrom.slice(0,7))&&<h3 className="request-group-heading">{request.employeeName}<span>{request.dateFrom.slice(0,7)}</span></h3>}<article className="request-card">
          <div className={`request-type-icon ${request.type}`}>{typeIcon(request.type, 21)}</div>
          <div className="request-card-main">
            <div className="request-card-title"><div><span>{requestLabel(request.type)}</span><h3>{request.employeeName}</h3><small>{request.employeeTitle || "Employee"} · Request #{request.id}</small></div><span className={`request-status ${request.status}`}>{request.status}</span></div>
            <div className="request-meta"><span><CalendarDays size={14} /> {dateLabel(request.dateFrom)}{request.dateTo !== request.dateFrom ? ` → ${dateLabel(request.dateTo)}` : ""}</span>{request.type === "leave" && <span>{leaveLabel(request.leaveKind)}{request.status === "approved" ? ` · ${request.leavePaid === false ? "Unpaid" : "Paid"}` : ""}</span>}{request.type==="mission"&&<span>{request.dayType==="holiday"?"Holiday · ×2":"Normal working day · ×1"}</span>}{request.type==="leave"&&request.reason==="other"&&<span>Other reason</span>}{request.status==="approved" && !["leave","friday_exchange"].includes(request.type) && <span>{request.leavePaid===false?"Unpaid":"Paid / excused"}</span>}{request.startTime && <span><Clock3 size={14} /> {request.startTime}{request.endTime ? ` – ${request.endTime}` : ""}{request.durationMinutes ? ` · ${minutesLabel(request.durationMinutes)} requested` : request.type === "mission" ? ` · No eligible OT after ${timeLabel(state.overtimeStartsAt)}` : ""}</span>}</div>
            {request.limitExceeded&&<div className="request-limit-notice warn"><ShieldAlert size={16}/><span>Exceeded monthly limit when submitted ({request.limitValue}). {request.status==="pending"?"Administrator exception required.":"Recorded at submission."}</span></div>}
            <p className="request-details">{request.details}</p>
            {request.hasAttachment && <a className="request-attachment" href={`/api/requests/attachment/${request.id}`} target="_blank" rel="noreferrer"><Paperclip size={14} /> {request.attachmentName || "View attachment"}</a>}
            <div className="request-route"><Route size={15} /><span>Sent by <strong>{request.requesterName}</strong></span><ArrowRight size={14} /><span>{request.assignedReviewerName ? <>Forwarded to <strong>{request.assignedReviewerName}</strong></> : <strong>{request.approvalSteps?.length?"Administrator + required reviewers":"Administrator"}</strong>}</span></div>
            {Boolean(request.approvalSteps?.length)&&(request.status==="pending"||request.approvalSteps!.some(step=>step.approvedAt))&&<div className="request-approval-steps">{request.approvalSteps!.map(step=><span key={step.key} className={step.approvedAt?'approved':''} title={step.note}>{step.approvedAt?'✓':'○'} {step.name}<small>{step.approvedAt?'Approved · '+step.approvedAt:request.status==='pending'?'Awaiting approval':request.status==='approved'?'Not required — approved by administrator':'Not approved'}</small></span>)}</div>}
            {request.status !== "pending" && <div className={`request-decision-note ${request.status}`}><span>{request.status === "approved" ? <Check size={15} /> : <XCircle size={15} />}</span><p><strong>{request.status === "approved" ? "Approved" : request.status === "rejected" ? "Rejected" : "Cancelled"}{request.reviewedByName ? ` by ${request.reviewedByName}` : ""}</strong>{request.reviewerNote && <small>{request.reviewerNote}</small>}</p></div>}
          </div>
          <div className="request-card-actions">
            {state.isAdmin && !request.approvalSteps?.length && request.status === "pending" && <label><span>Share for viewing</span><select value={pendingReviewer?.requestId === request.id ? pendingReviewer.value : request.assignedReviewerId ?? ""} disabled={saving} onChange={(event) => void assignReviewer(request.id, event.currentTarget.value)}><option value="">Administrator only</option>{state.reviewers.filter((reviewer) => reviewer.id !== request.requesterUserId).map((reviewer) => <option key={reviewer.id} value={reviewer.id}>{reviewer.displayName} · {reviewer.roleLabel}</option>)}</select></label>}
            {canReview && <button className="table-review" onClick={() => { setReviewing(request); setDecisionNote(""); setReviewLeavePaid(request.leavePaid ?? true); }}><FileCheck2 size={15} /> Review request</button>}
            {ownRequest && request.status === "pending" && <button className="request-cancel" disabled={saving} onClick={() => window.confirm("Cancel this pending request?") && void mutate({ action: "cancel", id: request.id }, "Request cancelled.")}><X size={15} /> Cancel</button>}
            {state.isAdmin && <button className="table-review" disabled={saving} onClick={()=>{if(request.isManual){showToast("Edit this request in Employees → Manual Requests to preserve its original category and payroll settings.");return;}setBothOvertime(false);setEditingRequest(request);setDraft({...blankDraft(),...request,dayType:request.dayType||"normal",reason:request.reason||"normal",attachmentBase64:""});setReviewLeavePaid(request.leavePaid??true);setCreateOpen(true);}}>{request.isManual?"Edit in Manual Requests":"Edit request"}</button>}
            {state.isAdmin && <button className="request-cancel" disabled={saving} onClick={() => void deleteRequest(request)}><Trash2 size={15} /> Delete</button>}
          </div>
        </article></Fragment>;
      })}</div> : <div className="empty-panel"><div className="empty-icon"><CalendarDays size={24} /></div><h3>No requests in this view</h3><p>{canCreate ? "Create a leave, excuse, mission, or overtime approval request." : "Requests assigned to you will appear here."}</p>{canCreate && <button className="small-primary" onClick={() => setCreateOpen(true)}><Plus size={15} /> New request</button>}</div>}
    </section>

    {createOpen && <RequestModal title={editingRequest?`Edit request #${editingRequest.id}`:"Send a new request"} description={`This written request will be recorded for ${state.employeeName} and delivered to the administrator.`} onClose={() => {setCreateOpen(false);setEditingRequest(null);setDraft(blankDraft());}}>
      <form className="modal-form" onSubmit={createRequest}>
        <div className="request-type-picker">{requestCategories.map(({type,label})=><button type="button" key={type} className={categoryFor(draft.type)===type?"active":""} onClick={()=>{setBothOvertime(false);setDraft(current=>({...current,type,dateTo:current.dateFrom,startTime:type==="overtime"?"22:00":type==="early_leave"?"17:00":["mission","friday_work"].includes(type)?"11:00":"",endTime:type==="overtime"?"23:00":["mission","friday_work"].includes(type)?"19:00":""}));}}>{typeIcon(type,18)}<span><strong>{label}</strong><small>{requestDescription(type,state)}</small></span></button>)}</div>
        {["early_leave","late_arrival"].includes(draft.type)&&<label className="field"><span>Permission type</span><select value={draft.type} onChange={e=>setDraft({...draft,type:e.target.value as EmployeeRequestType,startTime:e.target.value==="late_arrival"?"12:00":"17:00",endTime:""})}><option value="early_leave">Early departure · رحيل بدري</option><option value="late_arrival">Late arrival · قدوم متأخر</option></select></label>}
        {["overtime","early_arrival"].includes(draft.type)&&<label className="field"><span>Overtime type</span><select value={bothOvertime?"both":draft.type} onChange={e=>{setBothOvertime(e.target.value==="both");setDraft({...draft,type:e.target.value==="early_arrival"?"early_arrival":"overtime",startTime:e.target.value==="early_arrival"?"09:00":"22:00",endTime:e.target.value==="early_arrival"?"11:00":"23:00"});}}><option value="overtime">Extra · after 22:00 · ×2</option><option value="early_arrival">Early · before 11:00 · ×2.5</option>{!editingRequest&&<option value="both">Both · Early + Extra</option>}</select>{bothOvertime&&<small>Two requests will be sent together. Past dates are allowed; upcoming early work requires one day’s notice. Each needs administrator approval and can be edited separately.</small>}</label>}

        <div className="form-grid">
          {draft.type === "leave" && <><label className="field"><span>Reason</span><select value={draft.reason} onChange={e=>setDraft({...draft,reason:e.target.value as RequestDraft["reason"],leaveKind:e.target.value==="sick"?"sick_leave":"normal_leave"})}><option value="normal">Normal</option><option value="sick">Sick</option><option value="other">Other</option></select></label><label className="field"><span>Leave type</span><select value={draft.leaveKind} onChange={(event) => setDraft({ ...draft, leaveKind: event.target.value as EmployeeLeaveKind, reason:event.target.value==="sick_leave"?"sick":draft.reason==="sick"?"normal":draft.reason })}>{leaveKinds.map((kind) => <option value={kind} key={kind}>{leaveLabel(kind)}</option>)}</select></label></>}
          <label className="field wide"><span>{draft.type === "friday_exchange" ? "Friday to work" : draft.type === "leave" ? "From date" : "Request date"}</span><input required type="date" value={draft.dateFrom} onChange={(event) => setDraft({ ...draft, dateFrom: event.target.value, dateTo: draft.type === "leave" && draft.dateTo >= event.target.value ? draft.dateTo : event.target.value })} /></label>
          {["leave","friday_exchange"].includes(draft.type) && <label className="field"><span>{draft.type==="friday_exchange"?"Replacement day off":"To date"}</span><input required type="date" min={draft.type==="leave"?draft.dateFrom:undefined} value={draft.dateTo} onChange={(event) => setDraft({ ...draft, dateTo: event.target.value })} /></label>}
          {["early_leave","late_arrival"].includes(draft.type) && <label className="field"><span>{draft.type==="late_arrival"?"Arrival time":"Leaving time"}</span><input required type="time" value={draft.startTime} onChange={(event) => setDraft({ ...draft, startTime: event.target.value })} /></label>}
          {draft.type === "early_arrival" && <><label className="field"><span>Early · from</span><input required type="time" max={state.workdayStartsAt} value={draft.startTime} onChange={(event) => setDraft({ ...draft, startTime: event.target.value })} /></label><label className="field"><span>Early · to</span><input type="time" required max={state.workdayStartsAt} value={draft.endTime||state.workdayStartsAt} onChange={e=>setDraft({...draft,endTime:e.target.value})}/></label></>}
          {["mission","friday_work","overtime"].includes(draft.type) && <><label className="field"><span>{draft.type === "friday_work" ? "Friday work" : draft.type === "mission" ? "Mission" : "Overtime"} starts</span><input required type="time" value={draft.startTime} onChange={(event) => setDraft({ ...draft, startTime: event.target.value })} /></label><label className="field"><span>{draft.type === "mission" ? "Mission" : "Overtime"} ends</span><input required type="time" value={draft.endTime} onChange={(event) => setDraft({ ...draft, endTime: event.target.value })} /></label></>}
          {bothOvertime&&!editingRequest&&<><label className="field"><span>Early · from</span><input type="time" required max={state.workdayStartsAt} value={earlyTimes.startTime} onChange={e=>setEarlyTimes({...earlyTimes,startTime:e.target.value})}/></label><label className="field"><span>Early · to</span><input type="time" required max={state.workdayStartsAt} value={earlyTimes.endTime} onChange={e=>setEarlyTimes({...earlyTimes,endTime:e.target.value})}/></label></>}
          {draft.type==="mission"&&<label className="field"><span>Working day or holiday</span><select value={draft.dayType} onChange={e=>setDraft({...draft,dayType:e.target.value as RequestDraft["dayType"]})}><option value="normal">Normal working day · ×1</option><option value="holiday">Holiday · ×2</option></select></label>}
          <label className="field wide"><span>Reason & task details</span><textarea required minLength={5} rows={5} value={draft.details} onChange={(event) => setDraft({ ...draft, details: event.target.value })} placeholder={draft.type === "mission" ? "Where is the mission, for which client/project, and what work will be completed?" : draft.type === "early_arrival" ? "Describe the urgent task agreed with your manager." : "Explain the reason and all information the reviewer needs."} /></label>
          <label className="field wide"><span>Attachment <small>PDF, JPG or PNG · maximum 3 MB</small></span><input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(event) => void chooseAttachment(event.target.files?.[0])} />{draft.attachmentName && <small className="field-hint"><Paperclip size={13} /> {draft.attachmentName}</small>}</label>
        </div>
        {editingRequest && draft.type!=="friday_exchange"&&<label className="field"><span>Payroll treatment</span><select value={String(reviewLeavePaid)} onChange={e=>setReviewLeavePaid(e.target.value==="true")}><option value="true">Paid / excused</option><option value="false">Unpaid / normal deduction</option></select></label>}
        <div className="request-payroll-note">{typeIcon(draft.type, 17)}<span>{policyNote(draft, state)}</span></div>
        {!editingRequest&&quotaChecks.map((quota,index)=>quota&&<div key={index} role={quota.exceeded?"alert":"status"} className={"request-limit-notice "+(quota.blocked?"blocked":quota.exceeded?"warn":"")}><ShieldAlert size={16}/><span><strong>{quota.teamName ? quota.teamName+" · " : ""}{requestLabel(quota.type)} · {draft.dateFrom.slice(0,7)}: {quota.used}/{quota.maxRequests} used</strong><br/>{quota.blocked?"وصلت للحد الشهري — لا يمكنك إرسال طلب جديد من هذا النوع.":quota.exceeded?"تجاوزت الحد الشهري. يمكنك الإرسال وسيظهر لك وللأدمن أنه يحتاج استثناء.":(quota.maxRequests-quota.used)+" requests remaining before this submission."}</span></div>)}
        <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setCreateOpen(false)}>Cancel</button><button className="primary-button" disabled={saving||(!editingRequest&&quotaChecks.some(q=>q?.blocked))}>{saving ? "Saving…" : editingRequest?"Save changes":"Send request"}</button></div>
      </form>
    </RequestModal>}

    {reviewing && <RequestModal title={`Review request #${reviewing.id}`} description={`${reviewing.employeeName} · ${requestLabel(reviewing.type)} · ${dateLabel(reviewing.dateFrom)}`} onClose={() => setReviewing(null)}>
      <div className="request-review-summary"><span className={`request-type-icon ${reviewing.type}`}>{typeIcon(reviewing.type, 20)}</span><div><strong>{reviewing.details}</strong><p>{reviewing.type === "friday_exchange" ? `Work: ${dateLabel(reviewing.dateFrom)} · Day off: ${dateLabel(reviewing.dateTo)}` : reviewing.type === "leave" ? `${leaveLabel(reviewing.leaveKind)} · ${dateLabel(reviewing.dateFrom)} → ${dateLabel(reviewing.dateTo)}` : reviewing.startTime ? `${reviewing.startTime}${reviewing.endTime ? ` – ${reviewing.endTime}` : ""}` : ""}{reviewing.durationMinutes ? ` · ${minutesLabel(reviewing.durationMinutes)} eligible` : ""}</p></div></div>
      {reviewing.type==="mission"&&<p className="request-payroll-note">{reviewing.dayType==="holiday"?"Holiday assignment · hours ×2":"Normal working day · additional assignment hours ×1"}</p>}
      {reviewing.type==="leave"&&reviewing.reason==="other"&&<p>Absence reason: Other</p>}
      {reviewing.hasAttachment && <a className="request-attachment review" href={`/api/requests/attachment/${reviewing.id}`} target="_blank" rel="noreferrer"><Paperclip size={15} /> Open {reviewing.attachmentName || "attachment"}</a>}
      {state.isAdmin && reviewing.type !== "friday_exchange" && <label className="field"><span>Payroll treatment <small>Chosen by the reviewer</small></span><select value={reviewLeavePaid ? "paid" : "unpaid"} onChange={(event) => setReviewLeavePaid(event.target.value === "paid")}><option value="paid">Paid / excused · include eligible pay</option><option value="unpaid">Unpaid · no additional pay / normal deduction</option></select></label>}
      <label className="field"><span>Decision note <small>Visible to the employee</small></span><textarea rows={4} value={decisionNote} onChange={(event) => setDecisionNote(event.target.value)} placeholder="Add the manager's approval note, or explain the rejection." /></label>
      <div className="request-decision-actions"><button className="reject-button" disabled={saving} onClick={() => void decide("rejected")}><XCircle size={17} /> Reject</button><button className="approve-button" disabled={saving} onClick={() => void decide("approved")}><Check size={17} /> {!state.isAdmin&&reviewing.approvalSteps?.length?"Record my approval":reviewing.limitExceeded?"Approve exception & apply":"Approve & apply"}</button></div>
    </RequestModal>}
  </>;
}
