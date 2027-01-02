"use client";

import {TaskWorkspace} from "./TasksPanel";
import {clientAccess} from '../lib/client-access';
import {
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  ImageUp,
  Link2,
  LogOut,
  Moon,
  ReceiptText,
  RefreshCw,
  Save,
  Sparkles,
  Sun,
  Trash2,
  UserRound,
  Wallet,
} from "lucide-react";
import Image from "next/image";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Client, ClientPortalPlanPart, ClientPortalState } from "../types";
import styles from "./ClientPortalPanel.module.css";
import {ProductArrivals} from "./ProductArrivals";
import {ELEVE_CLIENT_ID} from "../lib/product-arrivals";
import { NotificationCenter } from "./NotificationCenter";

const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function currentYear() {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Cairo", year: "numeric" }).format(new Date()));
}

function currentMonth() {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Cairo", month: "numeric" }).format(new Date()));
}

function money(value: number, currency = "EGP") {
  return new Intl.NumberFormat("en-EG", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}

const accountMoney = (cents: number, currency: string) => money(cents / 100, currency);
const accountBalanceLabel = (cents: number) => cents > 0 ? "Amount due" : cents < 0 ? "Credit in your favour" : "Settled";

function PortalAccountBalances({ financials, onViewAccount }: { financials: ClientPortalState["financials"]; onViewAccount?: () => void }) {
  if (!financials) return null;
  return <section className={styles.accountOverview} aria-label="Your account balances">
    <div className={styles.accountOverviewHeading}><div><span>YOUR ACCOUNT · {financials.year}</span><h2>A clear view of your balance</h2><p>Includes account payments and adjustments, even when a payment is not matched to an invoice.</p></div>{onViewAccount && <button type="button" onClick={onViewAccount}>View account statement <ArrowUpRight size={16} /></button>}</div>
    <div className={styles.accountBalanceGrid}>{financials.accounts.map(account => <article key={account.currency} className={`${styles.accountBalanceCard} ${account.balanceCents > 0 ? styles.accountAmountDue : account.balanceCents < 0 ? styles.accountCredit : styles.accountSettled}`}>
      <div><span className={styles.accountCurrency}>{account.currency}</span><span className={styles.accountBalanceIcon}>{account.balanceCents === 0 ? <CheckCircle2 size={20} /> : <Wallet size={20} />}</span></div>
      <span className={styles.accountBalanceLabel}>{accountBalanceLabel(account.balanceCents)}</span><strong><bdi>{accountMoney(Math.abs(account.balanceCents), account.currency)}</bdi></strong><small>{account.balanceCents > 0 ? "Outstanding on your account" : account.balanceCents < 0 ? "Available credit on your account" : "No outstanding account balance"}</small>
    </article>)}</div>
  </section>;
}

function PortalAccountStatement({ financials }: { financials: NonNullable<ClientPortalState["financials"]> }) {
  const [currency, setCurrency] = useState("");
  const account = financials.accounts.find(item => item.currency === currency) || financials.accounts[0];
  if (!account) return <PortalEmpty icon={Wallet} title="No account activity yet" body="Your account statement will appear here when FMG records a transaction." />;
  return <section className={`${styles.portalSection} ${styles.accountStatement}`} dir="ltr">
    <div className={styles.sectionHeading}><div><span>ACCOUNT STATEMENT · {financials.year}</span><h2>Your transactions</h2><p>Debit increases the amount due. Credit reduces it. Negative amounts reverse that effect.</p></div><span className={styles.securePill}><CheckCircle2 size={14} /> Private & secure</span></div>
    {financials.accounts.length > 1 && <div className={styles.accountCurrencyTabs} role="tablist" aria-label="Statement currency">{financials.accounts.map(item => <button key={item.currency} type="button" role="tab" aria-selected={item.currency === account.currency} className={item.currency === account.currency ? styles.accountCurrencyActive : ""} onClick={() => setCurrency(item.currency)}>{item.currency}</button>)}</div>}
    <div className={styles.statementTotals} aria-label={`${account.currency} statement totals`}><div><span>Opening balance</span><strong><bdi>{accountMoney(account.openingCents, account.currency)}</bdi></strong></div><div><span>Debit · charges</span><strong><bdi>{accountMoney(account.debitCents, account.currency)}</bdi></strong></div><div><span>Credit · payments & adjustments</span><strong><bdi>{accountMoney(account.creditCents, account.currency)}</bdi></strong></div></div>
    <div className={styles.statementCaption}><span>{account.entries.length} {account.entries.length === 1 ? "transaction" : "transactions"} · {account.currency}</span><span>Oldest first · running balance after each transaction</span></div>
    {account.entries.length ? <div className={styles.statementScroll} tabIndex={0} role="region" aria-label={`${account.currency} account statement, scroll horizontally to see all columns`}><table><thead><tr><th>Date</th><th>Description</th><th>Reference / payment</th><th>Debit</th><th>Credit</th><th>Running balance</th><th>Document</th></tr></thead><tbody>{account.entries.map(entry => <tr key={entry.key} className={entry.isOpening ? styles.statementOpening : ""}>
      <td className={styles.statementDate}><bdi>{prettyDate(entry.date)}</bdi></td><td><strong dir="auto">{entry.isOpening ? "Opening balance" : entry.description || entry.category || "Account transaction"}</strong>{!entry.isOpening && entry.category && <small dir="auto">{entry.category}</small>}</td><td><bdi>{entry.reference || "—"}</bdi>{entry.paymentMethod && <small dir="auto">{entry.paymentMethod}</small>}</td><td className={styles.statementAmount}><bdi>{accountMoney(entry.debitCents, account.currency)}</bdi></td><td className={styles.statementAmount}><bdi>{accountMoney(entry.creditCents, account.currency)}</bdi></td><td className={styles.statementAmount}><strong><bdi>{accountMoney(entry.balanceCents, account.currency)}</bdi></strong></td><td>{entry.documentId ? <a href={`/api/pdf/${entry.documentId}`} target="_blank" rel="noopener noreferrer">View invoice <ArrowUpRight size={13} /></a> : "—"}</td>
    </tr>)}</tbody><tfoot><tr><th colSpan={3}>Closing balance · {financials.year}</th><td className={styles.statementAmount}><bdi>{accountMoney(account.debitCents, account.currency)}</bdi></td><td className={styles.statementAmount}><bdi>{accountMoney(account.creditCents, account.currency)}</bdi></td><td className={styles.statementAmount}><strong><bdi>{accountMoney(account.balanceCents, account.currency)}</bdi></strong></td><td /></tr></tfoot></table></div> : <PortalEmpty icon={Wallet} title="No transactions this year" body="Any balance carried forward is included in your opening balance above." />}
    <p className={styles.statementNote}>A positive closing balance is an amount due to FMG. A negative balance is credit in your favour. Each currency is calculated separately.</p>
  </section>;
}

function prettyDate(value: string) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(`${value.slice(0, 10)}T12:00:00`));
}

function partRange(year: number, month: number, part: 1 | 2) {
  const finalDay = new Date(year, month, 0).getDate();
  return part === 1 ? `01–15 ${monthNames[month - 1]}` : `16–${String(finalDay).padStart(2, "0")} ${monthNames[month - 1]}`;
}

function initials(value: string) {
  return value.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "CL";
}

function ClientBrandMark({ client, title, className }: { client: Client | null | undefined; title: string; className: string }) {
  const [failed, setFailed] = useState(false);
  const logoUrl = client?.portalLogoAvailable ? `/api/client-portal/logo/${client.id}?v=${encodeURIComponent(client.portalLogoUpdatedAt || "1")}` : "";
  return <span className={`${styles.clientBrandMark} ${className}`} data-has-logo={logoUrl && !failed ? "true" : "false"}>
    {logoUrl && !failed
      ? <Image src={logoUrl} alt={`${title} logo`} fill sizes="160px" unoptimized onError={() => setFailed(true)} />
      : initials(title)}
  </span>;
}

async function portalJson(response: Response) {
  const payload = await response.json() as ClientPortalState | { error?: string };
  if (!response.ok) throw new Error(("error" in payload && payload.error) || "Could not load the client portal.");
  return payload as ClientPortalState;
}

function MonthPicker({ year, selected, plans, onSelect }: { year: number; selected: number; plans: ClientPortalPlanPart[]; onSelect: (month: number) => void }) {
  return <div className={styles.monthPicker}>{monthNames.map((month, index) => {
    const number = index + 1;
    const published = plans.filter((plan) => plan.month === number && plan.published).length;
    const saved = plans.filter((plan) => plan.month === number).length;
    return <button key={month} className={selected === number ? styles.monthActive : ""} onClick={() => onSelect(number)}>
      <span>{month.slice(0, 3)}</span><strong>{String(number).padStart(2, "0")}</strong><small>{published ? `${published} live` : saved ? `${saved} draft` : year < currentYear() || (year === currentYear() && number < currentMonth()) ? "No plan" : "Upcoming"}</small>
    </button>;
  })}</div>;
}

export function ClientPortalShell({ roleLabel="Client Portal", userId, displayName, dark, onToggleTheme, onLogout, showToast }: { roleLabel?:string; userId?:number; displayName: string; dark: boolean; onToggleTheme: () => void; onLogout: () => Promise<void>; showToast: (message: string) => void }) {
  const rights=clientAccess(roleLabel);
  const [state, setState] = useState<ClientPortalState | null>(null);
  const [year, setYear] = useState(currentYear());
  const [month, setMonth] = useState(currentMonth());
  const [tab, setTab] = useState<"invoices" | "account" | "plans" | "arrivals">(rights.invoices?"invoices":"plans");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const requestPending = useRef(false);
  const lastRefresh = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    requestPending.current = true;
    lastRefresh.current = Date.now();
    setLoading(true);
    void fetch(`/api/client-portal?year=${year}`, { cache: "no-store", signal: controller.signal }).then(portalJson).then((result) => {
      if (controller.signal.aborted) return;
      setState(result);
      setError("");
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load your portal.");
    }).finally(() => {
      if (!controller.signal.aborted) { requestPending.current = false; setLoading(false); }
    });
    return () => { controller.abort(); };
  }, [year, refresh, roleLabel]);

  useEffect(() => {
    function refreshWhenVisible() {
      if (document.visibilityState !== "visible" || requestPending.current || Date.now() - lastRefresh.current < 30_000) return;
      requestPending.current = true;
      setRefresh(value => value + 1);
    }
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => { window.removeEventListener("focus", refreshWhenVisible); document.removeEventListener("visibilitychange", refreshWhenVisible); };
  }, []);

  const title = state?.client?.companyName || state?.client?.name || displayName;
  const monthPlans = state?.plans.filter((plan) => plan.month === month && plan.published) ?? [];

  return <div className={styles.portal} data-agency={state?.client?.agencyKey || "fmg"} data-auto-reload-blocked={loading ? "true" : undefined}>
    <header className={styles.portalHeader}>
      <div className={styles.portalBrand}><Image src="/fmg-logo-light.png" alt="FMG Agency" width={380} height={130} unoptimized /><span>CLIENT PORTAL</span></div>
      <nav aria-label="Client portal navigation">{rights.invoices&&<button className={tab === "invoices" ? styles.activeTab : ""} onClick={() => setTab("invoices")}><ReceiptText size={17} /> Invoices</button>}{rights.invoices&&<button className={tab === "account" ? styles.activeTab : ""} onClick={() => setTab("account")}><Wallet size={17} /> Account statement</button>}{rights.plans&&<button className={tab === "plans" ? styles.activeTab : ""} onClick={() => setTab("plans")}><CalendarDays size={17} /> Monthly plans</button>}{rights.arrivals&&state?.client?.id===ELEVE_CLIENT_ID&&<button className={tab === "arrivals" ? styles.activeTab : ""} onClick={()=>setTab("arrivals")}>New products</button>}</nav>
      <div className={styles.portalUser}><button type="button" onClick={() => setRefresh(value => value + 1)} disabled={loading} title="Refresh portal" aria-label="Refresh portal"><RefreshCw size={17} className={loading ? styles.refreshSpin : ""} /></button><NotificationCenter onNavigate={() => setTab(rights.invoices?"invoices":"plans")} showToast={showToast} /><button onClick={onToggleTheme} aria-label="Toggle theme">{dark ? <Sun size={17} /> : <Moon size={17} />}</button><span><ClientBrandMark key={`header-${state?.client?.id}-${state?.client?.portalLogoUpdatedAt}`} client={state?.client} title={title} className={styles.portalUserMark} /><span><strong>{title}</strong><small>{displayName}</small></span></span><button onClick={() => void onLogout()} aria-label="Sign out"><LogOut size={17} /></button></div>
    </header>

    <main className={styles.portalMain}>
      {state && error && <div className={styles.refreshError} role="alert"><span>Could not refresh your portal. Your last loaded information is still shown. {error}</span><button type="button" disabled={loading} onClick={() => setRefresh(value => value + 1)}>Try again</button></div>}
      {loading && !state ? <div className={styles.portalLoading}><span /><strong>Preparing your private workspace…</strong></div> : error && !state ? <div className={styles.portalError}><FileText size={24} /><h2>Portal unavailable</h2><p>{error}</p><button type="button" className={styles.retryButton} onClick={() => setRefresh(value => value + 1)}>Try again</button></div> : state?.client ? <>
        <section className={styles.clientWelcome}>
          <div><span><Sparkles size={14} /> FMG × {title}</span><h1>{tab === "arrivals" ? "New arrivals, ready to capture." : tab === "account" ? "Your account. Clear and connected." : tab === "invoices" ? "Your invoices, in one place." : "Every plan. Every month. One place."}</h1><p>{tab === "arrivals" ? "Keep FMG informed about new jewellery and share your photo album." : tab === "account" ? "Follow your balance, payments and account transactions in one secure place." : tab === "invoices" ? "Find all your invoices and see which ones have been added to your account." : "Choose a month, then open Part 1 or Part 2 for the exact content period you need."}</p></div>
          <ClientBrandMark key={`hero-${state.client.id}-${state.client.portalLogoUpdatedAt}`} client={state.client} title={title} className={styles.welcomeMark} />
        </section>

        {rights.invoices && (tab === "invoices" || tab === "account") && <PortalAccountBalances financials={state.financials} onViewAccount={tab === "invoices" ? () => setTab("account") : undefined} />}

        {tab === "account" && rights.invoices ? <>
          <section className={styles.planToolbar}><div><span>ACCOUNT HISTORY</span><h2>{state.financials?.year ?? year} account statement</h2></div><label><span>Year</span><select aria-label="Account statement year" value={year} onChange={event => setYear(Number(event.target.value))}>{[...new Set([...state.years, year])].sort((a, b) => b - a).map(value => <option key={value}>{value}</option>)}</select></label></section>
          {loading && <p className={styles.accountUpdating} role="status"><RefreshCw size={14} className={styles.refreshSpin} /> Updating account statement…</p>}
          {state.financials ? <PortalAccountStatement financials={state.financials} /> : <PortalEmpty icon={Wallet} title="Account statement unavailable" body="Refresh your portal to load your account information." />}
        </> : tab === "arrivals" && state.client.id===ELEVE_CLIENT_ID ? <ProductArrivals client userId={userId} owner={rights.owner}/> : tab === "invoices" && rights.invoices ? <>
          <section className={styles.portalMetrics} style={{gridTemplateColumns:"1fr"}}>
            <article><span>ALL INVOICES</span><strong>{state.invoices.length}</strong><small>Visible invoices in your portal</small></article>
          </section>
          <section className={styles.portalSection}>
            <div className={styles.sectionHeading}><div><span>INVOICE CENTER</span><h2>Your invoices</h2><p>All invoices are shown. Only invoices added to your account affect its balance.</p></div><span className={styles.securePill}><CheckCircle2 size={14} /> Private & secure</span></div>
            <p className={styles.invoiceBalanceNote}>Payments made to your account may not be assigned to a specific invoice. Your account balance above is the overall position.</p>
            {state.invoices.length ? <div className={styles.invoiceGrid}>{state.invoices.map(invoice => {
              const posted = invoice.ledgerPosted === true && !invoice.ledgerExcluded;
              const history = invoice.ledgerExcluded === true;
              const paymentDue = posted && invoice.remaining > 0;
              return <article key={invoice.id} className={paymentDue ? styles.invoiceDue : posted ? styles.invoicePaid : styles.invoiceUnposted}>
                <div className={styles.invoiceTop}><span className={styles.invoiceIcon}><ReceiptText size={19} /></span><span className={styles.invoiceStatus}>{history ? "EXCLUDED FROM ACCOUNT" : !posted ? "NOT ADDED TO ACCOUNT" : paymentDue ? "PAYMENT DUE" : "SETTLED"}</span></div>
                <strong className={styles.invoiceCode}>{invoice.generatedCode}</strong><span className={styles.invoiceProject}>{invoice.project || "FMG services"}</span>
                <div className={styles.invoiceAmount}><small>Invoice total</small><strong><bdi>{money(invoice.total, invoice.currency)}</bdi></strong></div>
                <div className={styles.invoiceFacts}><span><small>Date</small><strong>{prettyDate(invoice.date)}</strong></span><span><small>{posted ? "Paid / credited" : "Account treatment"}</small><strong>{posted ? <bdi>{money(invoice.paid + invoice.credited, invoice.currency)}</bdi> : history ? "Excluded from account balance" : "Not added to account"}</strong></span></div>
                {posted && <div className={styles.invoiceRemaining}><span>Invoice balance</span><strong><bdi>{money(invoice.remaining, invoice.currency)}</bdi></strong></div>}
                <div className={styles.invoiceActions}><a href={`/api/pdf/${invoice.id}`} target="_blank" rel="noopener noreferrer"><span>View invoice</span><ArrowUpRight size={16} /></a><a href={`/api/pdf/${invoice.id}?download=1`} aria-label={`Download ${invoice.generatedCode}`}><Download size={16} /></a></div>
              </article>;
            })}</div> : <PortalEmpty icon={ReceiptText} title="No invoices yet" body="Invoices created for your account will appear here automatically." />}
          </section>
        </> : <>
          <section className={styles.planToolbar}><div><span>PLAN LIBRARY</span><h2>{year} content plans</h2></div><label><span>Year</span><select value={year} onChange={(event) => { setLoading(true); setYear(Number(event.target.value)); }}>{state.years.map((value) => <option key={value}>{value}</option>)}</select></label></section>
          <MonthPicker year={year} selected={month} plans={state.plans} onSelect={setMonth} />
          <section className={styles.portalSection}>
            <div className={styles.sectionHeading}><div><span>{monthNames[month - 1].toUpperCase()} {year}</span><h2>Choose a plan part</h2><p>Part 1 covers days 1–15. Part 2 covers day 16 through the end of the month.</p></div><span className={styles.planCount}>{monthPlans.length}/2 ready</span></div>
            <div className={styles.partGrid}>{([1, 2] as const).map((part) => { const plan = monthPlans.find((item) => item.part === part); return <article key={part} className={plan ? styles.partReady : styles.partWaiting}>
              <div className={styles.partNumber}>0{part}</div><span className={styles.partRange}>{partRange(year, month, part)}</span><h3>{plan?.title || `Part ${part}`}</h3><p>{plan?.notes || "This part has not been published yet. It will appear here as soon as it is ready."}</p>
              {plan ? <a href={plan.url} target="_blank" rel="noopener noreferrer"><span>Open Part {part}</span><ExternalLink size={16} /></a> : <span className={styles.waitingLabel}><CalendarDays size={15} /> Coming soon</span>}
            </article>; })}</div>
          </section>
        </>}
      </> : <PortalEmpty icon={UserRound} title="Client profile not linked" body="Ask FMG to connect this login to your client account." />}
    </main>
    <footer className={styles.portalFooter}><span>FMG AGENCY · CLIENT EXPERIENCE</span><span>Private workspace for {title}</span></footer>
  </div>;
}

export function ClientPortalAdmin({ showToast, clientRevision = "" }: { showToast: (message: string) => void; clientRevision?: string }) {
  const [state, setState] = useState<ClientPortalState | null>(null);
  const [clientId, setClientId] = useState(0);
  const [year, setYear] = useState(currentYear());
  const [month, setMonth] = useState(currentMonth());
  const [loading, setLoading] = useState(true);
  const activeWorkspace = useRef(`${clientId}/${year}`);
  const directoryLoad = useRef<AbortController | null>(null);
  const loadedClientQuery = useRef<string | null>(null);
  const [pendingSaves, setPendingSaves] = useState(0);

  useEffect(() => {
    activeWorkspace.current = `${clientId}/${year}`;
    const revision = `${clientId}/${year}/${clientRevision}`;
    if (pendingSaves || loadedClientQuery.current === revision) return;
    const controller = new AbortController();
    directoryLoad.current = controller;
    const query = new URLSearchParams({ year: String(year) });
    if (clientId) query.set("clientId", String(clientId));
    void fetch(`/api/client-portal?${query}`, { cache: "no-store", signal: controller.signal }).then(portalJson).then((result) => {
      if (controller.signal.aborted) return;
      const directoryOnly = loadedClientQuery.current?.startsWith(`${clientId}/${year}/`) && result.client?.id === clientId;
      loadedClientQuery.current = revision;
      setState(current => directoryOnly && current?.client ? {
        ...current,
        clients: result.clients,
        client: result.client ? {
          ...result.client,
          // A directory refresh must not replace a logo upload or reset plan editors.
          portalLogoAvailable: current.client.portalLogoAvailable,
          portalLogoUpdatedAt: current.client.portalLogoUpdatedAt,
        } : current.client,
      } : result);
      if (result.client && result.client.id !== clientId) setClientId(result.client.id);
    }).catch((error: unknown) => !controller.signal.aborted && showToast(error instanceof Error ? error.message : "Could not load client plans.")).finally(() => !controller.signal.aborted && setLoading(false));
    return () => { controller.abort(); };
  }, [clientId, clientRevision, pendingSaves, showToast, year]);

  const monthPlans = useMemo(() => state?.plans.filter((plan) => plan.month === month) ?? [], [month, state]);
  const selectedClient = state?.clients.find((client) => client.id === clientId) ?? state?.client;
  const portalUsername = state?.clients.find((client) => client.id === clientId)?.portalUsername || "";

  async function updateState(request: Promise<Response>, success: string) {
    const workspace = `${clientId}/${year}`;
    directoryLoad.current?.abort();
    setPendingSaves(count => count + 1);
    try {
      const result = await request.then(portalJson);
      if (activeWorkspace.current === workspace) setState(result);
      showToast(success);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not update the client portal.");
      throw error;
    } finally {
      setPendingSaves(count => count - 1);
    }
  }

  return <section className={styles.admin}>
    <section className={styles.adminHero}>
      <div><span><Sparkles size={15} /> CLIENT EXPERIENCE LAB</span><h2>Build each client’s private content library.</h2><p>Select a client and month, then publish two clear Canva plan parts. Their invoices appear automatically in the same portal.</p></div>
      <div className={styles.adminHeroBadge}><ClientBrandMark key={`admin-${selectedClient?.id}-${selectedClient?.portalLogoUpdatedAt}`} client={selectedClient} title={selectedClient ? selectedClient.companyName || selectedClient.name : "FMG"} className={styles.adminHeroMark} /><small>{portalUsername ? "PORTAL ACTIVE" : "LOGIN NOT CREATED"}</small></div>
    </section>

    <section className={styles.adminControls}>
      <label><span>Active clients ({state?.clients.length ?? 0})</span><select value={clientId || ""} onChange={(event) => { const value = Number(event.currentTarget.value); activeWorkspace.current = `${value}/${year}`; setLoading(true); setClientId(value); }}><option value="">Choose client</option>{state?.clients.map((client) => <option key={client.id} value={client.id}>{client.companyName || client.name}</option>)}</select></label>
      <label><span>Year</span><select value={year} onChange={(event) => { const value = Number(event.currentTarget.value); activeWorkspace.current = `${clientId}/${value}`; setLoading(true); setYear(value); }}>{[...new Set([currentYear() - 1, currentYear(), currentYear() + 1, ...(state?.years ?? [])])].sort((left, right) => right - left).map((value) => <option key={value}>{value}</option>)}</select></label>
      <div className={styles.clientAccessStatus}><UserRound size={17} /><span><strong>{portalUsername || "No portal login yet"}</strong><small>{portalUsername ? "Client can sign in now" : "Create it from Users & Access → Client Portal preset"}</small></span></div>
    </section>

    {loading || (state?.client && state.client.id !== clientId) ? <div className={styles.adminLoading}>Loading portal workspace…</div> : state?.client ? <>
      {state.client.id===ELEVE_CLIENT_ID&&<ProductArrivals key={state.client.id}/>}
      <ClientLogoManager key={`${state.client.id}-${state.client.portalLogoUpdatedAt || "no-logo"}`} client={state.client} year={year} onUpdate={updateState} showToast={showToast} />
      <MonthPicker year={year} selected={month} plans={state.plans} onSelect={setMonth} />
      {state.planning && <PlanningForm key={`${clientId}-${year}-${month}`} clientId={clientId} year={year} month={month} planning={state.planning} update={updateState} />}
      <div className={styles.adminMonthHeading}><div><span>{monthNames[month - 1].toUpperCase()} {year}</span><h2>Publish monthly plan parts</h2><p>Each link is private to {state.client.companyName || state.client.name} after sign-in.</p></div><div><strong>{monthPlans.filter((plan) => plan.published).length}/2</strong><small>parts live</small></div></div>
      <div className={styles.editorGrid}>{([1, 2] as const).map((part) => <PlanPartEditor key={`${clientId}-${year}-${month}-${part}-${monthPlans.find((plan) => plan.part === part)?.updatedAt || "new"}`} part={part} year={year} month={month} clientId={clientId} plan={monthPlans.find((item) => item.part === part)} onUpdate={updateState} />)}</div>
    </> : <PortalEmpty icon={UserRound} title="No active clients to show" body="Active clients appear here once they are available to your account." />}
  </section>;
}

function PlanningForm({clientId, year, month, planning, update}: {
  clientId:number; year:number; month:number; planning:NonNullable<ClientPortalState["planning"]>;
  update:(request:Promise<Response>, success:string)=>Promise<void>;
}) {
  const [part,setPart] = useState(1);
  const [detailed,setDetailed]=useState<{startAt:string;deadlineAt:string;designerId:number}|null>(null);
  const [busy,setBusy] = useState(false);
  const [pendingManager,setPendingManager] = useState<string|null>(null);
  const schedule = planning.schedules.find(item => item.slot === [clientId,year,month,part].join("/"));
  const timingLocked = Boolean(schedule?.hasPresetTiming && !planning.canEditPresetTiming);
  async function send(payload:Record<string,unknown>, message:string) {
    setBusy(true);
    try {
      await update(fetch("/api/client-portal",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({clientId,year,...payload})}),message);
    } catch { /* The portal displays the server error in a toast. */ }
    finally { setBusy(false); setPendingManager(null); }
  }
  return <section className={styles.planning}>
    {planning.managers && <label>Account manager<select disabled={busy} value={pendingManager ?? planning.managerId ?? ""} onChange={event=>{
      const value=event.currentTarget.value;
      setPendingManager(value);
      void send({action:"manager",managerId:Number(value)||null},"Client assignment saved.");
    }}>
      <option value="">Unassigned</option>{planning.managers.map(person=><option key={person.id} value={person.id}>{person.displayName}</option>)}</select></label>}
    <h3>{monthNames[month-1]} plan schedule</h3>
    <label>Plan part<select value={part} onChange={e=>setPart(Number(e.target.value))}><option value={1}>Part 1</option><option value={2}>Part 2</option></select></label>
    {timingLocked && <p className={styles.timingLock}>Only an Admin or Sub Admin can change this saved task&apos;s start and deadline. You can still update its designer and brief.</p>}
    <form key={[part,schedule?.startAt,schedule?.deadlineAt,schedule?.designerId].join("/")} onSubmit={event=>{
      event.preventDefault();
      const data=new FormData(event.currentTarget);
      setDetailed({designerId:Number(data.get("designer")),startAt:timingLocked ? schedule!.startAt : String(data.get("start")),deadlineAt:timingLocked ? schedule!.deadlineAt : String(data.get("deadline"))});
    }}>
      <label>Graphic designer<select name="designer" required defaultValue={schedule?.designerId ?? ""}><option value="">Choose designer</option>{planning.designers.map(person=><option key={person.id} value={person.id}>{person.displayName}</option>)}</select></label>
      <label>Start · Cairo<input type="datetime-local" name="start" required readOnly={timingLocked} defaultValue={schedule?.startAt}/></label>
      <label>Deadline · Cairo<input type="datetime-local" name="deadline" required readOnly={timingLocked} defaultValue={schedule?.deadlineAt}/></label>
      <button className="btn btn-primary" disabled={busy || !planning.designers.length || schedule?.status==="submitted"}>{schedule?.status==="submitted"?"Delivered":schedule?"Update task":"Assign plan task"}</button>
    </form>
    {detailed && <TaskWorkspace month={year+"-"+String(month).padStart(2,"0")} showToast={()=>{}} plan={{...detailed,clientId,year,month,part:part as 1|2,title:monthNames[month-1]+" content plan · Part "+part,close:()=>setDetailed(null),save:update}}/>}
    {!planning.designers.length && <small>No active designer found. Check the user&apos;s role or employee job title.</small>}
  </section>;
}

function ClientLogoManager({ client, year, onUpdate, showToast }: { client: Client; year: number; onUpdate: (request: Promise<Response>, success: string) => Promise<void>; showToast: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const title = client.companyName || client.name;

  async function upload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      event.target.value = "";
      showToast("Choose a PNG, JPG, or WebP logo.");
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      event.target.value = "";
      showToast("Logo must be 2 MB or smaller.");
      return;
    }
    setBusy(true);
    try {
      const imageBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read this logo."));
        reader.readAsDataURL(file);
      });
      await onUpdate(fetch(`/api/client-portal/logo/${client.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ imageBase64, year }),
      }), client.portalLogoAvailable ? "Client logo replaced." : "Client logo added.");
    } catch (error) {
      if (error instanceof Error && error.message === "Could not read this logo.") showToast(error.message);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function remove() {
    if (!client.portalLogoAvailable || !window.confirm(`Remove ${title}'s logo from the portal?`)) return;
    setBusy(true);
    try {
      await onUpdate(fetch(`/api/client-portal/logo/${client.id}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ year }),
      }), "Client logo removed.");
    } catch {
      // updateState already reports the API error through the app toast.
    } finally { setBusy(false); }
  }

  return <section className={styles.logoManager}>
    <ClientBrandMark client={client} title={title} className={styles.logoManagerPreview} />
    <div className={styles.logoManagerCopy}><span>CLIENT BRANDING</span><h3>{client.portalLogoAvailable ? "Brand logo is live" : "Add the client’s logo"}</h3><p>It appears inside their private portal instead of the letter mark. PNG, JPG or WebP · up to 2 MB.</p></div>
    <div className={styles.logoManagerActions}>
      <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => void upload(event)} disabled={busy} />
      <button type="button" onClick={() => inputRef.current?.click()} disabled={busy}><ImageUp size={16} /> {busy ? "Uploading…" : client.portalLogoAvailable ? "Replace logo" : "Upload logo"}</button>
      {client.portalLogoAvailable && <button type="button" className={styles.removeLogo} onClick={() => void remove()} disabled={busy}><Trash2 size={15} /> Remove</button>}
    </div>
  </section>;
}

function PlanPartEditor({ part, year, month, clientId, plan, onUpdate }: { part: 1 | 2; year: number; month: number; clientId: number; plan?: ClientPortalPlanPart; onUpdate: (request: Promise<Response>, success: string) => Promise<void> }) {
  const [title, setTitle] = useState(plan?.title || `${monthNames[month - 1]} Content Plan — Part ${part}`);
  const [url, setUrl] = useState(plan?.url || "");
  const [notes, setNotes] = useState(plan?.notes || "");
  const [published, setPublished] = useState(plan?.published ?? true);
  const [busy, setBusy] = useState(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await onUpdate(fetch("/api/client-portal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "savePlan", data: { clientId, year, month, part, title, url, notes, published } }) }), `Part ${part} ${published ? "published" : "saved as draft"}.`);
    } finally { setBusy(false); }
  }

  async function remove() {
    if (!plan || !window.confirm(`Remove Part ${part} from this month?`)) return;
    setBusy(true);
    try {
      await onUpdate(fetch("/api/client-portal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "deletePlan", id: plan.id, clientId, year }) }), `Part ${part} removed.`);
    } finally { setBusy(false); }
  }

  return <form className={styles.editorCard} onSubmit={save}>
    <header><div><span className={styles.editorNumber}>0{part}</span><span><strong>PART {part}</strong><small>{partRange(year, month, part)}</small></span></div><label className={styles.publishToggle}><input type="checkbox" checked={published} onChange={(event) => setPublished(event.target.checked)} /><span>{published ? "Published" : "Draft"}</span></label></header>
    <label><span>Plan title</span><input required value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} /></label>
    <label><span>Canva or external link</span><div className={styles.linkInput}><Link2 size={16} /><input required type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://www.canva.com/design/..." /></div></label>
    <label><span>Short note for the client <small>Optional</small></span><textarea rows={4} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="What the client will find in this part…" /></label>
    <footer>{plan && <button type="button" className={styles.deletePlan} onClick={() => void remove()} disabled={busy}><Trash2 size={15} /> Remove</button>}<span />{url && <a href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} /> Test link</a>}<button disabled={busy}><Save size={15} /> {busy ? "Saving…" : plan ? "Save changes" : "Save part"}</button></footer>
  </form>;
}

function PortalEmpty({ icon: Icon, title, body }: { icon: typeof FileText; title: string; body: string }) {
  return <div className={styles.empty}><span><Icon size={23} /></span><h2>{title}</h2><p>{body}</p></div>;
}
