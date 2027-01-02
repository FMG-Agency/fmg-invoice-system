"use client";

import {
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock3,
  ExternalLink,
  FileText,
  Link2,
  ListOrdered,
  LoaderCircle,
  Plus,
  Pencil,
  Send,
  Trash2,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ClientPortalState, AgencyTask, TaskGridCell, TaskReference, TasksState } from "../types";
import { emptyTaskTiming, parseTaskTiming, type TaskTiming } from "../lib/task-timing";
import { cairoTaskToday, defaultTaskListScope, personalTask, selectTaskList, type TaskListScope, type TaskListStatus } from "../lib/task-list";
import { TaskTimingFields } from "./TaskTimingFields";
import styles from "./TasksPanel.module.css";

const emptyState: TasksState = {
  tasks: [],
  assignees: [],
  userId: 0,
  role: "member",
  canCreate: false,
  canViewDaily: false,
  currentDate: "",
};

type TaskDraft = {
  timing: TaskTiming;
  title: string;
  details: string;
  brief: string;
  notes: string;
  gridNotes: string;
  references: TaskReference[];
  startAt: string;
  deadlineAt: string;
  assignedUserId: number;
  assignments: {userId:number;part:string}[];
  additionalUserIds: number[];
  gridCells: TaskGridCell[];
  gridPostNotes: string[];
};

function cairoLocalParts() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

function initialSchedule() {
  const parts = cairoLocalParts();
  const pseudoCairo = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute)));
  pseudoCairo.setUTCMinutes(Math.ceil((pseudoCairo.getUTCMinutes() + 1) / 15) * 15, 0, 0);
  const deadline = new Date(pseudoCairo.getTime() + 8 * 60 * 60 * 1000);
  return { startAt: pseudoCairo.toISOString().slice(0, 16), deadlineAt: deadline.toISOString().slice(0, 16) };
}

function blankDraft(): TaskDraft {
  const schedule = initialSchedule();
  return { timing: emptyTaskTiming(), title: "", details: "", brief: "", notes: "", gridNotes: "", references: [], startAt: schedule.startAt, deadlineAt: schedule.deadlineAt, assignedUserId: 0, additionalUserIds: [], assignments: [], gridCells: [], gridPostNotes: [] };
}

function dateTimeLabel(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!match) return value || "—";
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const day = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
  const hours = Number(match[4]);
  return `${day} · ${hours % 12 || 12}:${match[5]} ${hours >= 12 ? "PM" : "AM"}`;
}

function timeOnly(value: string) {
  const match = /T(\d{2}):(\d{2})/.exec(value);
  if (!match) return "—";
  const hours = Number(match[1]);
  return `${hours % 12 || 12}:${match[2]} ${hours >= 12 ? "PM" : "AM"}`;
}

function durationLabel(minutes: number) {
  if (minutes <= 0) return "On time";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  return [days ? `${days}d` : "", hours ? `${hours}h` : "", rest ? `${rest}m` : ""].filter(Boolean).join(" ");
}

function assignedDateLabel(value: string) {
  const normalized = value.trim().replace(" ", "T");
  const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + "Z");
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("en-GB", {timeZone:"Africa/Cairo",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hour12:true}).format(date) : value || "—";
}
function statusCopy(task: AgencyTask) {
  if (task.status === "review") return "Awaiting approvals";
  if (task.status === "submitted") return task.lateMinutes ? `Submitted · ${durationLabel(task.lateMinutes)} late` : "Submitted on time";
  return task.liveLateMinutes ? `Overdue · ${durationLabel(task.liveLateMinutes)}` : "In progress";
}

function taskTouchesDate(task: AgencyTask, date: string) {
  return task.startAt.slice(0, 10) <= date && task.deadlineAt.slice(0, 10) >= date;
}

function TaskModal({ eyebrow, title, description, onClose, children }: { eyebrow: string; title: string; description: string; onClose: () => void; children: React.ReactNode }) {
  return <div className={styles.modalLayer} role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className={styles.modalCard} role="dialog" aria-modal="true" aria-label={title}>
      <header><div><span>{eyebrow}</span><h2>{title}</h2><p>{description}</p></div><button type="button" onClick={onClose} aria-label="Close"><X size={18} /></button></header>
      {children}
    </section>
  </div>;
}

export function TasksPanel({standard=false,showToast}:{standard?:boolean;showToast:(message:string)=>void}) {
  const [month,setMonth]=useState(()=>{const now=cairoLocalParts();return now.year+"-"+now.month;});
  const [listView,setListView]=useState(!standard);
  return <>
    <div className={styles.viewToolbar}>
      {!standard && <div className={styles.viewChoices} role="group" aria-label="Task view">
        <button type="button" aria-pressed={listView} onClick={()=>setListView(true)}><ListOrdered size={17}/>Task list <small>By date</small></button>
        <button type="button" aria-pressed={!listView} onClick={()=>setListView(false)}><CalendarDays size={17}/>Monthly view</button>
      </div>}
      {!listView ? <label className={styles.monthPicker}>Task month<input type="month" min="2020-01" max="2100-12" value={month} onChange={event=>{if (/^\d{4}-\d{2}$/.test(event.target.value)) setMonth(event.target.value);}}/></label> : <p>Today by default · oldest assignments first · Cairo time</p>}
    </div>
    <TaskWorkspace key={listView?"task-list":(standard?"plans":"all")+month} month={listView?"":month} listView={listView} combined={!standard} showToast={showToast}/>
  </>;
}

export function TaskWorkspace({month,showToast,plan,combined=false,listView=false}:{listView?:boolean;combined?:boolean;month:string;showToast:(message:string)=>void;plan?:{clientId:number;year:number;month:number;part:1|2;startAt:string;deadlineAt:string;designerId:number;title:string;close:()=>void;save:(request:Promise<Response>,message:string)=>Promise<void>}}) {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const endpoint=listView?"/api/tasks?view=list":month?"/api/tasks?month="+month+(combined?"&view=all":""):"/api/tasks";
  const [state, setState] = useState<TasksState>(emptyState);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [timingBusy, setTimingBusy] = useState(false);
  const [editing,setEditing]=useState<AgencyTask|null>(null);
  const [kindFilter,setKindFilter]=useState<"all"|"regular"|"plans">("all");
  const [sortDirection,setSortDirection]=useState<"asc"|"desc">(listView?"asc":"desc");
  const [listScope,setListScope]=useState<TaskListScope|null>(null);
  const [listStatus,setListStatus]=useState<TaskListStatus>("all");
  // A null selection follows today's Cairo date, including after midnight polling.
  // Explicit historical filters stay in place until the user chooses Today.
  const [listPeriod,setListPeriod]=useState<{month:string;day:string}|null>(null);
  const today=state.currentDate || cairoTaskToday();
  const listMonth=listPeriod?.month ?? today.slice(0,7);
  const listDay=listPeriod?.day ?? today;
  const daysInListMonth=new Date(Date.UTC(Number(listMonth.slice(0,4)),Number(listMonth.slice(5,7)),0)).getUTCDate();
  const listPeriodLabel=new Intl.DateTimeFormat("en-GB",{timeZone:"UTC",...(listDay?{day:"2-digit" as const}:{}),month:"long",year:"numeric"}).format(new Date(`${listDay || listMonth+"-01"}T12:00:00Z`));
  const ownerScope=listScope??defaultTaskListScope(state.role);
  const [preview,setPreview]=useState<string|null>(null);
  const [rejection,setRejection]=useState<{taskId:number;userId:number;name:string}|null>(null);
  const [revisionNote,setRevisionNote]=useState("");
  const [planOpen,setPlanOpen]=useState(false);
  const [createOpen, setCreateOpen] = useState(Boolean(plan));
  const [draft, setDraft] = useState<TaskDraft>(()=>plan?{...blankDraft(),title:plan.title,startAt:plan.startAt,deadlineAt:plan.deadlineAt,assignedUserId:plan.designerId}:blankDraft());
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [scope, setScope] = useState<"all" | "mine" | "created" | "submitted" | "review" | "assigned" | "account_review" | "admin_review">(month?"all":"mine");
  const [dailyDate, setDailyDate] = useState(() => {
    const parts = cairoLocalParts();
    return `${parts.year}-${parts.month}-${parts.day}`;
  });
  const [dailyEmployee, setDailyEmployee] = useState("all");
  const [submitting, setSubmitting] = useState<AgencyTask | null>(null);
  const [submissionMethod, setSubmissionMethod] = useState("link");
  const [submissionPart, setSubmissionPart] = useState("");
  const [submissionNotes, setSubmissionNotes] = useState("");
  const [submissionUrl, setSubmissionUrl] = useState("");
  const [employeeFilter, setEmployeeFilter] = useState("all");
  const canFilterEmployees = state.role === "administrator" || state.role === "account_manager";
  const employeeOptions = useMemo(() => {
    const people = new Map<number, {id: number; displayName: string}>();
    state.assignees.forEach(person => people.set(person.id, person));
    state.tasks.forEach(task => task.assignedUsers.forEach(person => {
      if (!people.has(person.id)) people.set(person.id, person);
    }));
    return [...people.values()].sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id - b.id);
  }, [state.assignees, state.tasks]);
  const employeeTasks = useMemo(() => !canFilterEmployees || employeeFilter === "all" ? state.tasks : state.tasks.filter(task => task.assignedUsers.some(person => person.id === Number(employeeFilter))), [state.tasks, canFilterEmployees, employeeFilter]);

  async function refresh(showError = true) {
    try {
      const response = await fetch(endpoint, { cache: "no-store" });
      const result = await response.json() as TasksState | { error?: string };
      if (!response.ok) throw new Error("error" in result && result.error ? result.error : "Could not load tasks.");
      setState(result as TasksState);
      if(plan) {
        const existing=(result as TasksState).tasks.find(task=>task.planSlot===[plan.clientId,plan.year,plan.month,plan.part].join("/"));
        if(existing) {
          const timing = parseTaskTiming(existing.timing);
          const timingLocked = timing.presetId !== null && (result as TasksState).role !== "administrator";
          const startAt = timingLocked ? existing.startAt : plan.startAt;
          const deadlineAt = timingLocked ? existing.deadlineAt : plan.deadlineAt;
          if (!timingLocked && (startAt !== existing.startAt.slice(0,16) || deadlineAt !== existing.deadlineAt.slice(0,16))) timing.mode = "manual";
          openEdit({...existing,timing,startAt,deadlineAt,assignedUserId:plan.designerId});
        }
      }
      setDailyDate((current) => current || (result as TasksState).currentDate);
    } catch (error) {
      if (showError) showToast(error instanceof Error ? error.message : "Could not load tasks.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    if(plan) return;
    const interval = window.setInterval(() => void refresh(false), 30_000);
    return () => window.clearInterval(interval);
    // The panel owns polling for task and notification freshness.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function mutate(body: Record<string, unknown>) {
    setSaving(true);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json() as TasksState | { error?: string };
      if (!response.ok) throw new Error("error" in result && result.error ? result.error : "Could not save the task.");
      setState(result as TasksState);
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not save the task.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  function openCreate() {
    setEditing(null);
    setDraft(blankDraft());
    setCreateOpen(true);
  }

  function openEdit(task:AgencyTask){
    setEditing(task);setDraft({timing:parseTaskTiming(task.timing),title:task.title,details:task.details || (task.planTask ? task.title : ""),brief:task.brief,notes:task.notes,gridNotes:task.gridNotes,references:task.references.map(r=>({...r})),startAt:task.startAt.slice(0,16),deadlineAt:task.deadlineAt.slice(0,16),assignedUserId:task.assignedUserId,additionalUserIds:task.assignedUsers.filter(a=>a.id!==task.assignedUserId).map(a=>a.id),assignments:task.assignedUsers.map(a=>({userId:a.id,part:a.part||""})),gridCells:[...task.gridCells],gridPostNotes:[...task.gridPostNotes]});setCreateOpen(true);
  }

  async function createTask(event: React.FormEvent) {
    event.preventDefault();
    if (timingBusy || saving) return;
    const references = draft.references.filter((reference) => reference.url.trim()).map((reference) => ({ label: reference.label.trim(), url: reference.url.trim() }));
    if(plan) {
      setSaving(true);
      try {
        await plan.save(fetch("/api/client-portal",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"schedule",clientId:plan.clientId,year:plan.year,month:plan.month,part:plan.part,designerId:draft.assignedUserId,startAt:draft.startAt,deadlineAt:draft.deadlineAt,data:{...draft,references}})}),"Monthly task assigned.");
        plan.close();
      } catch { /* Parent displays the error. */ } finally {setSaving(false);}
      return;
    }
    const done = await mutate({ action: editing?"update":"create", ...(editing?{id:editing.id}:{}), data: { ...draft, references } });
    if (!done) return;
    setCreateOpen(false);
    if(!editing)setScope("created");
    showToast(editing?"Task updated and the assigned team notified.":"Task assigned and the selected team members have been notified.");
    setEditing(null);
  }

  async function submitTask(event: React.FormEvent) {
    event.preventDefault();
    if (!submitting) return;
    const done = await mutate({ action: "submit", id: submitting.id, submissionUrl: submissionMethod === "link" ? submissionUrl.trim() : "", submissionMethod, submissionNotes, submissionPart });
    if (!done) return;
    setSubmitting(null);
    setSubmissionUrl("");
    showToast("Your part was submitted. Completion requires the sender and administrator approvals.");
  }

  function updateReference(index: number, key: keyof TaskReference, value: string) {
    setDraft((current) => ({ ...current, references: current.references.map((reference, refIndex) => refIndex === index ? { ...reference, [key]: value } : reference) }));
  }

  const dateTasks = useMemo(() => selectTaskList(employeeTasks,{userId:state.userId,scope:"all",status:"all",kind:"all",order:"asc",...(listView?{date:{month:listMonth,day:listDay}}:{})}),[employeeTasks,state.userId,listView,listMonth,listDay]);
  const ownedTasks = useMemo(() => selectTaskList(dateTasks,{userId:state.userId,scope:ownerScope,status:"all",kind:"all",order:"asc"}),[dateTasks,state.userId,ownerScope]);
  const stats = useMemo(() => {
    const currentDate = state.currentDate;
    const relevant = listView ? (ownerScope === "mine" ? ownedTasks.map(task=>personalTask(task,state.userId)) : ownedTasks) : state.role === "member" ? employeeTasks.map(task=>personalTask(task,state.userId)) : employeeTasks;
    return {
      mine: listView ? relevant.filter(task=>task.status==="assigned").length : employeeTasks.filter((task) => task.assignedUsers.some(a => a.id === state.userId) && personalTask(task,state.userId).status === "assigned").length,
      dueToday: relevant.filter((task) => taskTouchesDate(task, currentDate) && task.status === "assigned").length,
      submittedToday: relevant.filter((task) => task.submittedAt.slice(0, 10) === currentDate).length,
      overdue: relevant.filter((task) => task.status === "assigned" && task.liveLateMinutes > 0).length,
    };
  }, [state,employeeTasks,listView,ownerScope,ownedTasks]);

  const filteredTasks = useMemo(() => listView ? selectTaskList(dateTasks,{userId:state.userId,scope:ownerScope,status:listStatus,kind:kindFilter,order:sortDirection}) : employeeTasks.filter((task) => {
    if(kindFilter==="plans"&&!task.planTask||kindFilter==="regular"&&task.planTask)return false;
    if(scope==="assigned")return task.status==="assigned";
    if(scope==="account_review")return task.status==="review"&&!task.creatorApproval;
    if(scope==="admin_review")return task.status==="review"&&Boolean(task.creatorApproval);
    if (scope === "review") return task.status==="review";
    if (scope === "mine") return task.assignedUsers.some(a => a.id === state.userId);
    if (scope === "created") return task.createdByUserId === state.userId;
    if (scope === "submitted") return (state.role === "member" ? personalTask(task,state.userId) : task).status === "submitted";
    return true;
  }).sort((a,b)=>(sortDirection==="desc"?-1:1)*(a.createdAt.localeCompare(b.createdAt)||a.id-b.id)), [scope,state,employeeTasks,kindFilter,sortDirection,listView,ownerScope,listStatus,dateTasks]);

  const dailyTasks = useMemo(() => state.tasks.filter((task) => taskTouchesDate(task, dailyDate) && (dailyEmployee === "all" || task.assignedUsers.some(a => a.id === Number(dailyEmployee)))).map(task => dailyEmployee === "all" ? task : personalTask(task, Number(dailyEmployee))), [dailyDate, dailyEmployee, state.tasks]);
  const dailyGroups = useMemo(() => {
    const groups = new Map<number, { name: string; role: string; tasks: AgencyTask[] }>();
    dailyTasks.forEach((task) => task.assignedUsers.filter(a => dailyEmployee === "all" || a.id === Number(dailyEmployee)).forEach((assignee) => {
      const group = groups.get(assignee.id) ?? { name: assignee.displayName, role: assignee.roleLabel, tasks: [] };
      group.tasks.push(personalTask(task, assignee.id));
      groups.set(assignee.id, group);
    }));
    return [...groups.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
  }, [dailyTasks, dailyEmployee]);

  async function deleteTask(task: AgencyTask) {
    if (!window.confirm(`Delete “${task.title}” for all assigned employees? This cannot be undone.`)) return;
    if (await mutate({action:"delete",id:task.id})) {
      setExpanded(current => { const next = new Set(current); next.delete(task.id); return next; });
      showToast("Task deleted.");
    }
  }

  function toggleTask(id: number) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  return <div ref={workspaceRef} className={`${styles.workspace} ${listView?styles.chronological:""}`}>
    {!plan && <>
    {month && !combined ? <PlanCalendar month={month} tasks={employeeTasks} loading={loading} onOpen={id=>{
      setScope("all");setExpanded(current=>new Set(current).add(id));
      requestAnimationFrame(()=>workspaceRef.current?.querySelector(`[id="task-${id}"]`)?.scrollIntoView({block:"center",behavior:"smooth"}));
    }}/> : <section className={styles.hero}>
      <div className={styles.heroCopy}><span><CheckCircle2 size={14} /> FMG TASK FLOW</span><h2>{listView?"Your work, in order.":"This month’s tasks, in one place."}</h2><p>{listView?"Start with today’s assignments. Choose a month or day to revisit regular tasks and monthly plans, oldest first.":"Assign detailed work, keep every reference together, and measure delivery against the exact deadline."}</p></div>
      {state.canCreate && <div className={styles.assignActions}><button type="button" className={styles.createButton} onClick={openCreate}><Plus size={17} /> Assign a task</button><button type="button" className={styles.createButton} onClick={()=>setPlanOpen(true)}><CalendarDays size={17}/> Assign plan task</button></div>}
      <div className={styles.stats}>
        <article><span><UserRound size={18} /></span><div><small>{listView?"OPEN IN THIS LIST":"MY OPEN TASKS"}</small><strong>{stats.mine}</strong></div></article>
        <article><span><CalendarDays size={18} /></span><div><small>OPEN TODAY</small><strong>{stats.dueToday}</strong></div></article>
        <article><span><Check size={18} /></span><div><small>SUBMITTED TODAY</small><strong>{stats.submittedToday}</strong></div></article>
        <article className={stats.overdue ? styles.dangerStat : ""}><span><Clock3 size={18} /></span><div><small>OVERDUE</small><strong>{stats.overdue}</strong></div></article>
      </div>
    </section>}

    {!month && !listView && state.canViewDaily && <section className={styles.dailyPanel}>
      <header><div><span>DAILY DELIVERY BOARD</span><h2>Who is working on what?</h2><p>The date starts on today in Cairo. Multi-day tasks stay visible on every active day.</p></div><div className={styles.dailyFilters}><label><CalendarDays size={15} /><span>Day</span><input type="date" value={dailyDate} onChange={(event) => setDailyDate(event.target.value)} /></label><label><UsersRound size={15} /><span>Employee</span><select value={dailyEmployee} onChange={(event) => setDailyEmployee(event.target.value)}><option value="all">All team members</option>{state.assignees.map((assignee) => <option key={assignee.id} value={assignee.id}>{assignee.displayName}</option>)}</select></label></div></header>
      <div className={styles.dailySummary}><span><strong>{dailyTasks.length}</strong> tasks</span><span><strong>{dailyTasks.filter((task) => task.status === "submitted").length}</strong> submitted</span><span><strong>{dailyTasks.filter((task) => task.status === "assigned").length}</strong> not submitted</span><span><strong>{dailyTasks.filter((task) => task.liveLateMinutes > 0 && task.status === "assigned").length}</strong> overdue</span></div>
      {dailyGroups.length ? <div className={styles.dailyGroups}>{dailyGroups.map(([userId, group]) => <article key={userId} className={styles.dailyPerson}>
        <header><span className={styles.personAvatar}>{group.name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span><div><h3>{group.name}</h3><p>{group.role}</p></div><strong>{group.tasks.filter((task) => task.status === "submitted").length}/{group.tasks.length} delivered</strong></header>
        <div>{group.tasks.map((task) => <button key={task.id} type="button" onClick={() => { toggleTask(task.id); workspaceRef.current?.querySelector(`[id="task-${task.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }}><span className={task.status === "submitted" ? styles.doneDot : task.liveLateMinutes ? styles.lateDot : styles.openDot} /><span><strong>{task.title}</strong><small>{timeOnly(task.startAt)} → {timeOnly(task.deadlineAt)}</small></span><em className={task.status === "submitted" ? styles.doneText : task.liveLateMinutes ? styles.lateText : styles.openText}>{statusCopy(task)}</em></button>)}</div>
      </article>)}</div> : <div className={styles.emptyDaily}><CalendarDays size={28} /><strong>No tasks scheduled for this selection.</strong><span>Choose another day or employee, or assign a new task.</span></div>}
    </section>}

    <section className={styles.taskPanel}>
      <header><div><span>{listView?"YOUR TASK LIST":combined?"MONTHLY TASK WORKSPACE":month?"MONTHLY PLANS":"TASK WORKSPACE"}</span><h2>{listView?(ownerScope==="created"?"Assigned by me":ownerScope==="mine"?"Assigned to me":"All task assignments"):combined?"Tasks · "+month:month?"Plan deliveries":state.canViewDaily ? "All task details" : "Your tasks"}</h2><p>{listView?"Filter by assignment date. Open any task to follow its details, delivery and reviews.":"Open a task to see its brief, grid direction, references, and submission status."}</p></div>{listView?<div className={styles.scopeFilters} role="group" aria-label="Task ownership">
        <button type="button" aria-pressed={ownerScope==="mine"} className={ownerScope==="mine"?styles.activeFilter:""} onClick={()=>setListScope("mine")}>Assigned to me <span>{dateTasks.filter(task=>task.assignedUsers.some(a=>a.id===state.userId)).length}</span></button>
        {(state.canCreate||state.tasks.some(task=>task.createdByUserId===state.userId))&&<button type="button" aria-pressed={ownerScope==="created"} className={ownerScope==="created"?styles.activeFilter:""} onClick={()=>setListScope("created")}>Assigned by me <span>{dateTasks.filter(task=>task.createdByUserId===state.userId).length}</span></button>}
        {(state.canCreate||state.canViewDaily)&&<button type="button" aria-pressed={ownerScope==="all"} className={ownerScope==="all"?styles.activeFilter:""} onClick={()=>setListScope("all")}>All accessible <span>{dateTasks.length}</span></button>}
      </div>:<div className={styles.scopeFilters}>
        <button className={scope === "mine" ? styles.activeFilter : ""} onClick={() => setScope("mine")}>Assigned to me <span>{employeeTasks.filter((task) => task.assignedUsers.some(a => a.id === state.userId)).length}</span></button>
        {state.canCreate && <button className={scope === "created" ? styles.activeFilter : ""} onClick={() => setScope("created")}>Created by me <span>{employeeTasks.filter((task) => task.createdByUserId === state.userId).length}</span></button>}
        {(month || state.canViewDaily) && <button className={scope === "all" ? styles.activeFilter : ""} onClick={() => setScope("all")}>All <span>{employeeTasks.length}</span></button>}
        <button className={scope==="assigned"?styles.activeFilter:""} onClick={()=>setScope("assigned")}>In progress</button><button className={scope==="account_review"?styles.activeFilter:""} onClick={()=>setScope("account_review")}>1 · Account Manager review</button><button className={scope==="admin_review"?styles.activeFilter:""} onClick={()=>setScope("admin_review")}>2 · Administrator review</button>
        <button className={scope === "review" ? styles.activeFilter : ""} onClick={()=>setScope("review")}>Awaiting approvals <span>{employeeTasks.filter(task=>task.status==="review").length}</span></button>
        <button className={scope === "submitted" ? styles.activeFilter : ""} onClick={() => setScope("submitted")}>Submitted <span>{employeeTasks.filter((task) => (state.role === "member" ? personalTask(task,state.userId) : task).status === "submitted").length}</span></button>
      </div>}</header>

      {listView&&<div className={styles.assignmentDates} role="group" aria-label="Assignment date filters">
        <div className={styles.dateSummary}><CalendarDays size={19}/><div><small>ASSIGNMENT DATE · CAIRO</small><strong>{listPeriodLabel}</strong></div></div>
        <label>Month<input aria-label="Assignment month" type="month" min="2020-01" max="2100-12" value={listMonth} onChange={event=>{if (/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value)) setListPeriod({month:event.target.value,day:""});}}/></label>
        <label>Day<select aria-label="Assignment day" value={listDay} onChange={event=>setListPeriod({month:listMonth,day:event.target.value})}><option value="">All days</option>{Array.from({length:daysInListMonth},(_,index)=>{const day=String(index+1).padStart(2,"0");return <option key={day} value={`${listMonth}-${day}`}>{day}</option>;})}</select></label>
        <button type="button" aria-pressed={listDay===today} onClick={()=>setListPeriod(null)}>Today</button>
      </div>}
      <div className={`${styles.dailyFilters} ${styles.listFilters}`} data-auto-reload-safe-input="true">
        {canFilterEmployees && <label><UsersRound size={15}/><span>Employee</span><select aria-label="Filter tasks by employee" value={employeeFilter} onChange={event=>setEmployeeFilter(event.currentTarget.value)}><option value="all">All employees</option>{employeeOptions.map(person=><option key={person.id} value={person.id}>{person.displayName}</option>)}</select></label>}
        {listView&&<label>Status<select aria-label="Task status" value={listStatus} onChange={e=>setListStatus(e.target.value as TaskListStatus)}><option value="all">All statuses</option><option value="assigned">In progress</option><option value="review">Awaiting approvals</option><option value="account_review">1 · Account Manager review</option><option value="admin_review">2 · Administrator review</option><option value="submitted">Completed / delivered</option></select></label>}
        <label>Task type<select value={kindFilter} onChange={e=>setKindFilter(e.target.value as typeof kindFilter)}><option value="all">All tasks</option><option value="regular">Regular tasks</option><option value="plans">Monthly plan tasks</option></select></label><label>Order<select value={sortDirection} onChange={e=>setSortDirection(e.target.value as typeof sortDirection)}><option value="asc">Oldest first</option><option value="desc">Newest first</option></select></label><span className={listView?styles.listCount:undefined}><strong>{filteredTasks.length}</strong> tasks shown{listView?(listDay?" · selected day":" · selected month"):""}</span>
      </div>
      {loading ? <div className={styles.loading}><LoaderCircle size={28} /><strong>Loading tasks…</strong></div> : filteredTasks.length ? <div className={styles.taskList}>{filteredTasks.map((task,index) => {
        const open = expanded.has(task.id);
        const mine = task.assignedUsers.some(person => person.id === state.userId);
        const displayTask = mine && (!listView||ownerScope==="mine") ? personalTask(task,state.userId) : task;
        return <article id={`task-${task.id}`} key={task.id} className={`${styles.taskCard} ${task.planTask ? styles.planCard : ""} ${displayTask.liveLateMinutes && displayTask.status === "assigned" ? styles.overdueCard : ""}`}>
          <button type="button" className={styles.taskToggle} onClick={() => toggleTask(task.id)} aria-expanded={open}>
            <span className={`${displayTask.status === "submitted" ? styles.doneIcon : displayTask.liveLateMinutes ? styles.lateIcon : styles.progressIcon} ${listView?styles.listNumber:""}`}>{listView?String(index+1).padStart(2,"0"):displayTask.status === "submitted" ? <CheckCircle2 size={18} /> : <Clock3 size={18} />}</span>
            <span className={styles.taskIdentity}><small>{task.planTask && <b className={styles.planBadge}>Client plan</b>} #{String(task.id).padStart(4, "0")} · {task.assignedUsers.map(a => a.displayName).join(", ")}</small><strong>{task.title}</strong><em>Assigned by {task.createdByName} · {task.status === "submitted" ? "Completed" : task.status==="review" ? (task.creatorApproval?"Stage 2 · Administrator review":"Stage 1 · Account Manager review") : `${task.submissions.length}/${task.assignedUsers.length} delivered`}{mine && displayTask.status === "submitted" && task.status !== "submitted" ? " · Your part is done — waiting for teammates" : ""}</em>{listView&&<span className={styles.mobileTaskMeta}><span>Assigned {assignedDateLabel(task.createdAt)}</span><span>Due {dateTimeLabel(task.deadlineAt)}</span><b>{statusCopy(displayTask)}</b></span>}</span>
            <span className={styles.schedule}><small>{listView?"ASSIGNED":"START"}</small><strong>{listView?assignedDateLabel(task.createdAt):dateTimeLabel(task.startAt)}</strong></span>
            <span className={styles.schedule}><small>DEADLINE</small><strong>{dateTimeLabel(task.deadlineAt)}</strong></span>
            <span className={`${styles.statusBadge} ${displayTask.status === "submitted" ? styles.doneText : displayTask.liveLateMinutes ? styles.lateText : styles.openText}`}>{statusCopy(displayTask)}</span>
            <span className={styles.expandLabel}>{open ? "Hide" : "Details"}<ChevronDown className={open ? styles.rotated : ""} size={16} /></span>
          </button>
          {open && <div className={styles.taskDetails}>
            <div className={styles.detailGrid}>
              {listView&&<section><span><CalendarDays size={14}/> SCHEDULE</span><p>Start: {dateTimeLabel(task.startAt)}</p><p>Deadline: {dateTimeLabel(task.deadlineAt)}</p></section>}
              <section><span><FileText size={14} /> TASK DETAILS</span><p>{task.details || "No extra details."}</p></section>
              {task.timing?.presetId && <section><span><Clock3 size={14} /> TASK TIMING</span><p>{task.timing.presetName} · {durationLabel(task.timing.durationMinutes || 0)}</p><p>{task.timing.mode === "duration" ? "Deadline calculated from the start · continuous hours" : "Deadline adjusted manually"}</p></section>}
              {task.notes && <section><span><FileText size={14} /> NOTES</span><p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{task.notes}</p></section>}
              <section><span><FileText size={14} /> BRIEF</span><p>{task.brief || "No brief added."}</p></section>
              {(task.gridCells.length > 0 || task.gridNotes) && <section><span><FileText size={14} /> INSTAGRAM GRID</span><div className={styles.instagramGrid} dir="ltr">{task.gridCells.map((cell, index) => <div key={index} style={{gridRow: Math.ceil(task.gridCells.length / 3) - Math.floor(index / 3), gridColumn: 3 - index % 3}} className={styles.gridCell} data-kind={cell}><small>#{index + 1}</small><strong>{cell === "design" ? "▧" : cell === "carousel" ? "▣" : "▶"}</strong><span>{cell}</span>{task.gridPostNotes?.[index] && <p className={styles.postNote}><b>Note</b>{task.gridPostNotes[index]}</p>}</div>)}</div>{task.gridNotes && <p>{task.gridNotes}</p>}</section>}
              <section><span><Link2 size={14} /> REFERENCES · {task.references.length}</span>{task.references.length ? <div className={styles.referenceList}>{task.references.map((reference, index) => <a key={`${reference.url}-${index}`} href={reference.url} target="_blank" rel="noopener noreferrer"><span>{reference.label || `Reference ${index + 1}`}</span><ExternalLink size={13} /></a>)}</div> : <p>No references added.</p>}</section>
            </div>
            {!!task.revisions?.length && <section className={styles.revisions}><h3>Requested changes</h3>{task.revisions.map((revision,index)=><article key={index}><strong>{revision.reviewer} · {revision.date}</strong><small>For {task.assignedUsers.find(person=>person.id===revision.userId)?.displayName || "previous assignee"}</small><p>{revision.note}</p></article>)}</section>}
            <section className={styles.deliveries}><h3>Employee deliveries · {task.submissions.length}/{task.assignedUsers.length}</h3>
              {task.status === "submitted" && !task.submissions.length ? <p>Previously completed task · historical shared delivery by {task.submittedByName || "the team"} on {dateTimeLabel(task.submittedAt)}. Individual delivery times were not recorded.</p> : task.assignedUsers.map(person => {
                const delivery = task.submissions.find(item => item.userId === person.id);
                return <article key={person.id}><header><strong>{person.displayName}</strong><span>{delivery ? "Delivered" : "Pending"}</span></header><p>{person.part || person.roleLabel}</p>
                  {delivery ? <><p><strong>{delivery.part || "Assigned part"}</strong></p><p>{dateTimeLabel(delivery.submittedAt)} · {delivery.lateMinutes ? `${durationLabel(delivery.lateMinutes)} late` : "On time"}</p><p>Delivery: {delivery.method === "flash_drive" ? "Flash drive / USB" : delivery.method === "other" ? "Other" : "Link"}</p>{delivery.notes && <p>{delivery.notes}</p>}{delivery.url && <div className={styles.deliveryActions}><button type="button" onClick={()=>setPreview(delivery.url)}>Preview</button><a href={delivery.url} target="_blank" rel="noopener noreferrer">Open link ↗</a></div>}
                  {((state.role==="administrator" && Boolean(task.creatorApproval)) || task.createdByUserId===state.userId) && <button type="button" className={styles.rejectButton} disabled={saving} onClick={()=>{setRevisionNote("");setRejection({taskId:task.id,userId:person.id,name:person.displayName});}}>Reject / request changes</button>}</> : <p>{task.liveLateMinutes ? `Overdue by ${durationLabel(task.liveLateMinutes)}` : "Waiting for delivery"}</p>}
                </article>;
              })}
            </section>
            {task.reviewRequired && <section className={styles.deliveries}><h3>Completion approvals</h3>
              <p>1 · Account Manager / sender: {task.creatorApproval || "Pending"}</p><p>2 · Administrator: {!task.creatorApproval?"Waiting for stage 1":task.adminApproval || "Pending"}</p>
              {task.status==="review" && task.createdByUserId===state.userId && !task.creatorApproval && <button className={styles.saveButton} disabled={saving} onClick={()=>void mutate({action:"approve",id:task.id,role:"creator"})}>Approve as task sender</button>}
              {task.status==="review" && state.role==="administrator" && Boolean(task.creatorApproval) && !task.adminApproval && <button className={styles.saveButton} disabled={saving} onClick={()=>void mutate({action:"approve",id:task.id,role:"admin"})}>Approve as administrator</button>}
            </section>}
            <footer>{(state.role === "administrator" || task.createdByUserId===state.userId)&&<button type="button" disabled={saving} onClick={()=>openEdit(task)}><Pencil size={14}/> Edit task</button>}{state.role === "administrator" && <button type="button" className={styles.deleteTaskButton} disabled={saving} onClick={() => void deleteTask(task)}><Trash2 size={14} /> Delete task</button>}
              {task.status === "submitted" && !task.submissions.length && task.submissionUrl && <a href={task.submissionUrl} target="_blank" rel="noopener noreferrer">Open historical submitted link</a>}
              {task.status === "assigned" && mine && !task.submissions.some(item=>item.userId===state.userId) && <button type="button" onClick={() => { setSubmitting(task); setSubmissionUrl(""); setSubmissionMethod("link"); setSubmissionNotes(""); setSubmissionPart(task.assignedUsers.find(person=>person.id===state.userId)?.part || ""); }}><Send size={14} /> Submit my part</button>}
            </footer>
          </div>}
        </article>;
      })}</div> : <div className={styles.emptyTasks}><CheckCircle2 size={30} /><strong>No tasks in this view.</strong><span>{listView?"Choose another assignment month or day, or adjust the employee, status and task type filters.":"Assigned work and completed submissions will appear here."}</span></div>}
    </section>

    </>}
    {preview && <TaskModal eyebrow="SUBMITTED WORK" title="Delivery preview" description="If the website blocks embedded previews, use Open link to review it." onClose={()=>setPreview(null)}>
      <div className={styles.previewActions}><a href={preview} target="_blank" rel="noopener noreferrer">Open link ↗</a></div>
      <iframe className={styles.deliveryPreview} src={preview} title="Submitted task preview" sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer"/>
    </TaskModal>}
    {rejection && <TaskModal eyebrow="REQUEST CHANGES" title={"Return work to "+rejection.name} description="Describe the changes required before the employee submits again." onClose={()=>!saving && setRejection(null)}>
      <form className={styles.taskForm} onSubmit={async event=>{event.preventDefault();if(await mutate({action:"reject",id:rejection.taskId,userId:rejection.userId,note:revisionNote})){setRejection(null);showToast("Changes sent to the employee. A new submission and both approvals are required.");}}}>
        <label>Required changes<textarea required minLength={3} maxLength={5000} rows={6} value={revisionNote} onChange={event=>setRevisionNote(event.target.value)}/></label>
        <footer><button type="button" className={styles.cancelButton} disabled={saving} onClick={()=>setRejection(null)}>Cancel</button><button className={styles.saveButton} disabled={saving || revisionNote.trim().length<3}>Reject and send changes</button></footer>
      </form>
    </TaskModal>}
    {planOpen && <PlanTaskLauncher showToast={showToast} close={()=>setPlanOpen(false)}/>}
    {createOpen && <TaskModal eyebrow={editing?"EDIT TASK":"ASSIGN NEW WORK"} title={editing?"Edit task":"Create a detailed task"} description={editing ? "Update the task brief, notes, grid and schedule. Existing deliveries stay recorded." : state.role === "account_manager" ? "Account Managers can assign to the team, excluding administrators and Operation Managers." : "Choose any internal user, define the work, and set an exact start and deadline."} onClose={() => {if(!saving && !timingBusy){setCreateOpen(false);plan?.close();}}}>
      <form className={styles.taskForm} onSubmit={(event) => void createTask(event)}>
        <div className={styles.formGrid}>
          <>
          <label><span>Assign to</span><select required value={draft.assignedUserId || ""} onChange={(event) => {
            // A workspace dirty-state update can defer this updater until after
            // React restores the controlled select. Capture the choice now.
            const assignedUserId = Number(event.currentTarget.value);
            setDraft((current) => ({ ...current, assignedUserId }));
          }}><option value="" disabled>Select a team member</option>{state.assignees.map((assignee) => <option key={assignee.id} value={assignee.id}>{assignee.displayName} · {assignee.employeeTitle || assignee.roleLabel}</option>)}</select></label>
          <div className={styles.teamEditor}>{draft.additionalUserIds.map((id,index) => <div key={index}><label><span>Additional employee {index + 1}</span><select required value={id || ""} onChange={event => {
            const assignedUserId = Number(event.currentTarget.value);
            setDraft(current => ({...current, additionalUserIds:current.additionalUserIds.map((value,i)=>i===index?assignedUserId:value)}));
          }}><option value="" disabled>Select a team member</option>{state.assignees.filter(a => a.id !== draft.assignedUserId && (!draft.additionalUserIds.includes(a.id) || a.id===id)).map(a=><option key={a.id} value={a.id}>{a.displayName}</option>)}</select></label><button type="button" aria-label={`Remove employee ${index+1}`} onClick={()=>setDraft(current=>({...current,additionalUserIds:current.additionalUserIds.filter((_,i)=>i!==index)}))}><X size={15}/></button></div>)}<button type="button" disabled={draft.additionalUserIds.length >= state.assignees.length-1} onClick={()=>setDraft(current=>({...current,additionalUserIds:[...current.additionalUserIds,0]}))}><Plus size={15}/> Assign another employee</button></div>
          {[...new Set([draft.assignedUserId,...draft.additionalUserIds])].filter(Boolean).map(userId => <label key={userId}><span>{state.assignees.find(person=>person.id===userId)?.displayName} · Assigned part <small>Optional</small></span><input maxLength={300} placeholder="Design, video, copywriting…" value={draft.assignments.find(item=>item.userId===userId)?.part || ""} onChange={event=>setDraft(current=>({...current,assignments:[...current.assignments.filter(item=>item.userId!==userId),{userId,part:event.target.value}]}))} /></label>)}
          </>
          <label><span>Task title</span><input required minLength={2} maxLength={200} value={draft.title} onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))} placeholder="Example: September grid – Part 1" /></label>
          <TaskTimingFields startAt={draft.startAt} deadlineAt={draft.deadlineAt} timing={draft.timing} existingPreset={Boolean(editing?.timing?.presetId)} disabled={saving} onBusyChange={setTimingBusy} onChange={schedule => setDraft(current => ({...current,...schedule}))}/>
          <label className={styles.wide}><span>Task details</span><textarea required minLength={3} rows={4} value={draft.details} onChange={(event) => setDraft((current) => ({ ...current, details: event.target.value }))} placeholder="Write exactly what needs to be delivered…" /></label>
          <label className={styles.wide}><span>Notes / text <small>Optional</small></span><textarea rows={4} maxLength={10000} value={draft.notes} onChange={event=>setDraft(current=>({...current,notes:event.target.value}))} placeholder="Write any additional text or notes for the team…" /></label>
          <label><span>Brief <small>Optional</small></span><textarea rows={4} value={draft.brief} onChange={(event) => setDraft((current) => ({ ...current, brief: event.target.value }))} placeholder="Objectives, tone, audience, or key message…" /></label>
          <label><span>Grid / layout direction <small>Optional</small></span><textarea rows={4} value={draft.gridNotes} onChange={(event) => setDraft((current) => ({ ...current, gridNotes: event.target.value }))} placeholder="Describe the grid or visual layout…" /></label>
        </div>
        <section className={styles.gridEditor}><label className={styles.gridToggle}><input type="checkbox" checked={draft.gridCells.length>0} onChange={event=>setDraft(current=>({...current,gridCells:event.target.checked?Array(9).fill("design"):[],gridPostNotes:event.target.checked?Array(9).fill(""):[]}))}/> Add Instagram grid <small>Optional</small></label>{draft.gridCells.length>0 && <><p>Post 1 starts at the bottom right. Continue to the left, then move up to the next row.</p><div className={styles.instagramGrid} dir="ltr">{draft.gridCells.map((cell,index)=><div key={index} style={{gridRow: Math.ceil(draft.gridCells.length / 3) - Math.floor(index / 3), gridColumn: 3 - index % 3}} className={styles.gridCell} data-kind={cell}><small>Post {index+1}</small><strong aria-hidden="true">{cell === "design" ? "▧" : cell === "carousel" ? "▣" : "▶"}</strong><select aria-label={`Post ${index+1} content type`} value={cell} onChange={event=>{const contentType=event.currentTarget.value as TaskGridCell;setDraft(current=>({...current,gridCells:current.gridCells.map((value,i)=>i===index?contentType:value)}));}}><option value="design">Design</option><option value="carousel">Carousel</option><option value="video">Video</option></select><label className={styles.postNoteInput}><span>Note <small>Optional</small></span><textarea aria-label={`Post ${index+1} note`} rows={3} maxLength={2000} value={draft.gridPostNotes[index] || ""} onChange={event=>setDraft(current=>({...current,gridPostNotes:current.gridCells.map((_,i)=>i===index?event.target.value:current.gridPostNotes[i] || "")}))} placeholder="Write a note for this post…" /></label></div>)}</div><div className={styles.gridButtons}><button type="button" disabled={draft.gridCells.length>=36} onClick={()=>setDraft(current=>({...current,gridCells:[...current.gridCells,"design","design","design"],gridPostNotes:[...current.gridPostNotes,"","",""]}))}>Add top row</button><button type="button" disabled={draft.gridCells.length<=3} onClick={()=>setDraft(current=>({...current,gridCells:current.gridCells.slice(0,-3),gridPostNotes:current.gridPostNotes.slice(0,-3)}))}>Remove top row</button></div></>}</section>
        <section className={styles.referencesEditor}><header><div><Link2 size={16} /><span><strong>References</strong><small>Add one link or several — all optional.</small></span></div><button type="button" onClick={() => setDraft((current) => ({ ...current, references: [...current.references, { label: "", url: "" }] }))}><Plus size={14} /> Add reference</button></header>
          {draft.references.length ? <div>{draft.references.map((reference, index) => <div className={styles.referenceRow} key={index}><span>{index + 1}</span><input value={reference.label} onChange={(event) => updateReference(index, "label", event.target.value)} placeholder="Reference name" /><input required type="url" value={reference.url} onChange={(event) => updateReference(index, "url", event.target.value)} placeholder="https://…" /><button type="button" onClick={() => setDraft((current) => ({ ...current, references: current.references.filter((_, refIndex) => refIndex !== index) }))} aria-label={`Remove reference ${index + 1}`}><X size={14} /></button></div>)}</div> : <p>No references added yet.</p>}
        </section>
        <footer><button type="button" className={styles.cancelButton} onClick={() => {setCreateOpen(false);plan?.close();}} disabled={saving || timingBusy}>Cancel</button><button className={styles.saveButton} disabled={loading || saving || timingBusy || !draft.assignedUserId}>{saving ? <><LoaderCircle size={16} /> Saving…</> : <><Send size={16} /> {editing?"Save changes":"Assign & notify"}</>}</button></footer>
      </form>
    </TaskModal>}

    {submitting && <TaskModal eyebrow="TASK DELIVERY" title={`Submit “${submitting.title}”`} description="Submit only your assigned part. Your delivery time and lateness are recorded independently." onClose={() => !saving && setSubmitting(null)}>
      <form className={styles.submitForm} onSubmit={(event) => void submitTask(event)}>
        <div className={styles.submitSummary}><span><Clock3 size={17} /></span><div><small>DEADLINE</small><strong>{dateTimeLabel(submitting.deadlineAt)}</strong><p>{submitting.liveLateMinutes ? `Currently ${durationLabel(submitting.liveLateMinutes)} late` : "Still within the deadline"}</p></div></div>
        <label><span>Your delivered part</span><input required maxLength={300} value={submissionPart} onChange={event=>setSubmissionPart(event.target.value)} placeholder="For example: final designs or edited video" /></label>
        <label><span>Delivery method</span><select value={submissionMethod} onChange={event=>{setSubmissionMethod(event.target.value); setSubmissionUrl("");}}><option value="link">Link</option><option value="flash_drive">Flash drive / USB</option><option value="other">Other delivery method</option></select></label>
        {submissionMethod === "link" && <label><span>Completed work link <small>Optional</small></span><div><Link2 size={16} /><input type="url" value={submissionUrl} onChange={(event) => setSubmissionUrl(event.target.value)} placeholder="https://drive.google.com/…" /></div></label>}
        <label><span>Delivery notes {submissionMethod !== "other" && <small>Optional</small>}</span><textarea required={submissionMethod === "other"} maxLength={2000} value={submissionNotes} onChange={event=>setSubmissionNotes(event.target.value)} placeholder="For example: handed the USB drive to the Production Manager" /></label>
        <p className={styles.confirmNote}><CheckCircle2 size={15} /> Your submission completes only your part. Teammates can continue submitting theirs. The shared task closes after everyone delivers. Times use Cairo time.</p>
        <footer><button type="button" className={styles.cancelButton} onClick={() => setSubmitting(null)} disabled={saving}>Back</button><button className={styles.saveButton} disabled={saving}>{saving ? <><LoaderCircle size={16} /> Submitting…</> : <><CheckCircle2 size={16} /> Confirm submission</>}</button></footer>
      </form>
    </TaskModal>}
  </div>;
}

function PlanCalendar({month,tasks,loading,onOpen}:{month:string;tasks:AgencyTask[];loading:boolean;onOpen:(id:number)=>void}) {
  const [year,number]=month.split("-").map(Number);
  const days=new Date(year,number,0).getDate();
  const blanks=(new Date(year,number-1,1).getDay()+1)%7;
  const delivered=tasks.filter(task=>task.status==="submitted").length;
  return <section className={styles.calendar}>
    <header><h2>{new Date(year,number-1).toLocaleString("en",{month:"long",year:"numeric"})}</h2>
      <span>{loading?"Loading plans…":delivered+" delivered · "+(tasks.length-delivered)+" pending"}</span></header>
    <div className={styles.calendarGrid}>
      {["Sat","Sun","Mon","Tue","Wed","Thu","Fri"].map(day=><strong key={day}>{day}</strong>)}
      {Array.from({length:blanks},(_,index)=><div key={"blank"+index}/>)}
      {Array.from({length:days},(_,index)=>{
        const date=month+"-"+String(index+1).padStart(2,"0");
        return <div key={date}><time dateTime={date}>{index+1}</time>
          {tasks.filter(task=>task.deadlineAt.startsWith(date)||task.startAt.startsWith(date)).map(task=>
            <button key={task.id} onClick={()=>onOpen(task.id)} data-done={task.status==="submitted"} title={task.title}>
              <b>{task.status==="submitted"?"✓ Completed":task.status==="review"?"Awaiting approvals":task.deadlineAt.startsWith(date)?"Due":"Start"}</b> {task.title}
            </button>)}</div>;
      })}
    </div>
    {!loading && !tasks.length && <p>No plans scheduled for this month.</p>}
  </section>;
}

function PlanTaskLauncher({showToast,close}:{showToast:(message:string)=>void;close:()=>void}) {
  const now=cairoLocalParts();
  const [month,setMonth]=useState(now.year+"-"+now.month);
  const [clientId,setClientId]=useState(0);
  const [part,setPart]=useState<1|2>(1);
  const [portal,setPortal]=useState<ClientPortalState|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [editing,setEditing]=useState(false);
  const [year,monthNumber]=month.split("-").map(Number);
  useEffect(()=>{
    let active=true;
    setLoading(true);setError("");
    fetch("/api/client-portal?year="+year+"&clientId="+clientId,{cache:"no-store"})
      .then(async response=>{
        const data=await response.json() as ClientPortalState & {error?:string};
        if(!response.ok) throw new Error(data.error || "Could not load client plans.");
        if(active){setPortal(data);if(!clientId && data.client)setClientId(data.client.id);}
      }).catch(error=>{if(active)setError(error instanceof Error?error.message:"Could not load plans.");})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[clientId,year]);
  const client=portal?.clients.find(item=>item.id===clientId);
  const schedule=portal?.planning?.schedules.find(item=>item.slot===[clientId,year,monthNumber,part].join("/"));
  if(editing && client && portal?.planning) return <TaskWorkspace month={month} showToast={showToast} plan={{
    clientId,year,month:monthNumber,part,title:(client.companyName || client.name)+" · "+month+" · Part "+part,
    startAt:schedule?.startAt || month+"-"+(part===1?"01":"16")+"T11:00",
    deadlineAt:schedule?.deadlineAt || month+"-"+(part===1?"15":String(new Date(year,monthNumber,0).getDate()))+"T20:00",
    designerId:schedule?.designerId ?? 0,
    close,
    save:async(request,message)=>{
      try {
        const response=await request;
        const data=await response.json() as ClientPortalState & {error?:string};
        if(!response.ok)throw new Error(data.error || "Could not assign the plan.");
        showToast(message);
      } catch(error) {showToast(error instanceof Error?error.message:"Could not assign the plan.");throw error;}
    }
  }}/>;
  return <TaskModal eyebrow="MONTHLY CLIENT PLAN" title="Assign plan task" description="Choose the client and month, then add the task details." onClose={close}>
    <form className={styles.taskForm} onSubmit={event=>{event.preventDefault();setEditing(true);}}>
      <div className={styles.formGrid}>
        <label><span>Client</span><select required disabled={loading} value={clientId || ""} onChange={event=>setClientId(Number(event.target.value))}>
          <option value="">Choose client</option>{portal?.clients.map(client=><option key={client.id} value={client.id}>{client.companyName || client.name}</option>)}
        </select></label>
        <label><span>Month</span><input required type="month" min="2020-01" max="2100-12" value={month} onChange={event=>setMonth(event.target.value)}/></label>
        <label><span>Plan part</span><select value={part} onChange={event=>setPart(Number(event.target.value) as 1|2)}><option value={1}>Part 1</option><option value={2}>Part 2</option></select></label>
      </div>
      {loading && <p>Loading your clients…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !portal?.clients.length && <p>No active clients assigned. Ask an administrator to assign your clients in Client Portal.</p>}
      {schedule?.status==="submitted" && <p>This plan has already been delivered.</p>}
      <footer><button type="button" className={styles.cancelButton} onClick={close}>Cancel</button><button className={styles.saveButton} disabled={loading || Boolean(error) || !client || !portal?.planning?.designers.length || schedule?.status==="submitted"}>Continue to task details</button></footer>
    </form>
  </TaskModal>;
}
