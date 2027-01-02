"use client";

import Image from "next/image";
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  CircleDollarSign,
  Clock3,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  Inbox,
  LoaderCircle,
  Link2,
  ListFilter,
  LockKeyhole,
  NotebookPen,
  PackageCheck,
  Pencil,
  Plus,
  Printer,
  Search,
  Send,
  Trash2,
  Unlink2,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ProductionCatalogOption, ProductionCostOption, ProductionCrewCategory, ProductionOptionType, ProductionState, ProductionWorkOrder, ProductionWorkOrderAddon, ProductionWorkOrderBundle } from "../types";
import styles from "./WorkOrderPanel.module.css";
import { cairoToday, canSetWorkOrderDate, WORK_ORDER_DATE_ERROR } from "../lib/work-order-dates";
import { draftDetailLines, prepareWorkOrderDraft } from "../lib/work-order-draft";
import { useWorkspaceActive } from "./WorkspacePane";
import { MultiSelectFilter } from "./MultiSelectFilter";
import { matchesFilter } from "../lib/filters";

type AccountDraft = {
  documentType: "media_guide";
  clientId: number;
  bundles: ProductionWorkOrderBundle[];
  addons: ProductionWorkOrderAddon[];
  workDate: string;
  accountNote: string;
  contentNote: string;
  contentReferences: string[];
};

type ProductionDraft = {
  callTime: string;
  options: ProductionCostOption[];
  productionNote: string;
};

type OperationDraft = {
  contentNote:string;
  contentReferences:string[];
  clientId: number;
  bundles: ProductionWorkOrderBundle[];
  addons: ProductionWorkOrderAddon[];
  workDate: string;
  callTime: string;
  options: ProductionCostOption[];
  accountNote: string;
  productionNote: string;
  operationNote: string;
};

const emptyState: ProductionState = {
  role: "viewer",
  canConvertInvoices: false,
  orders: [],
  clients: [],
  catalog: [],
  crew: [],
  modelCatalogUrl: "",
  canManageDirectory: false,
  pendingContentCount: 0,
  pendingProductionCount: 0,
  pendingOperationsCount: 0,
  finalApprovedCount: 0,
};

function blankAccountDraft(): AccountDraft {
  return { documentType: "media_guide", clientId: 0, bundles: [], addons: [], workDate: cairoToday(), accountNote: "", contentNote:"", contentReferences:[] };
}

function blankProductionDraft(): ProductionDraft {
  return { callTime: "", options: [], productionNote: "" };
}

function productionDraftFrom(order: ProductionWorkOrder): ProductionDraft {
  return {
    callTime: order.callTime,
    options: order.productionOptions.map((option) => ({ ...option, price: productionOptionPrice(option) })),
    productionNote: order.productionNote,
  };
}

function productionOptionPrice(option: ProductionCostOption) {
  return option.billingMode === "included" && option.price === 0.1 ? 0 : option.price;
}

function operationDraftFrom(order: ProductionWorkOrder): OperationDraft {
  return {contentNote:order.contentNote,contentReferences:order.contentReferences,
    clientId: order.clientId,
    bundles: order.bundles.map((bundle) => ({ ...bundle, inputs: [...bundle.inputs], outputs: [...bundle.outputs] })),
    addons: order.addons.map((addon) => ({ ...addon, inputs: [...addon.inputs], outputs: [...addon.outputs] })),
    workDate: order.workDate,
    callTime: order.callTime,
    options: order.productionOptions.map((option) => ({ ...option, price: productionOptionPrice(option) })),
    accountNote: order.accountNote,
    productionNote: order.productionNote,
    operationNote: order.operationNote,
  };
}

const optionLabels: Record<ProductionOptionType, string> = {
  photographer: "Photographer",
  videographer: "Videographer",
  model: "Model",
  blogger: "Blogger",
  location: "Location",
  studio: "Studio",
  hair_stylist: "Hair Stylist",
  makeup_stylist: "Makeup Stylist",
  stylist: "Stylist",
  art_director: "Art Director",
  custom: "Custom",
};

const optionTypes = Object.keys(optionLabels) as ProductionOptionType[];

function newProductionOption(): ProductionCostOption {
  return { id: crypto.randomUUID(), type: "photographer", crewMemberId: null, name: "", price: 0, billingMode: "included" };
}

function money(value: number) {
  return `${Number(value || 0).toLocaleString("en-US", { maximumFractionDigits: 2 })} EGP`;
}

function modelDirectoryLabel(member: ProductionState["crew"][number]) {
  if (member.category !== "model") return "";
  return member.modelGroup === "influencers" ? "Influencers" : member.modelGroup === "ugc" ? "UGC" : member.modelGroup === "stories" ? "Stories" : member.modelNationality === "foreign" ? "Foreign" : "Egyptian";
}

function modelRateSummary(member: ProductionState["crew"][number]) {
  if (member.category !== "model") return "";
  return [
    modelDirectoryLabel(member),
    member.hourlyRate !== null ? `${money(member.hourlyRate)} / hour` : "",
    member.dailyRate !== null ? `${money(member.dailyRate)} / day` : "",
  ].filter(Boolean).join(" · ");
}

function CatalogDetails({ label, name, price, inputs, outputs }: { label: string; name: string; price: number; inputs: string[]; outputs: string[] }) {
  return <article className={styles.catalogDetails}>
    <header><span>{label}</span><strong>{name}</strong><b>{money(price)}</b></header>
    <div><span><small>INPUTS</small>{inputs.length ? inputs.join(" · ") : "—"}</span><span><small>OUTPUTS</small>{outputs.length ? outputs.join(" · ") : "—"}</span></div>
  </article>;
}

function bundleFromCatalog(bundle: ProductionCatalogOption): ProductionWorkOrderBundle {
  return {
    id: `catalog-bundle-${bundle.id}`,
    catalogId: bundle.id,
    name: bundle.name,
    price: bundle.price,
    inputs: [...bundle.inputs],
    outputs: [...bundle.outputs],
    bundleTotal: bundle.bundleTotal,
  };
}

function newBundleSelection(): ProductionWorkOrderBundle {
  return { id: crypto.randomUUID(), catalogId: 0, name: "", price: 0, inputs: [], outputs: [], bundleTotal: null };
}

function BundlesEditor({ available, selected, onChange }: {
  available: ProductionCatalogOption[];
  selected: ProductionWorkOrderBundle[];
  onChange: (bundles: ProductionWorkOrderBundle[]) => void;
}) {
  const selectedIds = new Set(selected.filter((bundle) => bundle.catalogId > 0).map((bundle) => bundle.catalogId));
  const total = selected.reduce((sum, bundle) => sum + Number(bundle.price || 0), 0);
  const patchBundle = (id: string, values: Partial<ProductionWorkOrderBundle>) => onChange(selected.map((bundle) => bundle.id === id ? { ...bundle, ...values } : bundle));
  return <section className={styles.addonsEditor}>
    <header><div><span>BUNDLE BUILDER</span><strong>Add bundles, then customize every detail</strong><small>Choose from your saved bundles and freely edit the name, price, inputs, and outputs for this work order.</small></div><button type="button" className="secondary-button" disabled={!available.some((bundle) => !selectedIds.has(bundle.id)) || selected.length >= 10} onClick={() => onChange([...selected, newBundleSelection()])}><Plus size={15} /> Add new bundle</button></header>
    {selected.length ? <div className={styles.bundleBuilderList}>{selected.map((bundle, index) => {
      const currentAvailable = available.some((item) => item.id === bundle.catalogId);
      return <article className={styles.bundleBuilderRow} key={bundle.id}>
        <span className={styles.customAddonNumber}>BUNDLE {String(index + 1).padStart(2, "0")}</span>
        <label className={styles.bundlePicker}><span>Choose saved bundle</span><select required value={bundle.catalogId || ""} onChange={(event) => {
          const catalogBundle = available.find((item) => item.id === Number(event.target.value));
          if (catalogBundle) onChange(selected.map((item) => item.id === bundle.id ? { ...bundleFromCatalog(catalogBundle), id: bundle.id } : item));
        }}><option value="">Select bundle</option>{!currentAvailable && bundle.catalogId > 0 && <option value={bundle.catalogId}>{bundle.name} · unavailable</option>}{available.map((item) => <option key={item.id} value={item.id} disabled={item.id !== bundle.catalogId && selectedIds.has(item.id)}>{item.name} · {money(item.price)}</option>)}</select></label>
        <label><span>Bundle name</span><input required maxLength={300} value={bundle.name} onChange={(event) => patchBundle(bundle.id, { name: event.target.value })} placeholder="Bundle name" /></label>
        <label><span>Price · EGP</span><input required type="number" min="0" step="0.01" value={Number.isFinite(bundle.price) ? bundle.price : ""} onChange={(event) => patchBundle(bundle.id, { price: Number(event.target.value) })} placeholder="0" /></label>
        <label><span>Inputs <small>One per line</small></span><textarea rows={4} maxLength={3000} value={bundle.inputs.join("\n")} onChange={(event) => patchBundle(bundle.id, { inputs: draftDetailLines(event.target.value) })} placeholder="Photographer&#10;Camera&#10;Model" /></label>
        <label><span>Outputs <small>One per line</small></span><textarea rows={4} maxLength={3000} value={bundle.outputs.join("\n")} onChange={(event) => patchBundle(bundle.id, { outputs: draftDetailLines(event.target.value) })} placeholder="10 edited photos&#10;4 videos" /></label>
        <button type="button" onClick={() => onChange(selected.filter((item) => item.id !== bundle.id))} aria-label={`Remove bundle ${index + 1}`}><Trash2 size={16} /></button>
      </article>;
    })}</div> : <div className={styles.addonsEmpty}>Click “Add new bundle” to choose your first saved bundle.</div>}
    <footer><span>{selected.length} bundle{selected.length === 1 ? "" : "s"} selected</span><strong>{money(total)}</strong></footer>
  </section>;
}

function addonFromCatalog(addon: ProductionCatalogOption): ProductionWorkOrderAddon {
  return {
    id: `catalog-addon-${addon.id}`,
    catalogId: addon.id,
    name: addon.name,
    price: addon.price,
    inputs: [...addon.inputs],
    outputs: [...addon.outputs],
    appliesTo: addon.appliesTo,
    bundleTotal: addon.bundleTotal,
  };
}

function newCustomAddon(): ProductionWorkOrderAddon {
  return { id: crypto.randomUUID(), catalogId: null, name: "", price: 0, inputs: [], outputs: [], appliesTo: "", bundleTotal: null };
}

function selectedBundleNames(selected: ProductionWorkOrderBundle[], available: ProductionCatalogOption[]) {
  return new Set(selected.flatMap((bundle) => [
    bundle.name.trim().toLowerCase(),
    available.find((item) => item.id === bundle.catalogId)?.name.trim().toLowerCase() ?? "",
  ]).filter(Boolean));
}

function compatibleAddons(selected: ProductionWorkOrderAddon[], bundles: ProductionWorkOrderBundle[], available: ProductionCatalogOption[]) {
  const names = selectedBundleNames(bundles, available);
  return selected.filter((addon) => !addon.appliesTo || names.has(addon.appliesTo.trim().toLowerCase()));
}

function AddonsEditor({ available, selected, bundleSelected, onChange }: {
  available: ProductionCatalogOption[];
  selected: ProductionWorkOrderAddon[];
  bundleSelected: boolean;
  onChange: (addons: ProductionWorkOrderAddon[]) => void;
}) {
  const selectedCatalogIds = new Set(selected.flatMap((addon) => addon.catalogId ? [addon.catalogId] : []));
  const availableIds = new Set(available.map((addon) => addon.id));
  const catalogChoices = [...available, ...selected.filter((addon) => addon.catalogId && !availableIds.has(addon.catalogId)).map((addon): ProductionCatalogOption => ({
    id: addon.catalogId as number,
    kind: "addon",
    name: addon.name,
    price: addon.price,
    inputs: addon.inputs,
    outputs: addon.outputs,
    appliesTo: addon.appliesTo,
    bundleTotal: addon.bundleTotal,
  }))];
  const customAddons = selected.filter((addon) => addon.catalogId === null);
  const total = selected.reduce((sum, addon) => sum + Number(addon.price || 0), 0);
  const patchCustom = (id: string, values: Partial<ProductionWorkOrderAddon>) => onChange(selected.map((addon) => addon.id === id ? { ...addon, ...values } : addon));
  return <section className={styles.addonsEditor}>
    <header><div><span>ADD-ONS</span><strong>Choose more than one or create a custom item</strong><small>Every selected item is saved separately with its inputs, outputs, and price.</small></div><button type="button" className="secondary-button" disabled={!bundleSelected || selected.length >= 20} onClick={() => onChange([...selected, newCustomAddon()])}><Plus size={15} /> Custom add-on</button></header>
    {!bundleSelected ? <div className={styles.addonsEmpty}>Choose at least one bundle first to see its add-ons.</div> : <>
      {catalogChoices.length ? <div className={styles.addonChoices}>{catalogChoices.map((addon) => {
        const checked = selectedCatalogIds.has(addon.id);
        const unavailable = !availableIds.has(addon.id);
        return <label key={addon.id} className={checked ? styles.addonChoiceSelected : styles.addonChoice}>
          <input type="checkbox" checked={checked} disabled={!checked && selected.length >= 20} onChange={(event) => onChange(event.target.checked
            ? [...selected, addonFromCatalog(addon)]
            : selected.filter((item) => item.catalogId !== addon.id))} />
          <span><strong>{addon.name}</strong><small>{unavailable ? "No longer available · remove or choose another" : addon.inputs.join(" · ") || "Saved add-on"}</small></span><b>{money(addon.price)}</b>
        </label>;
      })}</div> : <div className={styles.addonsEmpty}>No saved add-ons match the selected bundles. You can still add a custom one.</div>}
      {customAddons.length > 0 && <div className={styles.customAddonList}>{customAddons.map((addon, index) => <div className={styles.customAddonRow} key={addon.id}>
        <span className={styles.customAddonNumber}>CUSTOM {String(index + 1).padStart(2, "0")}</span>
        <label><span>Name</span><input required maxLength={300} value={addon.name} onChange={(event) => patchCustom(addon.id, { name: event.target.value })} placeholder="Custom add-on name" /></label>
        <label><span>Price · EGP</span><input required type="number" min="0" step="0.01" value={Number.isFinite(addon.price) ? addon.price : ""} onChange={(event) => patchCustom(addon.id, { price: Number(event.target.value) })} placeholder="0" /></label>
        <label><span>Inputs <small>One per line</small></span><textarea rows={3} maxLength={3000} value={addon.inputs.join("\n")} onChange={(event) => patchCustom(addon.id, { inputs: draftDetailLines(event.target.value) })} placeholder="Photographer&#10;Camera" /></label>
        <label><span>Outputs <small>One per line</small></span><textarea rows={3} maxLength={3000} value={addon.outputs.join("\n")} onChange={(event) => patchCustom(addon.id, { outputs: draftDetailLines(event.target.value) })} placeholder="10 edited photos" /></label>
        <button type="button" onClick={() => onChange(selected.filter((item) => item.id !== addon.id))} aria-label={`Remove custom add-on ${index + 1}`}><Trash2 size={16} /></button>
      </div>)}</div>}
    </>}
    <footer><span>{selected.length} selected</span><strong>{money(total)}</strong></footer>
  </section>;
}

const crewCategoryByOption: Partial<Record<ProductionOptionType, ProductionCrewCategory>> = {
  model: "model",
  photographer: "photographer",
  videographer: "videographer",
};

function ProductionOptionsEditor({ options, crew, modelCatalogUrl, onChange }: {
  options: ProductionCostOption[];
  crew: ProductionState["crew"];
  modelCatalogUrl: string;
  onChange: (options: ProductionCostOption[]) => void;
}) {
  const extraTotal = options.reduce((sum, option) => sum + (option.billingMode === "extra" ? Number(option.price || 0) : 0), 0);
  const patch = (id: string, values: Partial<ProductionCostOption>) => onChange(options.map((option) => option.id === id ? { ...option, ...values } : option));
  return <section className={styles.optionsEditor}>
    <header><div><span>PRODUCTION OPTIONS</span><strong>Add every resource separately</strong><small>Choose whether each price is already included in the bundle or must be billed as an extra.</small></div><button type="button" className="secondary-button" onClick={() => onChange([...options, newProductionOption()])}><Plus size={15} /> Add option</button></header>
    {options.length ? <div className={styles.optionRows}>{options.map((option, index) => {
      const directoryCategory = crewCategoryByOption[option.type];
      const isCameraCrew = directoryCategory === "photographer" || directoryCategory === "videographer";
      const availableCrew = directoryCategory ? crew.filter((member) => member.active && (isCameraCrew
        ? member.category === "photographer" || member.category === "videographer"
        : member.category === directoryCategory)) : [];
      const selectedMember = option.crewMemberId ? crew.find((member) => member.id === option.crewMemberId) : undefined;
      return <div className={styles.optionRow} key={option.id}>
        <span className={styles.optionNumber}>{String(index + 1).padStart(2, "0")}</span>
        <label><span>Option</span><select value={option.type} onChange={(event) => patch(option.id, { type: event.target.value as ProductionOptionType, crewMemberId: null, name: "", customLabel: "" })}>{optionTypes.map((type) => <option key={type} value={type}>{optionLabels[type]}</option>)}</select></label>
        <div className={styles.resourceField}>
          {option.type === "custom" && <label><span>Resource / service type</span><input required maxLength={300} value={option.customLabel ?? ""} onChange={(event) => patch(option.id, { customLabel: event.target.value })} placeholder="e.g. Set designer, lighting technician" /></label>}
          {directoryCategory && <label><span>Saved talent / crew</span><select value={option.crewMemberId ? String(option.crewMemberId) : "manual"} onChange={(event) => {
            const crewMemberId = event.target.value === "manual" ? null : Number(event.target.value);
            const member = crew.find((item) => item.id === crewMemberId);
            patch(option.id, { crewMemberId, name: member?.name ?? "" });
          }}><option value="manual">Use someone not listed</option>{option.crewMemberId && !availableCrew.some(member => member.id === option.crewMemberId) && <option value={option.crewMemberId} disabled>{selectedMember?.name || option.name || "Saved talent / crew"} · unavailable</option>}{availableCrew.map((member) => <option key={member.id} value={member.id}>{member.name}{isCameraCrew ? ` · ${optionLabels[member.category]}` : member.category === "model" ? ` · ${modelDirectoryLabel(member)}` : ""}{member.phone ? ` · ${member.phone}` : ""}</option>)}</select></label>}
          <label><span>{option.type === "custom" ? "Person name" : "Name / details"}</span><input required maxLength={300} value={option.name} onChange={(event) => patch(option.id, { name: event.target.value })} placeholder={option.type === "custom" ? "Enter the person’s name" : `Enter ${optionLabels[option.type].toLowerCase()} name`} /></label>
          {selectedMember?.phone && <small className={styles.memberPhone}>Saved phone · {selectedMember.phone}</small>}
          {selectedMember?.category === "model" && <small className={styles.memberRate}>{modelRateSummary(selectedMember)}</small>}
          {option.type === "model" && (selectedMember?.profileUrl || modelCatalogUrl) && <div className={styles.catalogueHint}><span>Need to check the model first?</span>{selectedMember?.profileUrl && <a href={selectedMember.profileUrl} target="_blank" rel="noreferrer"><ExternalLink size={13} /> View {selectedMember.name}&apos;s portfolio</a>}{modelCatalogUrl && <a href={modelCatalogUrl} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Open model catalogue</a>}</div>}
        </div>
        <label><span>Price treatment</span><select value={option.billingMode} onChange={(event) => patch(option.id, { billingMode: event.target.value as ProductionCostOption["billingMode"] })}><option value="included">Included in bundle</option><option value="extra">Extra cost</option></select></label>
        <label><span>{option.billingMode === "extra" ? "Extra price" : "Resource price"} · EGP</span><input required type="number" min="0" step="0.01" value={Number.isFinite(option.price) ? option.price : ""} onChange={(event) => patch(option.id, { price: Number(event.target.value) })} placeholder="0" /></label>
        <button type="button" className={styles.removeOption} onClick={() => onChange(options.filter((item) => item.id !== option.id))} aria-label="Remove production option"><Trash2 size={16} /></button>
      </div>;
    })}</div> : <div className={styles.noOptions}><Plus size={18} /><span>No production options yet. Press <strong>Add option</strong> to start.</span></div>}
    <footer><span>Extra amount added to bundle <small>Included resources do not increase the invoice</small></span><strong>{money(extraTotal)}</strong></footer>
  </section>;
}

function prettyDate(value: string) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(`${value}T12:00:00`));
}

function createdDate(value: string) {
  const parsed = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10);
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", day: "2-digit", month: "short", year: "numeric" }).format(parsed);
}

function statusLabel(order: ProductionWorkOrder) {
  if (order.status === "pending_content") return "Waiting for Content Creator";
  if (order.status === "pending_production") return "Awaiting Account Manager completion";
  if (order.status === "pending_operations") return "Waiting for Operation Manager";
  return "Final approved";
}

function roleLabel(role: ProductionState["role"]) {
  if (role === "content_creator") return "Content Creator";
  if (role === "account_manager") return "Account Manager";
  if (role === "production_manager") return "Production Manager";
  if (role === "operation_manager") return "Operation Manager";
  if (role === "administrator") return "Administrator";
  return "Production viewer";
}

function WorkflowModal({ title, description, onClose, children }: { title: string; description: string; onClose: () => void; children: React.ReactNode }) {
  return <div className={styles.modalLayer} role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className={styles.modalCard} role="dialog" aria-modal="true" aria-label={title}>
      <header><div><span>FMG PRODUCTION WORKFLOW</span><h2>{title}</h2><p>{description}</p></div><button type="button" onClick={onClose} aria-label="Close"><X size={19} /></button></header>
      {children}
    </section>
  </div>;
}

function ContentBrief({ order }: { order: ProductionWorkOrder }) {
  if (!order.contentSubmittedAt) return null;
  return <section className={styles.contentBrief}><strong>Content brief · {order.contentCreatorName}</strong><p>{order.contentNote}</p><div>{order.contentReferences.map((url, index) => <a key={index} href={url} target="_blank" rel="noopener noreferrer">Reference {index + 1} <ExternalLink size={13} /></a>)}</div></section>;
}

function ValueField({ label, value, icon }: { label: string; value: string; icon?: React.ReactNode }) {
  return <div className={styles.valueField}><span>{icon}{label}</span><strong>{value || "—"}</strong></div>;
}

type ExistingInvoiceOption = {
  id: number;
  generatedCode: string;
  date: string;
  total: number;
  currency: string;
  project: string;
  categoryName: string;
};

function LinkExistingInvoiceModal({ order, saving, onClose, onLink }: {
  order: ProductionWorkOrder;
  saving: boolean;
  onClose: () => void;
  onLink: (invoiceId: number) => Promise<void>;
}) {
  const workspaceActive = useWorkspaceActive();
  const titleId = useId();
  const [invoices, setInvoices] = useState<ExistingInvoiceOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [reload, setReload] = useState(0);
  const dialogRef = useRef<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    void fetch(`/api/production?invoiceOptionsFor=${order.id}`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const result = await response.json() as { invoices?: ExistingInvoiceOption[]; error?: string };
        if (!response.ok) throw new Error(result.error || "Could not load available invoices.");
        if (!cancelled) setInvoices(result.invoices ?? []);
      }).catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load available invoices.");
      }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; controller.abort(); };
  }, [order.id, reload]);

  useEffect(() => {
    if (!workspaceActive) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    searchRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.getClientRects().length) previousFocus.focus();
    };
  }, [workspaceActive]);

  const search = query.trim().toLowerCase();
  const visibleInvoices = invoices.filter(invoice => !search || [invoice.generatedCode, invoice.project, invoice.categoryName, invoice.date].some(value => value.toLowerCase().includes(search)));
  const selectedInvoice = invoices.find(invoice => invoice.id === selectedId);

  function refreshInvoices() {
    setLoading(true);
    setError("");
    setInvoices([]);
    setSelectedId(null);
    setReload(value => value + 1);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedInvoice || saving || loading) return;
    setError("");
    try { await onLink(selectedInvoice.id); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not link this invoice."); }
  }

  function dialogKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") { event.preventDefault(); if (!saving) onClose(); }
    if (event.key !== "Tab") return;
    const elements = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]') ?? []);
    const first = elements[0];
    const last = elements.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }

  return <div className={styles.modalLayer} role="presentation" onMouseDown={event => event.target === event.currentTarget && !saving && onClose()}>
    <section ref={dialogRef} className={`${styles.modalCard} ${styles.invoiceLinkModal}`} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={dialogKeyDown}>
      <header><div><span>CONNECT YOUR DOCUMENTS</span><h2 id={titleId}>Link existing invoice</h2><p>{order.code} · {order.clientName}</p></div><button type="button" onClick={onClose} disabled={saving} aria-label="Close"><X size={19} /></button></header>
      <form className={styles.invoiceLinkForm} onSubmit={submit}>
        <div className={styles.invoiceLinkHint}><Link2 size={18} /><p>Choose an unlinked invoice for this client. Its number, amount and details stay unchanged.</p></div>
        <label className={styles.invoiceLinkSearch}><Search size={17} /><input ref={searchRef} value={query} onChange={event => setQuery(event.target.value)} disabled={saving} placeholder="Search invoice number or project…" aria-label="Search available invoices" /></label>
        {error && <div className={styles.invoiceLinkError} role="alert"><span>{error}</span><button type="button" disabled={saving || loading} onClick={refreshInvoices}>Refresh invoices</button></div>}
        <div className={styles.invoiceListHeading}><span>AVAILABLE INVOICES</span><strong>{loading ? "Loading…" : `${visibleInvoices.length} shown`}</strong></div>
        <fieldset className={styles.invoiceChoices} disabled={saving || loading} aria-label="Choose an invoice" aria-busy={loading}>
          {loading ? <div className={styles.invoiceLinkEmpty} role="status"><LoaderCircle size={22} className={styles.convertingIcon} /><strong>Loading invoices…</strong></div>
            : visibleInvoices.length ? visibleInvoices.map(invoice => <label key={invoice.id} className={`${styles.invoiceChoice} ${selectedId === invoice.id ? styles.invoiceChoiceSelected : ""}`}>
              <input type="radio" name="existing-invoice" value={invoice.id} checked={selectedId === invoice.id} onChange={() => setSelectedId(invoice.id)} />
              <span className={styles.invoiceChoiceDetails}><strong>{invoice.generatedCode}</strong><span>{prettyDate(invoice.date)} · {invoice.categoryName}</span>{invoice.project && <small>{invoice.project}</small>}</span>
              <strong className={styles.invoiceChoiceAmount}>{invoice.currency} {new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 }).format(invoice.total)}</strong>
            </label>)
              : !error && <div className={styles.invoiceLinkEmpty}><Inbox size={25} /><strong>{search ? "No invoices match your search" : "No available invoices for this client"}</strong><p>{search ? "Try another invoice number or clear your search." : "Only existing invoices that are not linked to another work order appear here."}</p></div>}
        </fieldset>
        <footer><span>{selectedInvoice ? <><small>SELECTED INVOICE</small><strong>{selectedInvoice.generatedCode}</strong></> : "Select an invoice to continue"}</span><div><button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button><button type="submit" className="primary-button" disabled={!selectedInvoice || saving || loading}>{saving ? <><LoaderCircle size={16} className={styles.convertingIcon} /> Linking…</> : <><Link2 size={16} /> Link invoice</>}</button></div></footer>
      </form>
    </section>
  </div>;
}

function UnlinkInvoiceModal({ order, saving, onClose, onUnlink }: {
  order: ProductionWorkOrder;
  saving: boolean;
  onClose: () => void;
  onUnlink: () => Promise<void>;
}) {
  const workspaceActive = useWorkspaceActive();
  const titleId = useId(), descriptionId = useId();
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!workspaceActive) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    cancelRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.getClientRects().length) previousFocus.focus();
    };
  }, [workspaceActive]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving || submittingRef.current) return;
    submittingRef.current = true;
    setError("");
    try { await onUnlink(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not unlink this invoice."); }
    finally { submittingRef.current = false; }
  }

  function dialogKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") { event.preventDefault(); if (!saving && !submittingRef.current) onClose(); }
    if (event.key !== "Tab") return;
    const elements = Array.from(dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    const first = elements[0];
    const last = elements.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }

  return <div className={styles.modalLayer} role="presentation" onMouseDown={event => event.target === event.currentTarget && !saving && !submittingRef.current && onClose()}>
    <section ref={dialogRef} className={`${styles.modalCard} ${styles.invoiceUnlinkModal}`} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} onKeyDown={dialogKeyDown}>
      <header><div><span>UPDATE INVOICE CONNECTION</span><h2 id={titleId}>Unlink this invoice?</h2><p>{order.clientName}</p></div><button type="button" onClick={onClose} disabled={saving} aria-label="Close"><X size={19} /></button></header>
      <form className={styles.invoiceLinkForm} onSubmit={submit}>
        <div className={styles.invoiceUnlinkSummary}><span><small>WORK ORDER</small><strong>{order.code}</strong></span><Unlink2 size={22} /><span><small>LINKED INVOICE</small><strong>{order.draftInvoiceCode || `Invoice #${order.draftInvoiceId}`}</strong></span></div>
        <p id={descriptionId} className={styles.invoiceUnlinkDescription}>This removes the connection only. The invoice stays available with the same number, details and payments. You can choose another invoice next.</p>
        {error && <div className={styles.invoiceLinkError} role="alert"><span>{error}</span></div>}
        <footer><span>No invoice will be deleted.</span><div><button ref={cancelRef} type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button><button type="submit" className="primary-button" disabled={saving}>{saving ? <><LoaderCircle size={16} className={styles.convertingIcon} /> Unlinking…</> : <><Unlink2 size={16} /> Unlink invoice</>}</button></div></footer>
      </form>
    </section>
  </div>;
}

export function WorkOrderPanel({ showToast, onWorkspaceChanged, onOpenDraftInvoice, initialOrderId, clientRevision = "" }: {
  clientRevision?: string;
  initialOrderId?: number | null;
  showToast: (message: string) => void;
  onWorkspaceChanged?: () => Promise<void>;
  onOpenDraftInvoice?: (invoiceId: number) => void;
}) {
  const workspaceActive = useWorkspaceActive();
  const [state, setState] = useState<ProductionState>(emptyState);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [convertingOrderId, setConvertingOrderId] = useState<number | null>(null);
  const [linkingOrder, setLinkingOrder] = useState<ProductionWorkOrder | null>(null);
  const [unlinkingOrder, setUnlinkingOrder] = useState<ProductionWorkOrder | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [completing, setCompleting] = useState<ProductionWorkOrder | null>(null);
  const [adminEditing, setAdminEditing] = useState<ProductionWorkOrder | null>(null);
  const [previewOrder, setPreviewOrder] = useState<ProductionWorkOrder | null>(null);
  const [filter, setFilter] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sortOrder, setSortOrder] = useState<"created_at" | "production_date">("production_date");
  const [expandedOrderIds, setExpandedOrderIds] = useState<number[]>([]);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [accountDraft, setAccountDraft] = useState<AccountDraft>(blankAccountDraft);
  const [productionDraft, setProductionDraft] = useState<ProductionDraft>(blankProductionDraft);
  const [adminDraft, setAdminDraft] = useState<OperationDraft | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);
  const loadedClientRevision = useRef<string | null>(null);
  const directoryLoad = useRef<AbortController | null>(null);
  const initialOrderHandled = useRef(false);

  useEffect(() => {
    if (saving || loadedClientRevision.current === clientRevision) return;
    const controller = new AbortController();
    directoryLoad.current = controller;
    void fetch("/api/production", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      const result = await response.json() as ProductionState | { error?: string };
      if (!response.ok) throw new Error("error" in result && result.error ? result.error : "Could not load production work orders.");
      if (!controller.signal.aborted) {
        const next = result as ProductionState;
        const directoryOnly = loadedClientRevision.current !== null;
        loadedClientRevision.current = clientRevision;
        setState(current => directoryOnly ? { ...current, clients: next.clients } : next);
        if (!initialOrderHandled.current && initialOrderId) {
          const linked = next.orders.find((order) => order.id === initialOrderId);
          if (linked) { setSearchQuery(linked.code); setExpandedOrderIds([linked.id]); setPreviewOrder(linked); }
          else showToast("The linked work order is unavailable or outside your account access.");
        }
        initialOrderHandled.current = true;
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) showToast(error instanceof Error ? error.message : "Could not load production work orders.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); };
    // Refresh reference data without reopening the initial order or resetting drafts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientRevision, saving]);

  useEffect(() => {
    if (!previewOrder || !workspaceActive) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !downloadingPdf) setPreviewOrder(null);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [downloadingPdf, previewOrder, workspaceActive]);

  const bundles = useMemo(() => state.catalog.filter((item) => item.kind === "package"), [state.catalog]);
  const addons = useMemo(() => state.catalog.filter((item) => item.kind === "addon"), [state.catalog]);
  const matchingAddons = useMemo(() => {
    const selectedNames = selectedBundleNames(accountDraft.bundles, bundles);
    return addons.filter((item) => !item.appliesTo || selectedNames.has(item.appliesTo.toLowerCase()));
  }, [accountDraft.bundles, addons, bundles]);
  const adminAddons = useMemo(() => {
    const selectedNames = selectedBundleNames(adminDraft?.bundles ?? [], bundles);
    return addons.filter((item) => !item.appliesTo || selectedNames.has(item.appliesTo.toLowerCase()));
  }, [addons, adminDraft?.bundles, bundles]);
  const [sortDirection, setSortDirection] = useState<"desc" | "asc">("desc");
  const visibleOrders = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const matches = state.orders.filter((order) => {
      if (!matchesFilter(filter, order.status)) return false;
      if (dateFrom && order.workDate < dateFrom) return false;
      if (dateTo && order.workDate > dateTo) return false;
      if (!query) return true;
      return [order.code, order.clientName, order.bundles.map((bundle) => bundle.name).join(" "), order.addons.map((addon) => addon.name).join(" "), order.createdByName, order.productionManagerName, order.operationManagerName]
        .some((value) => value.toLowerCase().includes(query));
    });
    return [...matches].sort((left, right) => {
      const comparison = sortOrder === "production_date"
        ? left.workDate.localeCompare(right.workDate) || left.createdAt.localeCompare(right.createdAt)
        : left.createdAt.localeCompare(right.createdAt);
      return (comparison || left.id - right.id) * (sortDirection === "asc" ? 1 : -1);
    });
  }, [dateFrom, dateTo, filter, searchQuery, sortOrder, sortDirection, state.orders]);
  const canCreate = state.role === "account_manager" || state.role === "administrator";
  const canComplete = state.role === "account_manager" || state.role === "administrator";
  const canManagerEdit = canCreate;
  const canBackdate = state.role === "administrator";
  const today = cairoToday();

  function toggleOrderDetails(orderId: number) {
    setExpandedOrderIds((current) => current.includes(orderId)
      ? []
      : [orderId]);
  }

  async function mutate(body: Record<string, unknown>) {
    directoryLoad.current?.abort();
    setSaving(true);
    try {
      const response = await fetch("/api/production", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json() as ProductionState | { error?: string };
      if (!response.ok) throw new Error("error" in result && result.error ? result.error : "Could not save this work order.");
      setState(result as ProductionState);
      return result as ProductionState;
    } finally {
      setSaving(false);
    }
  }

  async function createOrder(event: React.FormEvent) {
    event.preventDefault();
    if (!accountDraft.clientId || !accountDraft.bundles.length || !accountDraft.workDate) return showToast("Choose the client, at least one bundle, and production date.");
    if (!canSetWorkOrderDate(accountDraft.workDate, canBackdate)) return showToast(WORK_ORDER_DATE_ERROR);
    const confirmed = window.confirm("حفظ أمر الشغل؟ يمكنك تعديل التفاصيل واستكمال الموارد بعد الحفظ.");
    if (!confirmed) return;
    try {
      await mutate({ action: "create", data: prepareWorkOrderDraft(accountDraft) });
      setAccountDraft(blankAccountDraft());
      setCreateOpen(false);
      setFilter([]);
      showToast("Work order saved. Complete the shoot resources when ready.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not submit the work order.");
    }
  }

  function openCompletion(order: ProductionWorkOrder) {
    setCompleting(order);
    setProductionDraft(productionDraftFrom(order));
  }

  async function completeOrder(event: React.FormEvent) {
    event.preventDefault();
    if (!completing) return;
    if (!productionDraft.options.length) return showToast("Add at least one production option.");
    const confirmed = window.confirm("اعتماد أمر الشغل؟ لن يتم إنشاء فاتورة تلقائيًا، ويمكنك تعديله لاحقًا.");
    if (!confirmed) return;
    try {
      await mutate({ action: "complete", id: completing.id, data: productionDraft });
      setCompleting(null);
      setProductionDraft(blankProductionDraft());
      setFilter(["final_approved"]);
      showToast(completing.draftInvoiceId ? "Work order ready. Its linked invoice remains available." : "Work order ready. Convert to invoice or link an existing invoice when needed.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not approve the production details.");
    }
  }

  function openAdminEdit(order: ProductionWorkOrder) {
    setAdminEditing(order);
    setAdminDraft(operationDraftFrom(order));
  }

  async function saveAdminEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!adminEditing || !adminDraft) return;
    if (!adminDraft.clientId || !adminDraft.bundles.length || !adminDraft.workDate) return showToast("Choose the client, at least one bundle, and production date.");
    if (!canSetWorkOrderDate(adminDraft.workDate, canBackdate, adminEditing.workDate)) return showToast(WORK_ORDER_DATE_ERROR);
    const confirmed = window.confirm("Save these manager corrections? The work order will stay in its current approval stage.");
    if (!confirmed) return;
    try {
      const nextState = await mutate({ action: "managerEdit", id: adminEditing.id, data: prepareWorkOrderDraft(adminDraft) });
      const editedOrder = nextState.orders.find((order) => order.id === adminEditing.id);
      if (adminEditing.status === "final_approved") await onWorkspaceChanged?.();
      if (previewOrder?.id === adminEditing.id && editedOrder) setPreviewOrder(editedOrder);
      setAdminEditing(null);
      setAdminDraft(null);
      showToast(`${adminEditing.code} was updated and remains ${statusLabel(adminEditing)}.${adminEditing.draftInvoiceId ? adminEditing.invoiceLinkKind === "existing" ? " The existing invoice was kept unchanged." : " Its linked invoice is synchronized only while Draft." : ""}`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not edit the work order.");
    }
  }

  async function deleteOrder(order: ProductionWorkOrder) {
    const invoiceNote = order.draftInvoiceId ? "\n\nThe linked invoice will remain available in Invoices." : "";
    if (!window.confirm(`Delete ${order.code} for ${order.clientName}? This cannot be undone.${invoiceNote}`)) return;
    try {
      await mutate({ action: "delete", id: order.id });
      setExpandedOrderIds((current) => current.filter((id) => id !== order.id));
      if (previewOrder?.id === order.id) setPreviewOrder(null);
      if (adminEditing?.id === order.id) { setAdminEditing(null); setAdminDraft(null); }
      if (completing?.id === order.id) setCompleting(null);
      showToast(`${order.code} was deleted. ${order.draftInvoiceId ? "Its linked invoice was kept." : ""}`.trim());
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not delete the work order.");
    }
  }

  async function convertToInvoice(order: ProductionWorkOrder) {
    if (!state.canConvertInvoices || saving || convertingOrderId !== null) return;
    setConvertingOrderId(order.id);
    try {
      const nextState = await mutate({ action: "convertInvoice", id: order.id });
      const invoiceCode = nextState.orders.find((item) => item.id === order.id)?.draftInvoiceCode;
      showToast(invoiceCode ? `${order.code} converted to ${invoiceCode}.` : `${order.code} converted to invoice successfully.`);
      await onWorkspaceChanged?.();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not create invoice.");
    } finally {
      setConvertingOrderId(null);
    }
  }

  async function linkExistingInvoice(invoiceId: number) {
    if (!linkingOrder || saving || convertingOrderId !== null) return;
    const nextState = await mutate({ action: "linkInvoice", id: linkingOrder.id, invoiceId });
    const updatedOrder = nextState.orders.find(order => order.id === linkingOrder.id);
    if (previewOrder?.id === linkingOrder.id && updatedOrder) setPreviewOrder(updatedOrder);
    setLinkingOrder(null);
    showToast(`${linkingOrder.code} linked to ${updatedOrder?.draftInvoiceCode || "the selected invoice"}. Invoice details are unchanged.`);
    await onWorkspaceChanged?.();
  }

  async function unlinkInvoice() {
    if (!unlinkingOrder?.draftInvoiceId || saving || convertingOrderId !== null) return;
    const nextState = await mutate({ action: "unlinkInvoice", id: unlinkingOrder.id, invoiceId: unlinkingOrder.draftInvoiceId });
    const updatedOrder = nextState.orders.find(order => order.id === unlinkingOrder.id);
    if (previewOrder?.id === unlinkingOrder.id && updatedOrder) setPreviewOrder(updatedOrder);
    setUnlinkingOrder(null);
    if (updatedOrder && !updatedOrder.draftInvoiceId && nextState.canLinkExistingInvoices) setLinkingOrder(updatedOrder);
    showToast(`${unlinkingOrder.draftInvoiceCode || "Invoice"} unlinked from ${unlinkingOrder.code}. The invoice and its payments were kept.`);
    try { await onWorkspaceChanged?.(); }
    catch { showToast("Invoice unlinked successfully. Refresh the workspace to update the other views."); }
  }

  function printWorkOrder() {
    if (!previewOrder) return;
    const cleanup = () => document.body.classList.remove("work-order-printing");
    document.body.classList.add("work-order-printing");
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
    window.setTimeout(cleanup, 30_000);
  }

  async function downloadWorkOrder() {
    if (!previewOrder || !sheetRef.current || downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      const images = Array.from(sheetRef.current.querySelectorAll("img"));
      await Promise.all(images.map((image) => image.decode().catch(() => undefined)));
      const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
        import("html2canvas"),
        import("jspdf"),
      ]);
      const canvas = await html2canvas(sheetRef.current, {
        scale: 2,
        useCORS: true,
        backgroundColor: "#ffffff",
        logging: false,
      });
      const document = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: true });
      const pageWidth = document.internal.pageSize.getWidth();
      const pageHeight = document.internal.pageSize.getHeight();
      document.addImage(canvas.toDataURL("image/jpeg", 0.95), "JPEG", 0, 0, pageWidth, pageHeight, undefined, "FAST");
      const filename = `${previewOrder.code.replace(/[^A-Za-z0-9_-]+/g, "-")}-${previewOrder.clientName.replace(/[^A-Za-z0-9_-]+/g, "-")}.pdf`;
      document.save(filename);
      showToast(`${previewOrder.code} downloaded as PDF.`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not download this work order.");
    } finally {
      setDownloadingPdf(false);
    }
  }

  if (loading) return <section className={styles.loading}><LoaderCircle size={28} /><h2>Loading Production…</h2><p>Preparing the work-order inbox.</p></section>;

  return <section className={styles.workspace}>
    <div className={styles.workflowHeader}>
      <div className={styles.roleCard}><span><FileCheck2 size={18} /></span><div><small>YOUR WORKFLOW ROLE</small><strong>{roleLabel(state.role)}</strong><p>Account Manager owns the brief, shoot resources and final work order.</p></div></div>
      <div className={styles.stageStats}>
        <article><span className={styles.pendingDot} /><div><small>TO COMPLETE</small><strong>{state.pendingProductionCount}</strong></div></article>

        <article><span className={styles.readyDot} /><div><small>FINAL APPROVED</small><strong>{state.finalApprovedCount}</strong></div></article>
      </div>
      {canCreate && <button className="primary-button" onClick={() => setCreateOpen(true)}><Plus size={16} /> New work order</button>}
    </div>

    {state.role === "viewer" && <div className={styles.roleWarning}><LockKeyhole size={21} /><div><strong>Production role is not configured</strong><p>Ask the administrator to set this account&apos;s role to Account Manager.</p></div></div>}

    <section className={styles.inboxPanel}>
      <div className={styles.inboxHeading}><div><span>PRODUCTION PIPELINE</span><h2>Media Guide work orders</h2><p>Account Manager · scope, references, resources and completion</p></div><MultiSelectFilter label="Stage" ariaLabel="Filter work orders by stage" value={filter} onChange={setFilter} allLabel={`All stages - ${state.orders.length}`} options={[
        {value: "pending_production", label: `To complete - ${state.pendingProductionCount}`},
        {value: "final_approved", label: `Final - ${state.finalApprovedCount}`},
      ]} /></div>

      <div className={styles.orderToolbar}>
        <label className={styles.orderSearch}><Search size={16} /><input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search by client, order code, bundle, or manager…" aria-label="Search work orders" />{searchQuery && <button type="button" onClick={() => setSearchQuery("")} aria-label="Clear work-order search"><X size={14} /></button>}</label>
        <div className={styles.dateRange} aria-label="Filter work orders by production date">
          <label><span>FROM</span><input type="date" value={dateFrom} max={dateTo || undefined} onChange={(event) => setDateFrom(event.target.value)} aria-label="Work orders from date" /></label>
          <ArrowRight size={14} />
          <label><span>TO</span><input type="date" value={dateTo} min={dateFrom || undefined} onChange={(event) => setDateTo(event.target.value)} aria-label="Work orders to date" /></label>
          {(dateFrom || dateTo) && <button type="button" onClick={() => { setDateFrom(""); setDateTo(""); }} aria-label="Clear date range"><X size={14} /></button>}
        </div>
        <div className={styles.sortingControls}><label className={styles.orderSort}><ListFilter size={15} /><span>Sort by</span><select aria-label="Sort work orders by" value={sortOrder} onChange={(event) => setSortOrder(event.target.value as typeof sortOrder)}><option value="production_date">Production date</option><option value="created_at">Work order creation</option></select></label><label className={styles.orderSort}><span>Order</span><select aria-label="Work order sort direction" value={sortDirection} onChange={(event) => setSortDirection(event.target.value as typeof sortDirection)}><option value="desc">Newest to oldest</option><option value="asc">Oldest to newest</option></select></label></div>
        <span className={styles.resultCount} role="status" aria-live="polite">Total: <strong>{visibleOrders.length}</strong> {visibleOrders.length === 1 ? "order" : "orders"} shown</span>
      </div>

      {visibleOrders.length ? <div className={styles.orderGrid}>{visibleOrders.map((order, index) => {
        const pendingContent = order.status === "pending_content";
        const pending = order.status === "pending_production";
        const pendingOperations = order.status === "pending_operations";
        const finalApproved = order.status === "final_approved";
        const expanded = expandedOrderIds.includes(order.id);
        return <article key={order.id} className={`${styles.orderCard} ${pending || pendingContent ? styles.cardPending : pendingOperations ? styles.cardOperations : styles.cardReady}`}>
          <header className={`${styles.orderCardHeader} ${expanded ? styles.orderCardHeaderOpen : ""}`}>
            <button type="button" className={styles.orderCardToggle} aria-expanded={expanded} aria-controls={`work-order-details-${order.id}`} onClick={() => toggleOrderDetails(order.id)}>
              <div className={styles.orderIdentity}><b className={styles.rowNumber}>#{index + 1}</b><span className={pending || pendingContent ? styles.statusPending : pendingOperations ? styles.statusOperations : styles.statusReady}>{finalApproved ? <CheckCircle2 size={13} /> : <Clock3 size={13} />}{statusLabel(order)}</span><div><h3>{order.clientName}</h3><span className={styles.orderCode}>{order.code}</span></div><p>Media Guide work order</p></div>
              <div className={styles.orderDates}>
                <div className={styles.orderSchedule}><CalendarDays size={18} /><span><small>PRODUCTION DATE</small><strong>{prettyDate(order.workDate)}</strong>{!pending && order.callTime && <em><Clock3 size={11} /> {order.callTime}</em>}</span></div>
                <div className={styles.orderSchedule}><NotebookPen size={18} /><span><small>ORDER CREATED</small><strong>{createdDate(order.createdAt)}</strong><em>By {order.createdByName || "Account Manager"}</em></span></div>
              </div>
              <span className={styles.locked}><LockKeyhole size={14} /> {finalApproved ? canManagerEdit ? "Final · editable" : "Final locked" : "Stage locked"}</span>
              <span className={styles.expandControl}><span>{expanded ? "Hide details" : "View details"}</span><ChevronDown className={expanded ? styles.chevronOpen : ""} size={18} /></span>
            </button>
            <div className={styles.invoiceOverview}>
              <div className={`${styles.invoiceStatus} ${order.draftInvoiceId ? styles.invoiceConverted : ""}`}>
                <span className={styles.invoiceStatusIcon}>{order.draftInvoiceId ? <CheckCircle2 size={18} /> : <FileCheck2 size={18} />}</span>
                <span><strong>{order.draftInvoiceId ? order.invoiceLinkKind === "existing" ? "Linked to invoice" : "Converted to invoice" : "No invoice linked"}</strong><small>{order.draftInvoiceId ? order.draftInvoiceCode || "Invoice linked" : finalApproved ? state.canConvertInvoices ? "Invoice number assigned when converted" : "Only an administrator can convert this order" : state.canLinkExistingInvoices ? "Link an existing invoice, or complete this order for administrator conversion" : "Complete and approve this order first"}</small></span>
              </div>
              {order.draftInvoiceId ? <div className={styles.invoiceActions}>
                {onOpenDraftInvoice && <button type="button" className={`${styles.previewButton} ${styles.invoiceAction}`} disabled={saving || convertingOrderId !== null} onClick={() => onOpenDraftInvoice(order.draftInvoiceId!)}><ExternalLink size={15} /> Open invoice</button>}
                {state.canLinkExistingInvoices && <button type="button" className={`${styles.previewButton} ${styles.invoiceAction} ${styles.unlinkInvoiceAction}`} disabled={saving || convertingOrderId !== null} onClick={() => setUnlinkingOrder(order)}><Unlink2 size={15} /> Unlink invoice</button>}
              </div> : (state.canConvertInvoices || state.canLinkExistingInvoices) && <div className={styles.invoiceActions}>
                {state.canLinkExistingInvoices && <button type="button" className={`${styles.previewButton} ${styles.invoiceAction}`} disabled={saving || convertingOrderId !== null} onClick={() => setLinkingOrder(order)}><Link2 size={15} /> Link existing invoice</button>}
                {state.canConvertInvoices && <button type="button" className={`${styles.completeButton} ${styles.invoiceAction}`} disabled={!finalApproved || saving || convertingOrderId !== null} onClick={() => void convertToInvoice(order)}>{convertingOrderId === order.id ? <><LoaderCircle className={styles.convertingIcon} size={15} /> Converting…</> : <><FileCheck2 size={15} /> Convert to invoice</>}</button>}
              </div>}
            </div>
          </header>

          {expanded && <div id={`work-order-details-${order.id}`} className={styles.orderDetails}>
          <div className={styles.orderScope}>
            <div><PackageCheck size={17} /><span><small>BUNDLES</small><strong>{order.bundles.length === 1 ? order.bundles[0].name : `${order.bundles.length} bundles selected`}</strong><em>{money(order.bundlesTotal)}</em></span></div>
            <div><Plus size={17} /><span><small>ADD-ONS</small><strong>{order.addons.length ? `${order.addons.length} selected` : "No add-ons selected"}</strong><em>{order.addons.length ? money(order.addonsTotal) : "Not added"}</em></span></div>
            <div className={styles.totalScope}><CircleDollarSign size={17} /><span><small>WORK ORDER TOTAL</small><strong>{money(order.workOrderTotal)}</strong><em>{order.productionOptionsTotal ? `${money(order.productionOptionsTotal)} extra production` : "No extra production cost"}</em></span></div>
          </div>

          <div className={styles.workflowTrack} aria-label="Work-order owner"><div className={pending?styles.stepCurrent:styles.stepComplete}><i>1</i><span><small>ACCOUNT MANAGER</small><strong>{order.createdByName||'Account Manager'}</strong><em>{pending?'Complete shoot details':'Work order ready'}</em></span></div></div>

          <ContentBrief order={order} />
          {order.accountNote && <p className={styles.cardNote}><NotebookPen size={14} /><span><strong>Account note</strong>{order.accountNote}</span></p>}
          {!pending && !pendingContent && <section className={styles.productionSummary}><header><span><UsersRound size={15} /> PRODUCTION RESOURCES</span><strong>{order.productionOptions.length} assigned</strong></header><div>{order.productionOptions.slice(0, 5).map((option) => <span key={option.id}><small>{option.type === "custom" && option.customLabel ? option.customLabel : optionLabels[option.type]}</small><strong>{option.name}</strong><em>{option.billingMode === "extra" ? `${money(option.price)} extra` : "Included"}</em></span>)}{order.productionOptions.length > 5 && <span className={styles.moreResources}><strong>+{order.productionOptions.length - 5}</strong><small>more resources</small></span>}</div></section>}
          <footer>
            <small>{pendingContent ? "Waiting for content references and notes" : pending ? `Submitted ${order.accountSubmittedAt.slice(0, 10)}` : pendingOperations ? `Previously approved by ${order.productionManagerName}` : `Approved by ${order.productionManagerName || order.operationManagerName}`}</small>
            <div>
              {pending && canComplete && <button className={styles.completeButton} onClick={() => openCompletion(order)}><FileCheck2 size={15} /> Complete & approve</button>}
              {canManagerEdit && <button className={styles.previewButton} onClick={() => openAdminEdit(order)}><Pencil size={15} /> Edit work order</button>}
              {finalApproved && <button className={styles.previewButton} onClick={() => setPreviewOrder(order)}><Eye size={15} /> Open final order</button>}
              {state.role === "administrator" && <button className={styles.deleteButton} disabled={saving} onClick={() => void deleteOrder(order)}><Trash2 size={15} /> Delete</button>}
            </div>
          </footer>
          </div>}
        </article>;
      })}</div> : <div className={styles.empty}><Inbox size={27} /><h3>No work orders in this view</h3><p>{canCreate ? "Create a work order, then complete its shoot details." : "New work orders will appear here when they reach your workflow stage."}</p>{canCreate && <button className="small-primary" onClick={() => setCreateOpen(true)}><Plus size={15} /> New work order</button>}</div>}
    </section>

    {previewOrder && <div className={styles.previewModalLayer} role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !downloadingPdf && setPreviewOrder(null)}>
      <section className={styles.previewModalCard} role="dialog" aria-modal="true" aria-label={`Final work order ${previewOrder.code}`}>
        <div className={styles.previewToolbar}><div><span>FINAL PRODUCTION DOCUMENT</span><strong>{previewOrder.code} · {previewOrder.clientName}</strong></div><div><button className="primary-button" disabled={downloadingPdf} onClick={() => void downloadWorkOrder()}>{downloadingPdf ? <><LoaderCircle size={16} /> Preparing PDF…</> : <><Download size={16} /> Download PDF</>}</button><button className="secondary-button" onClick={printWorkOrder}><Printer size={16} /> Print</button><button className="secondary-button" disabled={downloadingPdf} onClick={() => setPreviewOrder(null)}><X size={15} /> Close</button></div></div>
        <div className={styles.previewModalBody}><div className={styles.sheetFrame}>
        <article ref={sheetRef} className={styles.sheet} aria-label="Final Media Guide production work order">
          <header className={styles.sheetHeader}>
            <div className={styles.brand}><Image src="/fmg-logo-light.png" alt="FMG Agency" width={380} height={130} unoptimized priority /></div>
            <div className={styles.documentTitle}><span>CLIENT SERVICE DOCUMENT</span><h2>MEDIA GUIDE</h2><p>PRODUCTION WORK ORDER</p></div>
            <div />
          </header>
          <div className={styles.sheetBody}>
            <section className={styles.clientRow}><div className={styles.sectionNumber}>01</div><ValueField icon={<UserRound size={14} />} label="CLIENT NAME" value={previewOrder.clientName} /><div className={styles.mediaTag}><span>DRAFT INVOICE</span><strong>{previewOrder.draftInvoiceCode || "PENDING"}</strong></div></section>
            <section className={styles.formSection}><div className={styles.sectionHeading}><span>02</span><div><strong>Schedule & total</strong><small>Final approved work-order value</small></div></div><div className={styles.detailsGrid}>
              <ValueField label="DATE" value={prettyDate(previewOrder.workDate)} /><ValueField label="CALL TIME" value={previewOrder.callTime} /><ValueField label="TOTAL · EGP" value={money(previewOrder.workOrderTotal)} />
            </div></section>
            <section className={styles.formSection}><div className={styles.sectionHeading}><span>03</span><div><strong>Scope & pricing</strong><small>Bundles and add-on inputs, outputs, and prices</small></div></div><table className={styles.scopeTable}><thead><tr><th>TYPE</th><th>NAME</th><th>INPUTS</th><th>OUTPUTS</th><th>PRICE · EGP</th></tr></thead><tbody>{previewOrder.bundles.map((bundle) => <tr key={bundle.id}><td>BUNDLE</td><td>{bundle.name}</td><td>{bundle.inputs.join(" · ") || "—"}</td><td>{bundle.outputs.join(" · ") || "—"}</td><td>{money(bundle.price)}</td></tr>)}{previewOrder.addons.map((addon) => <tr key={addon.id}><td>{addon.catalogId ? "ADD-ON" : "CUSTOM"}</td><td>{addon.name}</td><td>{addon.inputs.join(" · ") || "—"}</td><td>{addon.outputs.join(" · ") || "—"}</td><td>{money(addon.price)}</td></tr>)}</tbody></table></section>
            <section className={styles.formSection}><div className={styles.sectionHeading}><span>04</span><div><strong>Production options</strong><small>Approved resources and their billing treatment</small></div></div><table className={styles.optionsTable}><thead><tr><th>#</th><th>OPTION</th><th>NAME / DETAILS</th><th>TREATMENT</th><th>PRICE · EGP</th></tr></thead><tbody>{previewOrder.productionOptions.map((option, index) => <tr key={option.id}><td>{index + 1}</td><td>{option.type === "custom" && option.customLabel ? option.customLabel : optionLabels[option.type]}</td><td>{option.name}</td><td><span className={option.billingMode === "extra" ? styles.extraTreatment : styles.includedTreatment}>{option.billingMode === "extra" ? "EXTRA COST" : "INCLUDED IN BUNDLE"}</span></td><td>{money(productionOptionPrice(option))}</td></tr>)}</tbody><tfoot><tr><td colSpan={4}>EXTRA PRODUCTION CHARGES</td><td>{money(previewOrder.productionOptionsTotal)}</td></tr></tfoot></table></section>
            <section className={`${styles.formSection} ${styles.notesSection}`}><div className={styles.sectionHeading}><span>05</span><div><strong>Additional notes</strong><small>Approved shoot instructions</small></div></div><div className={styles.finalNotes}><span>NOTES</span><p><strong>Account Manager:</strong> {previewOrder.accountNote || "—"}</p><ContentBrief order={previewOrder} /><p><strong>Shoot resources:</strong> {previewOrder.productionNote || "—"}</p>{previewOrder.operationNote && <p className={styles.operationNote}><strong>Previous operations note:</strong> {previewOrder.operationNote}</p>}</div></section>
          </div>
          <footer className={styles.sheetFooter}><span>FMG AGENCY<br /><strong>MEDIA GUIDE PRODUCTION</strong></span><p><small>INSTRUCTION</small>Keep this work order with the production team on the shoot day.</p><strong><small>STATUS</small>FINAL APPROVED</strong></footer>
        </article>
        </div></div>
      </section>
    </div>}

    {linkingOrder && <LinkExistingInvoiceModal key={linkingOrder.id} order={linkingOrder} saving={saving} onClose={() => !saving && setLinkingOrder(null)} onLink={linkExistingInvoice} />}
    {unlinkingOrder && <UnlinkInvoiceModal key={`${unlinkingOrder.id}-${unlinkingOrder.draftInvoiceId}`} order={unlinkingOrder} saving={saving} onClose={() => !saving && setUnlinkingOrder(null)} onUnlink={unlinkInvoice} />}

    {createOpen && <WorkflowModal title="Create Media Guide work order" description="Account Manager stage · every field below becomes read-only after submission." onClose={() => !saving && setCreateOpen(false)}>
      <form className={styles.workflowForm} onSubmit={createOrder}>
        <div className={styles.formGrid}>
          <label><span>Work order type</span><select value={accountDraft.documentType} disabled><option value="media_guide">Media Guide work order</option></select></label>
          <label><span>Client</span><select required value={accountDraft.clientId || ""} onChange={(event) => setAccountDraft({ ...accountDraft, clientId: Number(event.target.value) })}><option value="">Choose client</option>{state.clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}</select></label>
          <label><span>Production date <small>{canBackdate ? "Past dates allowed · Administrator" : "Today or a future date · Cairo time"}</small></span><input required type="date" min={canBackdate ? undefined : today} value={accountDraft.workDate} onChange={(event) => setAccountDraft({ ...accountDraft, workDate: event.target.value })} /></label>
          <div className={styles.wide}><BundlesEditor available={bundles} selected={accountDraft.bundles} onChange={(selectedBundles) => setAccountDraft((current) => ({ ...current, bundles: selectedBundles, addons: compatibleAddons(current.addons, selectedBundles, bundles) }))} /></div>
          <div className={styles.wide}><AddonsEditor available={matchingAddons} selected={accountDraft.addons} bundleSelected={Boolean(accountDraft.bundles.length)} onChange={(selectedAddons) => setAccountDraft({ ...accountDraft, addons: selectedAddons })} /></div>
          <label className={styles.wide}><span>Content notes</span><textarea rows={3} maxLength={5000} value={accountDraft.contentNote} onChange={event => setAccountDraft({...accountDraft,contentNote:event.target.value})} placeholder="Creative direction and shoot instructions" /></label>
          <label className={styles.wide}><span>Reference links · one per line</span><textarea rows={3} value={accountDraft.contentReferences.join("\n")} onChange={event => setAccountDraft({...accountDraft,contentReferences:draftDetailLines(event.target.value)})} placeholder="https://…" /></label>
          <label className={styles.wide}><span>Account Manager note <small>Optional</small></span><textarea rows={4} maxLength={5000} value={accountDraft.accountNote} onChange={(event) => setAccountDraft({ ...accountDraft, accountNote: event.target.value })} placeholder="Add client instructions, references, or shoot instructions." /></label>
        </div>
        <div className={styles.finalWarning}><LockKeyhole size={18} /><span><strong>Final submission</strong><small>You can edit the brief and complete the shoot resources after saving.</small></span></div>
        <footer><button type="button" className="secondary-button" onClick={() => setCreateOpen(false)} disabled={saving}>Back</button><button className="primary-button" disabled={saving}>{saving ? <><LoaderCircle size={16} /> Sending…</> : <><Send size={16} /> Save work order</>}</button></footer>
      </form>
    </WorkflowModal>}

    {completing && <WorkflowModal title={`Complete ${completing.code}`} description={`${completing.clientName} · ${completing.bundles.length} bundle${completing.bundles.length === 1 ? "" : "s"} · ${prettyDate(completing.workDate)}`} onClose={() => !saving && setCompleting(null)}>
      <div className={styles.lockedScope}><LockKeyhole size={16} /><span><strong>Account Manager fields are locked</strong><small>{completing.bundles.length} bundle{completing.bundles.length === 1 ? "" : "s"}{completing.addons.length ? ` + ${completing.addons.length} add-on${completing.addons.length === 1 ? "" : "s"}` : ""} · {money(completing.bundlesTotal + completing.addonsTotal)}</small></span></div>
      <ContentBrief order={completing} />
      <form className={styles.workflowForm} onSubmit={completeOrder}>
        <div className={styles.formGrid}>
          <label><span>Call time</span><input required type="time" value={productionDraft.callTime} onChange={(event) => setProductionDraft({ ...productionDraft, callTime: event.target.value })} /></label>
          {completing.bundles.map((bundle, index) => <div className={styles.wide} key={bundle.id}><CatalogDetails label={`BUNDLE ${index + 1}`} name={bundle.name} price={bundle.price} inputs={bundle.inputs} outputs={bundle.outputs} /></div>)}
          {completing.addons.map((addon, index) => <div className={styles.wide} key={addon.id}><CatalogDetails label={addon.catalogId ? `ADD-ON ${index + 1}` : `CUSTOM ${index + 1}`} name={addon.name} price={addon.price} inputs={addon.inputs} outputs={addon.outputs} /></div>)}
          <div className={styles.wide}><ProductionOptionsEditor options={productionDraft.options} crew={state.crew} modelCatalogUrl={state.modelCatalogUrl} onChange={(options) => setProductionDraft({ ...productionDraft, options })} /></div>
          <label className={styles.wide}><span>Shoot resources note <small>Optional</small></span><textarea rows={4} maxLength={5000} value={productionDraft.productionNote} onChange={(event) => setProductionDraft({ ...productionDraft, productionNote: event.target.value })} placeholder="Add production instructions, equipment notes, or special arrangements." /></label>
        </div>
        <div className={styles.finalWarning}><LockKeyhole size={18} /><span><strong>Final production approval</strong><small>{completing.invoiceLinkKind === "existing" && completing.draftInvoiceId ? "Approval completes this work order. The existing linked invoice keeps its own details and amount." : "Approval completes the work order. An invoice is created only with Convert to invoice. Only production options marked Extra cost are added above the selected bundle prices."}</small></span></div>
        <footer><button type="button" className="secondary-button" onClick={() => setCompleting(null)} disabled={saving}>Back</button><button className="primary-button" disabled={saving}>{saving ? <><LoaderCircle size={16} /> Approving…</> : <><CheckCircle2 size={16} /> Approve work order</>}</button></footer>
      </form>
    </WorkflowModal>}

    {adminEditing && adminDraft && <WorkflowModal title={`${state.role === "administrator" ? "Administrator" : "Account Manager"} edit · ${adminEditing.code}`} description={`Correct Account and Production data while keeping ${statusLabel(adminEditing)} as the current workflow stage.${adminEditing.draftInvoiceId ? adminEditing.invoiceLinkKind === "existing" ? " The existing invoice will remain unchanged." : " The linked invoice will be synchronized only while Draft." : ""}`} onClose={() => !saving && setAdminEditing(null)}>
      <form className={styles.workflowForm} onSubmit={saveAdminEdit}>
        <div className={styles.formGrid}>
          <label><span>Work order type</span><select value="media_guide" disabled><option value="media_guide">Media Guide work order</option></select></label>
          <label><span>Client{adminEditing.invoiceLinkKind === "existing" && adminEditing.draftInvoiceId ? <small>Linked invoice client</small> : null}</span><select required disabled={adminEditing.invoiceLinkKind === "existing" && Boolean(adminEditing.draftInvoiceId)} value={adminDraft.clientId || ""} onChange={(event) => setAdminDraft({ ...adminDraft, clientId: Number(event.target.value) })}><option value="">Choose client</option>{state.clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}</select></label>
          <label><span>Production date <small>{canBackdate ? "Past dates allowed · Administrator" : adminEditing.workDate < today ? "Keep the saved date, or choose today or later" : "Today or a future date · Cairo time"}</small></span><input required type="date" min={canBackdate || (adminDraft.workDate === adminEditing.workDate && adminEditing.workDate < today) ? undefined : today} value={adminDraft.workDate} onChange={(event) => setAdminDraft({ ...adminDraft, workDate: event.target.value })} /></label>
          <label><span>Call time <small>Optional before completion</small></span><input type="time" value={adminDraft.callTime} onChange={(event) => setAdminDraft({ ...adminDraft, callTime: event.target.value })} /></label>
          <div className={styles.wide}><BundlesEditor available={bundles} selected={adminDraft.bundles} onChange={(selectedBundles) => setAdminDraft((current) => current ? ({ ...current, bundles: selectedBundles, addons: compatibleAddons(current.addons, selectedBundles, bundles) }) : current)} /></div>
          <div className={styles.wide}><AddonsEditor available={adminAddons} selected={adminDraft.addons} bundleSelected={Boolean(adminDraft.bundles.length)} onChange={(selectedAddons) => setAdminDraft({ ...adminDraft, addons: selectedAddons })} /></div>
          <div className={styles.wide}><ProductionOptionsEditor options={adminDraft.options} crew={state.crew} modelCatalogUrl={state.modelCatalogUrl} onChange={(options) => setAdminDraft({ ...adminDraft, options })} /></div>
          <label className={styles.wide}><span>Content notes</span><textarea rows={3} value={adminDraft.contentNote} onChange={e=>setAdminDraft({...adminDraft,contentNote:e.target.value})}/></label><label className={styles.wide}><span>Reference links · one per line</span><textarea rows={3} value={adminDraft.contentReferences.join('\n')} onChange={e=>setAdminDraft({...adminDraft,contentReferences:draftDetailLines(e.target.value)})}/></label><label className={styles.wide}><span>Account Manager note <small>Manager correction</small></span><textarea rows={3} maxLength={5000} value={adminDraft.accountNote} onChange={(event) => setAdminDraft({ ...adminDraft, accountNote: event.target.value })} /></label>
          <label className={styles.wide}><span>Shoot resources note <small>Manager correction</small></span><textarea rows={3} maxLength={5000} value={adminDraft.productionNote} onChange={(event) => setAdminDraft({ ...adminDraft, productionNote: event.target.value })} /></label>
          {adminDraft.operationNote && <p className={styles.cardNote}>Previous operations note: {adminDraft.operationNote}</p>}
        </div>
        <div className={styles.finalWarning}><Pencil size={18} /><span><strong>Authorized manager correction</strong><small>Saving updates the order without changing its approval stage.{adminEditing.draftInvoiceId ? adminEditing.invoiceLinkKind === "existing" ? " The existing invoice keeps its own details and amount." : " The linked invoice updates automatically only while Draft." : ""}</small></span></div>
        <footer><button type="button" className="secondary-button" onClick={() => setAdminEditing(null)} disabled={saving}>Back</button><button className="primary-button" disabled={saving}>{saving ? <><LoaderCircle size={16} /> Saving…</> : <><CheckCircle2 size={16} /> Save corrections</>}</button></footer>
      </form>
    </WorkflowModal>}


  </section>;
}
