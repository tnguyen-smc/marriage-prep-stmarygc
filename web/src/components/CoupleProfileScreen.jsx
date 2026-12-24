import React, { useState, useRef, useEffect } from "react";
import {
  ChevronLeft, ChevronDown, ChevronUp, Calendar, Mail, Phone, FileText, Upload, Trash2,
  Plus, Check, Pencil, Archive, ExternalLink, Link2, ClipboardList, Printer
} from "lucide-react";
import { ink, sage, bronze, brick, FONT_SERIF, FONT_SANS, inputStyle } from "../theme.js";
import { formatDate, STATUS_STYLES } from "../data/helpers.js";
import { StatusPill } from "./Shared.jsx";
import CalendarModal from "./CalendarModal.jsx";
import ArchiveCoupleModal from "./ArchiveCoupleModal.jsx";
import UploadDocumentModal from "./UploadDocumentModal.jsx";
import DateTextInput from "./DateTextInput.jsx";
import CouplePhoto from "./CouplePhoto.jsx";
import { api, API_URL } from "../api.js";
import { usePrintForm } from "../hooks/usePrintForm.jsx";

const REQUIREMENTS_ITEMS = [
  { key: "greenWitnessForm", label: "Green Witness Form" },
  { key: "baptismalForms", label: "Recent Baptismal Form for both parties, with notations (within 6 months)" },
  { key: "civilMarriageAct", label: "Civil Act of Marriage (at least one week before the wedding)" },
  { key: "prepareEnrich", label: "Complete Prepare & Enrich Assessment by email" },
  { key: "weddingLiturgy", label: "Wedding Liturgy Planning Sheet (readings and ministers)" },
  { key: "engagedEncounter", label: "Engaged Encounter Retreat, or 3–5 sessions with mentor couples" },
  { key: "nfpWorkshop", label: "Natural Family Planning (NFP) Workshop with Diocese" },
];

const MEETINGS_ITEMS = [
  { key: "prenuptialForm", label: "Prenuptial Form" },
  { key: "peResults", label: "P & E Results" },
  { key: "formed1_2", label: "FORMED 1 & 2" },
  { key: "formed3_4", label: "FORMED 3 & 4" },
  { key: "vows", label: "Vows" },
];

/** Inline field for text inputs */
function EditableField({ label, value, type = "text", icon, onSave }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value || "");

  const commit = async (newValue) => {
    const valToSave = newValue !== undefined ? newValue : draft;
    setEditing(false);
    if (valToSave !== value) await onSave(valToSave);
  };

  return (
    <div>
      <div className="text-[12px] mb-1 flex items-center gap-1.5" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>
        {icon}
        {label}
      </div>
      {editing ? (
        <input
          autoFocus
          type={type}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commit()}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          style={{ ...inputStyle, fontSize: "15px" }}
        />
      ) : (
        <button
          onClick={() => { setDraft(value || ""); setEditing(true); }}
          className="w-full text-left px-3 py-2.5 rounded-lg border border-transparent hover:border-[#E4DDD0] group flex items-center justify-between gap-2"
          style={{ fontFamily: FONT_SANS, color: ink, fontSize: "15px" }}
        >
          <span>{value || "—"}</span>
          <Pencil size={13} className="opacity-0 group-hover:opacity-100 flex-shrink-0" color="#B7AF9F" />
        </button>
      )}
    </div>
  );
}

/** Typed date field for the Details of Couple section */
function DetailDateField({ label, value, icon, onSave }) {
  return (
    <div>
      <div className="text-[12px] mb-1 flex items-center gap-1.5" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>
        {icon}
        {label}
      </div>
      <DateTextInput value={value || ""} onCommit={onSave} ariaLabel={label} style={{ fontSize: "15px", padding: "10px 12px" }} />
    </div>
  );
}

/** Requirement row: typed date + notes. Each saves on its own when you
 *  leave the box, and only sends the one field that changed, so a slow
 *  save of one can't undo the other. */
function RequirementRow({ item, value, onSave }) {
  const [notes, setNotes] = useState(value?.notes || "");
  const notesFocused = useRef(false);

  useEffect(() => {
    if (!notesFocused.current) setNotes(value?.notes || "");
  }, [value?.notes]);

  const commitNotes = () => {
    notesFocused.current = false;
    if (notes !== (value?.notes || "")) onSave(item.key, { notes });
  };

  return (
    <div className="grid grid-cols-1 sm:grid-cols-[1fr,150px,1fr] gap-3 items-start py-3.5 px-4 border-b last:border-b-0" style={{ borderColor: "#E4DDD0" }}>
      <div className="text-[14px] pt-2" style={{ fontFamily: FONT_SANS, color: ink }}>{item.label}</div>
      <DateTextInput
        value={value?.dateCompleted || ""}
        onCommit={(d) => onSave(item.key, { dateCompleted: d })}
        ariaLabel={`${item.label} date`}
      />
      <input
        value={notes}
        onFocus={() => { notesFocused.current = true; }}
        onChange={(e) => setNotes(e.target.value)}
        onBlur={commitNotes}
        aria-label={`${item.label} notes`}
        style={{ ...inputStyle, fontSize: "13px", padding: "9px 10px" }}
      />
    </div>
  );
}

/** Meeting row: typed date, saved when you leave the box. */
function MeetingRow({ item, value, onSave }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-[1fr,150px] gap-3 items-start py-3.5 px-4 border-b last:border-b-0" style={{ borderColor: "#E4DDD0" }}>
      <div className="text-[14px] pt-2" style={{ fontFamily: FONT_SANS, color: ink }}>{item.label}</div>
      <DateTextInput
        value={value?.dateCompleted || ""}
        onCommit={(d) => onSave(item.key, d)}
        ariaLabel={`${item.label} date`}
      />
    </div>
  );
}

/** Same print flow as the form-filling screen, 11x17 preview included. */
function PrintFormButton({ item, printForm }) {
  const [preparing, setPreparing] = useState(false);
  const handleClick = async () => {
    setPreparing(true);
    try {
      await printForm(item);
    } catch (e) {
      alert(`Couldn't prepare "${item.title}" for printing: ${e.message}`);
    } finally {
      setPreparing(false);
    }
  };
  return (
    <button
      onClick={handleClick}
      disabled={preparing}
      aria-label={`Print ${item.title}`}
      className="flex items-center gap-1.5 text-[12px] mr-2"
      style={{ color: "#6E675C", fontFamily: FONT_SANS }}
    >
      <Printer size={13} />
      {preparing ? "Preparing…" : "Print"}
    </button>
  );
}

function CustomFormRow({ form, coupleId, printForm, onRename, onRemove }) {
  const [title, setTitle] = useState(form.title);

  const commit = () => {
    if (title.trim() && title !== form.title) onRename(form.id, title.trim());
  };

  return (
    <div className="flex items-center justify-between px-4 py-3.5">
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <FileText size={16} color={sage} className="flex-shrink-0" />
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className="text-[14px] bg-transparent outline-none rounded px-1 -mx-1 focus:bg-black/[0.03] w-full"
          style={{ fontFamily: FONT_SANS, color: ink }}
        />
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <PrintFormButton item={{ type: "custom", id: form.id, title: form.title, booklet: !!form.booklet }} printForm={printForm} />
        <a
          href={`${API_URL}/api/couples/${coupleId}/customForms/${form.id}/file`}
          target="_blank"
          rel="noopener"
          className="flex items-center gap-1.5 text-[12px]"
          style={{ color: "#6E675C", fontFamily: FONT_SANS }}
        >
          <ExternalLink size={13} />
          Preview PDF
        </a>
        <button
          onClick={() => onRemove(form.id)}
          className="p-1.5 rounded-lg opacity-40 hover:opacity-100 hover:bg-black/5"
          title={`Remove "${form.title}" from this couple (rare — the file itself stays in Drive, just no longer tracked here)`}
        >
          <Trash2 size={12} color={brick} />
        </button>
      </div>
    </div>
  );
}

export default function CoupleProfileScreen({ couple, templates, priests, isAdmin, onBack, onOpenForms, onCoupleUpdated, onCoupleDeleted }) {
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [addFormOpen, setAddFormOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [justUploaded, setJustUploaded] = useState(null);
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const successTimer = useRef(null);
  const { printForm, printPreview } = usePrintForm(couple);

  const assigned = templates.filter((t) => couple.templateIds.includes(t.id));
  const unassigned = templates.filter((t) => !couple.templateIds.includes(t.id));
  const profileUrl = `${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, "")}/couples/${couple.slug}`;
  const checklist = couple.checklist || { requirements: {}, meetings: {} };

  // Saves go out one at a time, in order, and each one is built from the
  // newest copy of the couple at the moment it's sent. Before, tabbing
  // quickly from one date to the next could send two saves at once, each
  // built from the same old checklist, so the second quietly wiped out
  // the first.
  const latest = useRef(couple);
  useEffect(() => { latest.current = couple; }, [couple]);
  const saveQueue = useRef(Promise.resolve());

  /** `payload` is an object, or a function (newest couple) => object. */
  const patch = (payload) => {
    const run = async () => {
      const body = typeof payload === "function" ? payload(latest.current) : payload;
      try {
        const updated = await api.couples.update(couple.id, body);
        latest.current = updated;
        onCoupleUpdated(updated);
        return updated;
      } catch (e) {
        alert(`Couldn't save that change: ${e.message}`);
        return null;
      }
    };
    const p = saveQueue.current.then(run);
    saveQueue.current = p;
    return p;
  };

  const checklistOf = (c) => c.checklist || { requirements: {}, meetings: {} };

  /** `changes` is just the field(s) that changed, e.g. { notes } or { dateCompleted }. */
  const saveRequirement = (key, changes) => {
    patch((c) => {
      const cl = checklistOf(c);
      const reqs = cl.requirements || {};
      return { checklist: { ...cl, requirements: { ...reqs, [key]: { ...(reqs[key] || {}), ...changes } } } };
    });
  };

  const saveMeeting = (key, dateCompleted) => {
    patch((c) => {
      const cl = checklistOf(c);
      return { checklist: { ...cl, meetings: { ...(cl.meetings || {}), [key]: { ...(cl.meetings?.[key] || {}), dateCompleted } } } };
    });
  };

  const handleUpload = async (title, file) => {
    const updated = await api.couples.documents.upload(couple.id, title, file);
    onCoupleUpdated(updated);
    setJustUploaded(title);
    clearTimeout(successTimer.current);
    successTimer.current = setTimeout(() => setJustUploaded(null), 5000);
  };

  const removeDoc = async (docId) => {
    if (!confirm("Remove this document? It will also be deleted from Drive.")) return;
    const updated = await api.couples.documents.remove(couple.id, docId);
    onCoupleUpdated(updated);
  };

  const addForm = async (templateId) => {
    await patch((c) => ({ templateIds: [...c.templateIds, templateId] }));
    setAddFormOpen(false);
  };

  const removeForm = async (templateId) => {
    const template = templates.find((t) => t.id === templateId);
    if (!confirm(`Remove "${template?.title || "this form"}" from this couple? Their filled copy stays in Drive — adding it back later picks up right where they left off.`)) return;
    await patch((c) => ({ templateIds: c.templateIds.filter((id) => id !== templateId) }));
  };

  const renameCustomForm = (formId, title) => {
    patch((c) => ({ customForms: c.customForms.map((f) => (f.id === formId ? { ...f, title } : f)) }));
  };

  const removeCustomForm = async (formId) => {
    const form = couple.customForms.find((f) => f.id === formId);
    if (!confirm(`Remove "${form?.title || "this form"}" from this couple? The file itself stays in Drive — this just stops tracking it here.`)) return;
    await patch((c) => ({ customForms: c.customForms.filter((f) => f.id !== formId) }));
  };

  const copyUrl = () => {
    navigator.clipboard?.writeText(profileUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleDeleteCouple = async () => {
    const ok = confirm(
      `Permanently delete ${couple.groom} & ${couple.bride}? This removes their record entirely — this can't be undone. ` +
      `Their Drive folder and its files are NOT deleted. If you just want to stop tracking them without losing anything, use Archive instead.`
    );
    if (!ok) return;
    setDeleting(true);
    try {
      await api.couples.remove(couple.id);
      onCoupleDeleted(couple.id);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-screen" style={{ background: "#FAF7F0" }}>
      {printPreview}
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 sm:px-6 py-4 border-b" style={{ borderColor: "#E4DDD0", background: "#FFFFFF" }}>
        <div className="flex items-center gap-4 min-w-0">
          <button onClick={onBack} className="p-2 rounded-full hover:bg-black/5 flex-shrink-0"><ChevronLeft size={20} color={ink} /></button>
          <div className="min-w-0">
            <div className="text-[21px] leading-tight truncate" style={{ fontFamily: FONT_SERIF, color: ink }}>
              {couple.groom} &amp; {couple.bride}
            </div>
            <div className="text-[12px] mt-0.5 flex items-center gap-2" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>
              <StatusPill status={couple.status} />
              {couple.priest && <><span style={{ color: "#B7AF9F" }}>·</span> {couple.priest}</>}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button onClick={copyUrl} className="flex items-center gap-2 px-3.5 py-2.5 rounded-lg text-[13px]" style={{ border: "1px solid #E4DDD0", color: copied ? sage : "#6E675C", fontFamily: FONT_SANS }}>
            {copied ? <Check size={14} /> : <Link2 size={14} />}
            {copied ? "Link copied" : "Copy link"}
          </button>
          <button
            onClick={() => patch({ status: couple.status === "Completed" ? "In Progress" : "Completed" })}
            className="flex items-center gap-2 px-3.5 py-2.5 rounded-lg text-[13px]"
            style={{ fontFamily: FONT_SANS, color: STATUS_STYLES[couple.status].text, background: couple.status === "Completed" ? "#EEF2EE" : "#F7EEE0" }}
          >
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS_STYLES[couple.status].dot }} />
            Mark {couple.status === "Completed" ? "In Progress" : "Completed"}
          </button>
          <button onClick={() => setCalendarOpen(true)} className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-white text-[14px]" style={{ background: ink, fontFamily: FONT_SANS }}>
            <Calendar size={15} />
            Schedule next session
          </button>
        </div>
      </div>

      <div className="max-w-4xl mx-auto px-5 sm:px-8 py-8 space-y-8">
        {couple.archived && (
          <div className="rounded-lg border px-4 py-3 text-[13px]" style={{ borderColor: "#E4C9C9", background: "#FBF3F3", color: brick, fontFamily: FONT_SANS }}>
            Archived {couple.archivedAt ? `on ${formatDate(couple.archivedAt)}` : ""} — {couple.archivedReason || "no reason given"}
          </div>
        )}

        {/* Details */}
        <section>
          <h2 className="text-[16px] mb-4" style={{ fontFamily: FONT_SANS, color: ink, fontWeight: 600 }}>Details of Couple</h2>
          <div
            className={`rounded-lg border p-5 flex flex-col sm:flex-row gap-5 ${detailsExpanded ? "sm:items-start" : "sm:items-center"}`}
            style={{ borderColor: "#E4DDD0", background: "#FFFFFF" }}
          >
            {/* Photo on the left. Click to add, or to view / change it. */}
            <div className="flex justify-center sm:block flex-shrink-0">
              <CouplePhoto couple={couple} onCoupleUpdated={onCoupleUpdated} size={104} />
            </div>

            <div className="flex-1 min-w-0">
              {!detailsExpanded ? (
                <div className="flex flex-col sm:flex-row sm:items-end gap-4 sm:gap-12">
                  <div className="space-y-3 min-w-0">
                    <div>
                      <div className="text-[12px] mb-0.5" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>Groom</div>
                      <div className="text-[15px]" style={{ fontFamily: FONT_SANS, color: ink }}>{couple.groom || "—"}</div>
                    </div>
                    <div>
                      <div className="text-[12px] mb-0.5" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>Bride</div>
                      <div className="text-[15px]" style={{ fontFamily: FONT_SANS, color: ink }}>{couple.bride || "—"}</div>
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12px] mb-0.5" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>Priest</div>
                    <div className="text-[15px]" style={{ fontFamily: FONT_SANS, color: ink }}>{couple.priest || "—"}</div>
                  </div>
                  <button
                    onClick={() => setDetailsExpanded(true)}
                    className="sm:ml-auto self-end flex items-center gap-1.5 text-[12px]"
                    style={{ color: "#6E675C", fontFamily: FONT_SANS }}
                  >
                    <ChevronDown size={13} /> View more
                  </button>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <EditableField label="Groom" value={couple.groom} onSave={(v) => patch({ groom: v })} />
                    <EditableField label="Bride" value={couple.bride} onSave={(v) => patch({ bride: v })} />
                    <EditableField label="Groom's email" value={couple.groomEmail} icon={<Mail size={12} />} onSave={(v) => patch({ groomEmail: v })} />
                    <EditableField label="Bride's email" value={couple.brideEmail} icon={<Mail size={12} />} onSave={(v) => patch({ brideEmail: v })} />
                    <EditableField label="Groom's phone" value={couple.groomPhone} icon={<Phone size={12} />} onSave={(v) => patch({ groomPhone: v })} />
                    <EditableField label="Bride's phone" value={couple.bridePhone} icon={<Phone size={12} />} onSave={(v) => patch({ bridePhone: v })} />
                    <DetailDateField label="Started prep" value={couple.prepStartDate} icon={<Calendar size={12} />} onSave={(v) => patch({ prepStartDate: v })} />
                    <DetailDateField label="Wedding date" value={couple.weddingDate} icon={<Calendar size={12} />} onSave={(v) => patch({ weddingDate: v })} />
                    <DetailDateField label="Last appointment" value={couple.lastAppointment} icon={<Calendar size={12} />} onSave={(v) => patch({ lastAppointment: v })} />
                    {isAdmin ? (
                      <div>
                        <div className="text-[12px] mb-1" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>Priest</div>
                        <select value={couple.priest || ""} onChange={(e) => patch({ priest: e.target.value })} style={{ ...inputStyle, fontSize: "15px" }}>
                          <option value="">— Select a priest —</option>
                          {priests.filter((p) => p.name.trim()).map((p) => (
                            <option key={p.id} value={p.name}>{p.name} ({p.title})</option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div>
                        <div className="text-[12px] mb-1" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>Priest</div>
                        <div className="px-3 py-2.5 text-[15px]" style={{ fontFamily: FONT_SANS, color: ink }}>{couple.priest || "—"}</div>
                      </div>
                    )}
                  </div>
                  <div className="flex justify-end mt-4">
                    <button
                      onClick={() => setDetailsExpanded(false)}
                      className="flex items-center gap-1.5 text-[12px]"
                      style={{ color: "#6E675C", fontFamily: FONT_SANS }}
                    >
                      <ChevronUp size={13} /> View less
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </section>

        {/* Fillable forms */}
        <section>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-[16px]" style={{ fontFamily: FONT_SANS, color: ink, fontWeight: 600 }}>Fillable forms</h2>
            <div className="flex items-center gap-2">
              {unassigned.length > 0 && (
                <button onClick={() => setAddFormOpen((v) => !v)} className="flex items-center gap-2 px-3.5 py-2 rounded-lg text-[13px]" style={{ border: "1px solid #E4DDD0", color: ink, fontFamily: FONT_SANS }}>
                  <Plus size={14} />
                  Add form
                </button>
              )}
              {(assigned.length > 0 || couple.customForms.length > 0) && (
                <button onClick={onOpenForms} className="flex items-center gap-2 px-4 py-2 rounded-lg text-white text-[13px]" style={{ background: bronze, fontFamily: FONT_SANS }}>
                  <FileText size={14} />
                  Fill out forms
                </button>
              )}
            </div>
          </div>

          {addFormOpen && (
            <div className="rounded-lg border divide-y mb-3" style={{ borderColor: "#E4DDD0", background: "#FFFFFF" }}>
              {unassigned.map((t) => (
                <button key={t.id} onClick={() => addForm(t.id)} className="w-full text-left px-4 py-3 flex items-center justify-between hover:bg-black/[0.02]">
                  <span className="text-[14px]" style={{ fontFamily: FONT_SANS, color: ink }}>{t.title}</span>
                  <Plus size={14} color={bronze} />
                </button>
              ))}
            </div>
          )}

          {assigned.length === 0 && couple.customForms.length === 0 ? (
            <div className="rounded-lg border p-4 text-[13px]" style={{ borderColor: "#E4DDD0", background: "#FFFFFF", color: "#8A8378", fontFamily: FONT_SANS }}>
              No forms assigned yet. Use "Add form" to pick one uploaded in Settings.
            </div>
          ) : (
            <div className="rounded-lg border divide-y" style={{ borderColor: "#E4DDD0", background: "#FFFFFF" }}>
              {assigned.map((t) => {
                const started = Object.keys(couple.templateData?.[t.id] || {}).length > 0;
                return (
                  <div key={t.id} className="flex items-center justify-between px-4 py-3.5">
                    <div className="flex items-center gap-3 min-w-0">
                      <FileText size={16} color={bronze} className="flex-shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[14px] truncate" style={{ fontFamily: FONT_SANS, color: ink }}>{t.title}</div>
                        <div className="text-[11px]" style={{ color: started ? sage : "#B7AF9F", fontFamily: FONT_SANS }}>
                          {started ? "In progress" : "Not started"}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <PrintFormButton item={{ type: "template", id: t.id, title: t.title, booklet: !!t.booklet }} printForm={printForm} />
                      <a
                        href={`${API_URL}/api/couples/${couple.id}/templates/${t.id}/file`}
                        target="_blank"
                        rel="noopener"
                        className="flex items-center gap-1.5 text-[12px]"
                        style={{ color: "#6E675C", fontFamily: FONT_SANS }}
                      >
                        <ExternalLink size={13} />
                        Preview PDF
                      </a>
                      <button
                        onClick={() => removeForm(t.id)}
                        className="p-1.5 rounded-lg opacity-40 hover:opacity-100 hover:bg-black/5"
                        title={`Remove "${t.title}" from this couple (rare — their filled copy stays in Drive)`}
                      >
                        <Trash2 size={12} color={brick} />
                      </button>
                    </div>
                  </div>
                );
              })}
              {couple.customForms.map((f) => (
                <CustomFormRow key={f.id} form={f} coupleId={couple.id} printForm={printForm} onRename={renameCustomForm} onRemove={removeCustomForm} />
              ))}
            </div>
          )}

          {/* Checklist */}
          <div className="mt-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <ClipboardList size={16} color={bronze} />
                <h3 className="text-[15px]" style={{ fontFamily: FONT_SANS, color: ink, fontWeight: 600 }}>Checklist</h3>
              </div>
            </div>

            <div className="mb-6">
              <div className="text-[13px] mb-2 tracking-wide" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>MEETINGS WITH PRIEST</div>
              <div className="rounded-lg border overflow-hidden" style={{ borderColor: "#E4DDD0", background: "#FFFFFF" }}>
                <div className="hidden sm:grid grid-cols-[1fr,150px] gap-3 px-4 py-2 text-[11px] tracking-wide" style={{ color: "#8A8378", fontFamily: FONT_SANS, background: "#FAF7F0" }}>
                  <span>MEETING</span>
                  <span>DATE (MM/DD/YYYY)</span>
                </div>
                {MEETINGS_ITEMS.map((item) => (
                  <MeetingRow key={item.key} item={item} value={checklist.meetings?.[item.key]} onSave={saveMeeting} />
                ))}
              </div>
            </div>

            <div>
              <div className="text-[13px] mb-2 tracking-wide" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>REQUIREMENTS CHECKLIST</div>
              <div className="rounded-lg border overflow-hidden" style={{ borderColor: "#E4DDD0", background: "#FFFFFF" }}>
                <div className="hidden sm:grid grid-cols-[1fr,150px,1fr] gap-3 px-4 py-2 text-[11px] tracking-wide" style={{ color: "#8A8378", fontFamily: FONT_SANS, background: "#FAF7F0" }}>
                  <span>REQUIREMENT</span>
                  <span>DATE (MM/DD/YYYY)</span>
                  <span>NOTES</span>
                </div>
                {REQUIREMENTS_ITEMS.map((item) => (
                  <RequirementRow key={item.key} item={item} value={checklist.requirements?.[item.key]} onSave={saveRequirement} />
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Supporting documents */}
        <section>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-[16px]" style={{ fontFamily: FONT_SANS, color: ink, fontWeight: 600 }}>Supporting documents</h2>
            <button onClick={() => setUploadOpen(true)} className="flex items-center gap-2 px-3.5 py-2 rounded-lg text-[13px]" style={{ border: "1px solid #E4DDD0", color: ink, fontFamily: FONT_SANS }}>
              <Upload size={14} />
              Upload document
            </button>
          </div>
          <p className="text-[12px] mb-3" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>
            Baptismal or confirmation certificates, dispensations, prior-marriage paperwork — anything worth keeping on file.
          </p>

          {justUploaded && (
            <div className="flex items-center gap-2 mb-3 px-3.5 py-2.5 rounded-lg text-[13px]" style={{ background: "#EEF2EE", color: sage, fontFamily: FONT_SANS }}>
              <Check size={15} />
              "{justUploaded}" uploaded and saved to this couple's Drive folder.
            </div>
          )}

          {couple.documents.length === 0 ? (
            <div className="rounded-lg border p-4 text-[13px]" style={{ borderColor: "#E4DDD0", background: "#FFFFFF", color: "#8A8378", fontFamily: FONT_SANS }}>
              No documents uploaded yet.
            </div>
          ) : (
            <div className="rounded-lg border divide-y" style={{ borderColor: "#E4DDD0", background: "#FFFFFF" }}>
              {couple.documents.map((d) => (
                <div key={d.id} className="flex items-center justify-between px-4 py-3.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <FileText size={16} color={sage} className="flex-shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[14px] truncate" style={{ fontFamily: FONT_SANS, color: ink }}>{d.name}</div>
                      <div className="text-[11px]" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>
                        Added {new Date(d.uploadedAt).toLocaleDateString()}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    {d.webViewLink && (
                      <a href={d.webViewLink} target="_blank" rel="noopener" className="p-2 rounded-lg hover:bg-black/5">
                        <ExternalLink size={15} color="#6E675C" />
                      </a>
                    )}
                    <button onClick={() => removeDoc(d.id)} className="p-2 rounded-lg hover:bg-black/5">
                      <Trash2 size={15} color={brick} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="pt-2 flex items-center justify-between">
          {!couple.archived ? (
            <button onClick={() => setArchiveOpen(true)} className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-[13px]" style={{ border: "1px solid #E4DDD0", color: brick, fontFamily: FONT_SANS }}>
              <Archive size={15} />
              Archive this couple
            </button>
          ) : <span />}
          {isAdmin && (
            <button
              onClick={handleDeleteCouple}
              disabled={deleting}
              className="flex items-center gap-1 text-[11px] opacity-50 hover:opacity-100"
              style={{ color: brick, fontFamily: FONT_SANS }}
              title="Permanently delete this couple's record (rare — use Archive instead in almost every case)"
            >
              <Trash2 size={11} />
              {deleting ? "Deleting…" : "Delete couple"}
            </button>
          )}
        </section>
      </div>

      {calendarOpen && (
        <CalendarModal
          couple={couple}
          profileUrl={profileUrl}
          onClose={() => setCalendarOpen(false)}
          onCreated={(updated) => updated && onCoupleUpdated(updated)}
        />
      )}
      <ArchiveCoupleModal
        open={archiveOpen}
        couple={couple}
        onClose={() => setArchiveOpen(false)}
        onArchive={async (reason) => {
          const saved = await patch({ archived: true, archivedReason: reason, archivedAt: new Date().toISOString().slice(0, 10) });
          if (saved) onBack();
        }}
      />
      <UploadDocumentModal open={uploadOpen} onClose={() => setUploadOpen(false)} onUpload={handleUpload} />
    </div>
  );
}