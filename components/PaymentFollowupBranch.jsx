"use client";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { Phone, MessageCircle } from "lucide-react";
import { createClient } from "@/lib/supabaseClient";
import { fmt, sortFollowups, followupPriority } from "@/lib/calculations";
import { downloadCSV } from "@/lib/csv";
import ExportButtons from "@/components/ExportButtons";

/** Normalizes a Bangladeshi phone number (with or without a leading 0
 * or the 880 country code, with or without dashes/spaces) into a bare
 * international-format digit string, e.g. "01712-358262" -> "8801712358262". */
function normalizePhone(raw) {
  if (!raw) return null;
  const digits = String(raw).replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("880")) return digits;
  if (digits.startsWith("0")) return "880" + digits.slice(1);
  if (digits.length === 10) return "880" + digits;
  return digits;
}

function PhoneActions({ phone }) {
  const normalized = normalizePhone(phone);
  if (!normalized) return <span className="block truncate">{phone || "-"}</span>;
  return (
    <span className="inline-flex items-center gap-2 max-w-full min-w-0">
      <span className="truncate">{phone}</span>
      <a
        href={`tel:+${normalized}`}
        title="Call"
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center justify-center h-6 w-6 rounded-full bg-blue-100 text-blue-600 hover:bg-blue-200 shrink-0"
      >
        <Phone size={12} strokeWidth={2.5} />
      </a>
      <a
        href={`https://wa.me/${normalized}`}
        target="_blank"
        rel="noopener noreferrer"
        title="WhatsApp"
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center justify-center h-6 w-6 rounded-full bg-emerald-100 text-emerald-600 hover:bg-emerald-200 shrink-0"
      >
        <MessageCircle size={12} strokeWidth={2.5} />
      </a>
    </span>
  );
}

/** Shows at most `n` words, with the full text available as a native
 * hover tooltip - used for Location and Note so the table doesn't get
 * cluttered with long addresses/notes. */
function TruncatedText({ text, words, chars, className = "" }) {
  if (!text) return <span className={className}>-</span>;
  const str = String(text).trim();
  let preview = str;
  if (chars) {
    preview = str.length > chars ? str.slice(0, chars) + "…" : str;
  } else {
    const parts = str.split(/\s+/);
    const wordLimit = words ?? 3;
    preview = parts.length > wordLimit ? parts.slice(0, wordLimit).join(" ") + "…" : str;
  }
  return (
    <span className={className} title={text}>
      {preview}
    </span>
  );
}

/** A table cell that becomes an inline input/select when double-clicked
 * (like a spreadsheet) - Enter saves, Escape cancels, clicking away
 * saves. Only rendered as editable when the caller has edit rights;
 * viewers just see the plain static cell. */
function EditableCell({
  value,
  onSave,
  type = "text",
  options,
  className = "",
  tdStyle,
  format,
  rowResizeHandle = null,
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");

  useEffect(() => {
    setDraft(value ?? "");
  }, [value]);

  if (!editing) {
    return (
      <td
        style={tdStyle}
        className={`${className} relative overflow-hidden cursor-pointer hover:bg-black/5`}
        onDoubleClick={() => setEditing(true)}
        title="Double-click to edit"
      >
        {format ? format(value) : value || value === 0 ? String(value) : "-"}
        {rowResizeHandle}
      </td>
    );
  }

  function commit() {
    setEditing(false);
    if (String(draft) !== String(value ?? "")) onSave(draft);
  }

  return (
    <td style={tdStyle} className={`${className} relative overflow-hidden`}>
      {type === "select" ? (
        <select
          autoFocus
          className="border border-slate-400 rounded px-1 py-0.5 text-sm w-full min-w-0"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") setEditing(false);
          }}
        >
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : (
        <input
          autoFocus
          type={type}
          className="border border-slate-400 rounded px-1 py-0.5 text-sm w-full min-w-0"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") setEditing(false);
          }}
        />
      )}
      {rowResizeHandle}
    </td>
  );
}

const emptyForm = {
  serial: "",
  executive_name: "",
  company_name: "",
  phone_number: "",
  area: "",
  location: "",
  last_bill: "",
  received_amount: "",
  due_amount: "",
  payment_status: "Due",
  ledger_due: "",
  note: "",
  followup_date: "",
};

/** The 5 stored follow-up slots are collapsed into ONE editable date in
 * the form - simpler to use, while still preserving history. Finds
 * whichever of the 5 slots currently holds the latest date (the one
 * driving the red/yellow priority) so editing it updates that slot;
 * if none are set yet, the new date goes into slot 1. */
function latestFollowupSlot(record) {
  const slots = [
    record?.followup_date_1,
    record?.followup_date_2,
    record?.followup_date_3,
    record?.followup_date_4,
    record?.followup_date_5,
  ];
  let idx = -1;
  let val = null;
  slots.forEach((d, i) => {
    if (d && (!val || d > val)) {
      val = d;
      idx = i;
    }
  });
  return { index: idx === -1 ? 0 : idx, value: val };
}

function buildFollowupSlots(record, newDateValue) {
  const slots = [
    record?.followup_date_1 || null,
    record?.followup_date_2 || null,
    record?.followup_date_3 || null,
    record?.followup_date_4 || null,
    record?.followup_date_5 || null,
  ];
  const { index } = latestFollowupSlot(record);
  slots[index] = newDateValue || null;
  return {
    followup_date_1: slots[0],
    followup_date_2: slots[1],
    followup_date_3: slots[2],
    followup_date_4: slots[3],
    followup_date_5: slots[4],
  };
}

/** The single most-recent of the 5 stored follow-up dates for display
 * and filtering - "-" (a non-date sentinel) if none are set. */
function getLatestFollowup(record) {
  const dates = [
    record?.followup_date_1, record?.followup_date_2, record?.followup_date_3,
    record?.followup_date_4, record?.followup_date_5,
  ].filter(Boolean);
  return dates.length ? dates.reduce((m, d) => (d > m ? d : m), dates[0]) : "-";
}

const ROW_TONE = {
  red: "bg-red-50",
  yellow: "bg-amber-50",
  normal: "",
};

const BADGE_TONE = {
  red: "bg-red-100 text-red-700",
  yellow: "bg-amber-100 text-amber-700",
  normal: "bg-slate-100 text-slate-500",
};

const BADGE_LABEL = {
  red: "Overdue",
  yellow: "Due tomorrow",
  normal: "On track",
};

const DEFAULT_COL_WIDTHS = {
  sl: 52,
  executive: 96,
  company: 150,
  phone: 175,
  area: 120,
  location: 155,
  last_bill: 105,
  received: 96,
  due: 96,
  status: 88,
  ledger_due: 108,
  note: 155,
  latest_followup: 125,
  priority: 110,
  actions: 100,
};
const MIN_COL_WIDTH = 44;
const MAX_COL_WIDTH = 800;
const MIN_ROW_HEIGHT = 24;
const MAX_ROW_HEIGHT = 400;
const MIN_HEADER_HEIGHT = 28;
const MAX_HEADER_HEIGHT = 160;

function clampSize(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.min(max, Math.max(min, n)));
}

/**
 * The Payment Follow-Up table for ONE branch - shared by both the
 * Admin's view (which always has full edit rights over every branch)
 * and a team member's view (whose rights depend on whether they were
 * granted "editor" or "viewer" access to this specific branch).
 *
 * Priority (red/yellow/normal) is computed fresh every time this loads
 * from whichever follow-up date is most recent - there's no manual
 * reordering or locking needed, unlike the original spreadsheet.
 */
export default function PaymentFollowupBranch({ branchId, branchName, canEdit }) {
  const supabase = createClient();
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [showExecSummary, setShowExecSummary] = useState(false);
  const [selectedExecutive, setSelectedExecutive] = useState("");
  const [selectedArea, setSelectedArea] = useState("");
  const [selectedLastBillDate, setSelectedLastBillDate] = useState("");
  const [selectedFollowupDate, setSelectedFollowupDate] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [editingRecord, setEditingRecord] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [colWidths, setColWidths] = useState(DEFAULT_COL_WIDTHS);
  const [rowHeights, setRowHeights] = useState({});
  const [headerHeight, setHeaderHeight] = useState(null);
  const [resizingCol, setResizingCol] = useState(null);
  const [resizingRow, setResizingRow] = useState(null);
  const dragCleanupRef = useRef(null);

  useEffect(() => {
    try {
      const savedCols = localStorage.getItem(`pf_col_widths_${branchId}`);
      if (savedCols) {
        const parsed = JSON.parse(savedCols);
        if (parsed && typeof parsed === "object") {
          const next = { ...DEFAULT_COL_WIDTHS };
          for (const key of Object.keys(DEFAULT_COL_WIDTHS)) {
            const clamped = clampSize(parsed[key], MIN_COL_WIDTH, MAX_COL_WIDTH);
            if (clamped !== null) next[key] = clamped;
          }
          setColWidths(next);
        }
      } else {
        setColWidths(DEFAULT_COL_WIDTHS);
      }

      const savedRows = localStorage.getItem(`pf_row_heights_${branchId}`);
      if (savedRows) {
        const parsed = JSON.parse(savedRows);
        if (parsed && typeof parsed === "object") {
          const next = {};
          for (const [id, h] of Object.entries(parsed)) {
            const clamped = clampSize(h, MIN_ROW_HEIGHT, MAX_ROW_HEIGHT);
            if (clamped !== null) next[id] = clamped;
          }
          setRowHeights(next);
        }
      } else {
        setRowHeights({});
      }

      const savedHeader = localStorage.getItem(`pf_header_height_${branchId}`);
      if (savedHeader) {
        setHeaderHeight(clampSize(savedHeader, MIN_HEADER_HEIGHT, MAX_HEADER_HEIGHT));
      } else {
        setHeaderHeight(null);
      }
    } catch {
      // Ignore storage errors (e.g. private browsing).
    }
  }, [branchId]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const persistColWidths = useCallback(
    (next) => {
      try {
        localStorage.setItem(`pf_col_widths_${branchId}`, JSON.stringify(next));
      } catch {
        // Ignore storage quota/access errors.
      }
    },
    [branchId]
  );

  const persistRowHeights = useCallback(
    (next) => {
      try {
        localStorage.setItem(`pf_row_heights_${branchId}`, JSON.stringify(next));
      } catch {
        // Ignore storage quota/access errors.
      }
    },
    [branchId]
  );

  const persistHeaderHeight = useCallback(
    (next) => {
      try {
        if (next === null) localStorage.removeItem(`pf_header_height_${branchId}`);
        else localStorage.setItem(`pf_header_height_${branchId}`, String(next));
      } catch {
        // Ignore storage quota/access errors.
      }
    },
    [branchId]
  );

  const beginDragResize = useCallback((cursor, onMove, onDone) => {
    dragCleanupRef.current?.();
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = cursor;
    document.body.style.userSelect = "none";

    function cleanup() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      onDone(false);
      dragCleanupRef.current = null;
    }

    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      onDone(true);
      dragCleanupRef.current = null;
    }

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, []);

  const startColResize = useCallback(
    (colKey, e) => {
      e.preventDefault();
      e.stopPropagation();
      const th = e.currentTarget.closest("th");
      const startX = e.clientX;
      const startWidth = th ? th.getBoundingClientRect().width : colWidths[colKey] ?? DEFAULT_COL_WIDTHS[colKey];
      let latestWidths = null;

      setResizingCol(colKey);
      beginDragResize(
        "col-resize",
        (moveEvent) => {
          const nextWidth = Math.round(
            Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, startWidth + (moveEvent.clientX - startX)))
          );
          setColWidths((prev) => {
            latestWidths = { ...prev, [colKey]: nextWidth };
            return latestWidths;
          });
        },
        (committed) => {
          setResizingCol(null);
          if (committed && latestWidths) persistColWidths(latestWidths);
        }
      );
    },
    [colWidths, persistColWidths, beginDragResize]
  );

  const resetColWidth = useCallback(
    (colKey) => {
      setColWidths((prev) => {
        const next = { ...prev, [colKey]: DEFAULT_COL_WIDTHS[colKey] };
        persistColWidths(next);
        return next;
      });
    },
    [persistColWidths]
  );

  const startRowResize = useCallback(
    (rowId, e) => {
      e.preventDefault();
      e.stopPropagation();
      const tr = e.currentTarget.closest("tr");
      const startY = e.clientY;
      const startHeight = tr ? tr.getBoundingClientRect().height : rowHeights[rowId] ?? 44;
      let latestHeights = null;

      setResizingRow(rowId);
      beginDragResize(
        "row-resize",
        (moveEvent) => {
          const nextHeight = Math.round(
            Math.min(MAX_ROW_HEIGHT, Math.max(MIN_ROW_HEIGHT, startHeight + (moveEvent.clientY - startY)))
          );
          setRowHeights((prev) => {
            latestHeights = { ...prev, [rowId]: nextHeight };
            return latestHeights;
          });
        },
        (committed) => {
          setResizingRow(null);
          if (committed && latestHeights) persistRowHeights(latestHeights);
        }
      );
    },
    [rowHeights, persistRowHeights, beginDragResize]
  );

  const resetRowHeight = useCallback(
    (rowId) => {
      setRowHeights((prev) => {
        const next = { ...prev };
        delete next[rowId];
        persistRowHeights(next);
        return next;
      });
    },
    [persistRowHeights]
  );

  const startHeaderResize = useCallback(
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      const tr = e.currentTarget.closest("tr");
      const startY = e.clientY;
      const startHeight = tr ? tr.getBoundingClientRect().height : headerHeight ?? 44;
      let latestHeight = null;

      setResizingRow("__header__");
      beginDragResize(
        "row-resize",
        (moveEvent) => {
          latestHeight = Math.round(
            Math.min(MAX_HEADER_HEIGHT, Math.max(MIN_HEADER_HEIGHT, startHeight + (moveEvent.clientY - startY)))
          );
          setHeaderHeight(latestHeight);
        },
        (committed) => {
          setResizingRow(null);
          if (committed && latestHeight !== null) persistHeaderHeight(latestHeight);
        }
      );
    },
    [headerHeight, persistHeaderHeight, beginDragResize]
  );

  const resetHeaderHeight = useCallback(() => {
    setHeaderHeight(null);
    persistHeaderHeight(null);
  }, [persistHeaderHeight]);

  const tableColumns = useMemo(
    () => [
      { key: "sl", label: "SL" },
      { key: "executive", label: "Executive" },
      { key: "company", label: "Company" },
      { key: "phone", label: "Phone" },
      { key: "area", label: "Area" },
      { key: "location", label: "Location" },
      { key: "last_bill", label: "Last Bill" },
      { key: "received", label: "Received", alignRight: true },
      { key: "due", label: "Due", alignRight: true },
      { key: "status", label: "Status" },
      { key: "ledger_due", label: "Ledger Due", alignRight: true },
      { key: "note", label: "Note" },
      { key: "latest_followup", label: "Latest Followup" },
      { key: "priority", label: "Priority" },
      ...(canEdit ? [{ key: "actions", label: "" }] : []),
    ],
    [canEdit]
  );

  const totalTableWidth = useMemo(
    () => tableColumns.reduce((sum, col) => sum + (colWidths[col.key] ?? DEFAULT_COL_WIDTHS[col.key]), 0),
    [tableColumns, colWidths]
  );

  const load = useCallback(async () => {
    setLoading(true);
    const { data } = await supabase
      .from("payment_followups")
      .select("*")
      .eq("branch_id", branchId);
    setRecords(data || []);
    setLoading(false);
  }, [branchId, supabase]);

  useEffect(() => {
    load();
  }, [load]);

  // Keep every open tab/session in sync live - without this, an
  // insert/edit/delete made in one browser tab only ever updated that
  // tab's own local state; other tabs (including the same person's,
  // or other team members') kept showing stale data until a manual
  // reload. Requires payment_followups to be added to the
  // supabase_realtime publication (see migration_v41.sql).
  useEffect(() => {
    const channel = supabase
      .channel(`payment_followups_${branchId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "payment_followups", filter: `branch_id=eq.${branchId}` },
        (payload) => {
          if (payload.eventType === "INSERT") {
            setRecords((prev) => (prev.some((r) => r.id === payload.new.id) ? prev : [...prev, payload.new]));
          } else if (payload.eventType === "UPDATE") {
            setRecords((prev) => prev.map((r) => (r.id === payload.new.id ? payload.new : r)));
          } else if (payload.eventType === "DELETE") {
            setRecords((prev) => prev.filter((r) => r.id !== payload.old.id));
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [branchId, supabase]);

  const sorted = useMemo(() => sortFollowups(records), [records]);

  // Every distinct executive name across ALL of this branch's records
  // (not just the currently-Due ones), for the filter dropdown -
  // alphabetical so it's easy to scan in a long list.
  const executiveNames = useMemo(() => {
    const names = new Set();
    for (const r of records) {
      const name = r.executive_name?.trim();
      if (name) names.add(name);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [records]);

  // Same idea, for Area.
  const areaNames = useMemo(() => {
    const names = new Set();
    for (const r of records) {
      const name = r.area?.trim();
      if (name) names.add(name);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [records]);

  // The main table/cards/CSV respect every active filter at once (AND
  // logic) - the badge counts and the Executive Summary above stay
  // based on every record in the branch, so the overview never
  // silently hides anyone.
  const filteredSorted = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sorted.filter((r) => {
      if (selectedExecutive && (r.executive_name?.trim() || "") !== selectedExecutive) return false;
      if (selectedArea && (r.area?.trim() || "") !== selectedArea) return false;
      if (selectedLastBillDate && r.last_bill !== selectedLastBillDate) return false;
      if (selectedFollowupDate && getLatestFollowup(r) !== selectedFollowupDate) return false;
      if (q) {
        const haystack = [
          r.serial, r.company_name, r.phone_number, r.executive_name, r.area, r.location,
          r.note, r.payment_status, r.received_amount, r.due_amount, r.ledger_due,
        ]
          .filter((v) => v !== null && v !== undefined && v !== "")
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [sorted, selectedExecutive, selectedArea, selectedLastBillDate, selectedFollowupDate, searchQuery]);

  const counts = useMemo(() => {
    const c = { red: 0, yellow: 0, normal: 0 };
    for (const r of records) c[followupPriority(r)]++;
    return c;
  }, [records]);

  /** Groups only the still-Due records by Executive, so an Admin can
   * see at a glance who's carrying how many overdue clients and how
   * much Ledger Due sits with each person. */
  const executiveSummary = useMemo(() => {
    const byExec = {};
    for (const r of records) {
      if (r.payment_status !== "Due") continue;
      const name = r.executive_name?.trim() || "Unassigned";
      if (!byExec[name]) byExec[name] = { name, dueClients: 0, totalDueAmount: 0, totalLedgerDue: 0 };
      byExec[name].dueClients += 1;
      byExec[name].totalDueAmount += Number(r.due_amount) || 0;
      byExec[name].totalLedgerDue += Number(r.ledger_due) || 0;
    }
    return Object.values(byExec).sort((a, b) => b.totalLedgerDue - a.totalLedgerDue);
  }, [records]);

  function startAdd() {
    const nextSerial =
      records.reduce((max, r) => Math.max(max, Number(r.serial) || 0), 0) + 1;
    setForm({ ...emptyForm, serial: nextSerial });
    setEditingId(null);
    setEditingRecord(null);
    setShowForm(true);
  }

  function startEdit(r) {
    setForm({
      serial: r.serial ?? "",
      executive_name: r.executive_name ?? "",
      company_name: r.company_name ?? "",
      phone_number: r.phone_number ?? "",
      area: r.area ?? "",
      location: r.location ?? "",
      last_bill: r.last_bill ?? "",
      received_amount: r.received_amount ?? "",
      due_amount: r.due_amount ?? "",
      payment_status: r.payment_status ?? "Due",
      ledger_due: r.ledger_due ?? "",
      note: r.note ?? "",
      followup_date: latestFollowupSlot(r).value ?? "",
    });
    setEditingId(r.id);
    setEditingRecord(r);
    setShowForm(true);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setSaving(true);

    const payload = {
      branch_id: branchId,
      serial: Number(form.serial) || null,
      executive_name: form.executive_name,
      company_name: form.company_name,
      phone_number: form.phone_number,
      area: form.area,
      location: form.location,
      last_bill: form.last_bill || null,
      received_amount: Number(form.received_amount) || 0,
      due_amount: Number(form.due_amount) || 0,
      payment_status: form.payment_status,
      ledger_due: Number(form.ledger_due) || 0,
      note: form.note,
      ...buildFollowupSlots(editingId ? editingRecord : null, form.followup_date || null),
    };

    const query = editingId
      ? supabase.from("payment_followups").update(payload).eq("id", editingId).select().single()
      : supabase.from("payment_followups").insert(payload).select().single();
    const { data: savedRow, error: saveError } = await query;

    if (saveError) {
      setError(saveError.message);
    } else {
      // Update local state directly instead of re-fetching everything -
      // no loading flicker, the table updates instantly.
      setRecords((prev) =>
        editingId ? prev.map((r) => (r.id === editingId ? savedRow : r)) : [...prev, savedRow]
      );
      setShowForm(false);
      setForm(emptyForm);
      setEditingId(null);
      setEditingRecord(null);
    }
    setSaving(false);
  }

  /** Saves a single field from an inline double-click edit - used for
   * every quick-edit cell in the table below. Updates local state
   * directly (no full reload/loading flash) for an instant feel. */
  async function saveField(record, field, rawValue) {
    let value = rawValue;
    if (["received_amount", "due_amount", "ledger_due", "serial"].includes(field)) {
      value = Number(rawValue) || 0;
    }
    const { data: savedRow, error: saveErr } = await supabase
      .from("payment_followups")
      .update({ [field]: value === "" ? null : value })
      .eq("id", record.id)
      .select()
      .single();
    if (saveErr) {
      alert(`Could not save: ${saveErr.message}`);
      return;
    }
    setRecords((prev) => prev.map((r) => (r.id === record.id ? savedRow : r)));
  }

  /** Same idea, but for the "Latest Followup" cell - it writes into
   * whichever of the 5 stored slots currently holds the latest date. */
  async function saveLatestFollowup(record, newDate) {
    const { data: savedRow, error: saveErr } = await supabase
      .from("payment_followups")
      .update(buildFollowupSlots(record, newDate || null))
      .eq("id", record.id)
      .select()
      .single();
    if (saveErr) {
      alert(`Could not save: ${saveErr.message}`);
      return;
    }
    setRecords((prev) => prev.map((r) => (r.id === record.id ? savedRow : r)));
  }

  async function handleDelete(r) {
    if (!confirm(`Delete the record for "${r.company_name}"? This cannot be undone.`)) return;
    const { error: delError } = await supabase.from("payment_followups").delete().eq("id", r.id);
    if (delError) {
      alert(`Could not delete: ${delError.message}`);
      return;
    }
    setRecords((prev) => prev.filter((rec) => rec.id !== r.id));
  }

  function exportCSV() {
    const headers = [
      "Serial", "Executive", "Company", "Phone", "Area", "Location",
      "Last Bill", "Received", "Due", "Status", "Ledger Due", "Note",
      "1st Followup", "2nd Followup", "3rd Followup", "4th Followup", "5th Followup",
    ];
    const rows = filteredSorted.map((r, idx) => [
      idx + 1, r.executive_name, r.company_name, r.phone_number,
      r.area, r.location, r.last_bill, r.received_amount, r.due_amount, r.payment_status,
      r.ledger_due, r.note,
      r.followup_date_1, r.followup_date_2, r.followup_date_3, r.followup_date_4, r.followup_date_5,
    ]);
    const suffixParts = [selectedExecutive, selectedArea, selectedLastBillDate, selectedFollowupDate, searchQuery].filter(Boolean);
    const filenameSuffix = suffixParts.length ? `_${suffixParts.join("_").replace(/\s+/g, "_")}` : "";
    downloadCSV(`payment_followup_${branchName.replace(/\s+/g, "_")}${filenameSuffix}.csv`, headers, rows);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold">{branchName} · Payment Follow-Up</h1>
          <p className="text-sm text-slate-500">
            {canEdit
              ? "Double-click any cell to edit it directly, or use \"+ Add Record\" for a full form."
              : "View only - ask an Admin for edit access."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ExportButtons onDownloadCSV={exportCSV} />
          {canEdit && (
            <button
              onClick={startAdd}
              className="bg-slate-900 text-white rounded-lg px-4 py-2 text-sm hover:bg-slate-800"
            >
              + Add Record
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-red-100 text-red-700 font-medium text-sm">
          {counts.red} Overdue
        </span>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-100 text-amber-700 font-medium text-sm">
          {counts.yellow} Due Tomorrow
        </span>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 text-slate-600 font-medium text-sm">
          {counts.normal} On Track
        </span>

        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search company, phone, executive, area, location, note…"
          className="ml-auto border rounded-lg px-3 py-1.5 text-sm bg-white w-full sm:w-64"
        />

        {executiveNames.length > 0 && (
          <label className="flex items-center gap-2 text-sm text-slate-600">
            Executive
            <select
              value={selectedExecutive}
              onChange={(e) => setSelectedExecutive(e.target.value)}
              className="border rounded-lg px-2 py-1.5 text-sm bg-white"
            >
              <option value="">All Executives</option>
              {executiveNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {areaNames.length > 0 && (
          <label className="flex items-center gap-2 text-sm text-slate-600">
            Area
            <select
              value={selectedArea}
              onChange={(e) => setSelectedArea(e.target.value)}
              className="border rounded-lg px-2 py-1.5 text-sm bg-white"
            >
              <option value="">All Areas</option>
              {areaNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Last Bill
          <input
            type="date"
            value={selectedLastBillDate}
            onChange={(e) => setSelectedLastBillDate(e.target.value)}
            className="border rounded-lg px-2 py-1.5 text-sm bg-white"
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Followup Date
          <input
            type="date"
            value={selectedFollowupDate}
            onChange={(e) => setSelectedFollowupDate(e.target.value)}
            className="border rounded-lg px-2 py-1.5 text-sm bg-white"
          />
        </label>
        {(selectedExecutive || selectedArea || selectedLastBillDate || selectedFollowupDate || searchQuery) && (
          <button
            onClick={() => {
              setSelectedExecutive("");
              setSelectedArea("");
              setSelectedLastBillDate("");
              setSelectedFollowupDate("");
              setSearchQuery("");
            }}
            className="text-xs text-blue-600 underline"
          >
            Clear filters
          </button>
        )}
      </div>

      {executiveSummary.length > 0 && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
          <div className="px-4 pt-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-700">
              Due Clients &amp; Ledger Due by Executive
            </h2>
            <button
              onClick={() => setShowExecSummary((v) => !v)}
              className="text-xs text-blue-600 underline pb-3"
            >
              {showExecSummary ? "Hide" : "Show"}
            </button>
          </div>
          {showExecSummary && (
            <table className="min-w-full text-sm mt-2">
              <thead className="bg-slate-50 text-left text-slate-500">
                <tr>
                  <th className="p-3">Executive</th>
                  <th className="p-3 text-right num">Due Clients</th>
                  <th className="p-3 text-right num">Total Due Amount</th>
                  <th className="p-3 text-right num">Total Ledger Due</th>
                </tr>
              </thead>
              <tbody>
                {executiveSummary.map((e) => (
                  <tr key={e.name} className="border-t">
                    <td className="p-3 font-medium">{e.name}</td>
                    <td className="p-3 text-right num">{e.dueClients}</td>
                    <td className="p-3 text-right num font-medium text-red-600">
                      {fmt(e.totalDueAmount)}
                    </td>
                    <td className="p-3 text-right num font-medium text-red-600">
                      {fmt(e.totalLedgerDue)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 font-semibold border-t">
                <tr>
                  <td className="p-3">Total</td>
                  <td className="p-3 text-right num">
                    {executiveSummary.reduce((s, e) => s + e.dueClients, 0)}
                  </td>
                  <td className="p-3 text-right num">
                    {fmt(executiveSummary.reduce((s, e) => s + e.totalDueAmount, 0))}
                  </td>
                  <td className="p-3 text-right num">
                    {fmt(executiveSummary.reduce((s, e) => s + e.totalLedgerDue, 0))}
                  </td>
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      )}

      {showForm && canEdit && (
        <form
          onSubmit={handleSubmit}
          className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 sm:p-6 space-y-3"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-sm">
              {editingId ? "Edit Record" : "Add New Record"}
            </h2>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingId(null);
    setEditingRecord(null);
              }}
              className="text-xs text-slate-500 underline"
            >
              Cancel
            </button>
          </div>

          {error && <div className="text-sm text-red-600 bg-red-50 rounded p-2">{error}</div>}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <LabeledInput label="Serial" type="number" value={form.serial} onChange={(v) => setForm({ ...form, serial: v })} />
            <LabeledInput label="Executive Name" value={form.executive_name} onChange={(v) => setForm({ ...form, executive_name: v })} />
            <LabeledInput label="Company Name" required value={form.company_name} onChange={(v) => setForm({ ...form, company_name: v })} />
            <LabeledInput label="Phone Number" value={form.phone_number} onChange={(v) => setForm({ ...form, phone_number: v })} />
            <LabeledInput label="Area" value={form.area} onChange={(v) => setForm({ ...form, area: v })} />
            <LabeledInput label="Location" value={form.location} onChange={(v) => setForm({ ...form, location: v })} />
            <LabeledInput label="Last Bill" type="date" value={form.last_bill} onChange={(v) => setForm({ ...form, last_bill: v })} />
            <div>
              <label className="text-xs text-slate-500">Payment Status</label>
              <select
                className="w-full border rounded-lg px-3 py-2 mt-0.5 text-sm"
                value={form.payment_status}
                onChange={(e) => setForm({ ...form, payment_status: e.target.value })}
              >
                <option value="Due">Due</option>
                <option value="Received">Received</option>
              </select>
            </div>
            <LabeledInput label="Received Amount" type="number" value={form.received_amount} onChange={(v) => setForm({ ...form, received_amount: v })} />
            <LabeledInput label="Due Amount" type="number" value={form.due_amount} onChange={(v) => setForm({ ...form, due_amount: v })} />
            <LabeledInput label="Ledger Due" type="number" value={form.ledger_due} onChange={(v) => setForm({ ...form, ledger_due: v })} />
            <LabeledInput label="Note" value={form.note} onChange={(v) => setForm({ ...form, note: v })} />
            <LabeledInput label="Follow-up Date" type="date" value={form.followup_date} onChange={(v) => setForm({ ...form, followup_date: v })} />
          </div>

          <button
            disabled={saving}
            className="bg-slate-900 text-white rounded-lg px-5 py-2.5 text-sm disabled:opacity-50"
          >
            {saving ? "Saving..." : editingId ? "Update Record" : "Save Record"}
          </button>
        </form>
      )}

      {loading ? (
        <p className="text-slate-500">Loading...</p>
      ) : filteredSorted.length === 0 ? (
        <p className="text-slate-500">
          {selectedExecutive || selectedArea || selectedLastBillDate || selectedFollowupDate || searchQuery
            ? "No records match the current filters."
            : "No records yet."}
        </p>
      ) : (
        <div className="print-area">
          {/* ---------- DESKTOP: table ---------- */}
          <div className="hidden lg:block bg-white rounded-xl border border-slate-200 shadow-sm overflow-auto max-h-[75vh]">
            <table
              style={{ width: `${totalTableWidth}px` }}
              className="table-fixed text-sm [&_td]:align-middle [&_th]:align-middle"
            >
              <colgroup>
                {tableColumns.map((col) => (
                  <col
                    key={col.key}
                    style={{ width: `${colWidths[col.key] ?? DEFAULT_COL_WIDTHS[col.key]}px` }}
                  />
                ))}
              </colgroup>
              <thead className="bg-slate-100 text-left">
                <tr style={headerHeight ? { height: `${headerHeight}px` } : undefined}>
                  {tableColumns.map((col) => {
                    const headerPad =
                      headerHeight === null
                        ? "p-3"
                        : headerHeight < 34
                        ? "px-3 py-0.5"
                        : "px-3 py-2";
                    return (
                      <th
                        key={col.key}
                        style={
                          headerHeight
                            ? { height: `${headerHeight}px`, maxHeight: `${headerHeight}px` }
                            : undefined
                        }
                        className={`${headerPad} ${
                          col.alignRight ? "text-right num" : ""
                        } sticky top-0 z-10 bg-slate-100 border-r border-slate-200/80 last:border-r-0 select-none overflow-hidden`}
                      >
                        <span className="block truncate">{col.label}</span>
                        <div
                          role="separator"
                          aria-orientation="vertical"
                          title="Drag to resize column (double-click to reset)"
                          onPointerDown={(e) => startColResize(col.key, e)}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            resetColWidth(col.key);
                          }}
                          className="absolute top-0 right-0 bottom-0 w-2 cursor-col-resize z-30 group flex justify-end"
                        >
                          <span
                            className={`w-0.5 h-full transition-colors ${
                              resizingCol === col.key
                                ? "bg-blue-600"
                                : "group-hover:bg-blue-500"
                            }`}
                          />
                        </div>
                        <div
                          role="separator"
                          aria-orientation="horizontal"
                          title="Drag to resize header height (double-click to reset)"
                          onPointerDown={startHeaderResize}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            resetHeaderHeight();
                          }}
                          className="absolute bottom-0 left-0 right-2 h-1.5 cursor-row-resize z-20 group flex items-end"
                        >
                          <span
                            className={`h-0.5 w-full transition-colors ${
                              resizingRow === "__header__"
                                ? "bg-blue-600"
                                : "group-hover:bg-blue-500"
                            }`}
                          />
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {filteredSorted.map((r, idx) => {
                  const priority = followupPriority(r);
                  const latest = getLatestFollowup(r);
                  const customHeight = rowHeights[r.id];
                  const isTallRow = customHeight !== undefined && customHeight > 52;
                  const cellPad =
                    customHeight === undefined
                      ? "p-3"
                      : customHeight < 30
                      ? "px-3 py-0"
                      : customHeight < 40
                      ? "px-3 py-1"
                      : "px-3 py-2";
                  const cellWrap = isTallRow
                    ? "whitespace-normal break-words"
                    : "whitespace-nowrap";
                  const cellCls = `${cellPad} ${cellWrap} border-r border-slate-200/50 last:border-r-0`;
                  const tdStyle =
                    customHeight !== undefined
                      ? {
                          height: `${customHeight}px`,
                          maxHeight: `${customHeight}px`,
                          lineHeight: customHeight < 34 ? "1.15" : undefined,
                        }
                      : undefined;
                  const trStyle =
                    customHeight !== undefined ? { height: `${customHeight}px` } : undefined;
                  const textSpanCls = isTallRow
                    ? "block whitespace-normal break-words"
                    : "block truncate";

                  const rowResizeHandle = (
                    <div
                      role="separator"
                      aria-orientation="horizontal"
                      title="Drag to resize row (double-click to reset)"
                      onPointerDown={(e) => startRowResize(r.id, e)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        resetRowHeight(r.id);
                      }}
                      onClick={(e) => e.stopPropagation()}
                      className="absolute bottom-0 left-0 right-0 h-1.5 cursor-row-resize z-10 group flex items-end"
                    >
                      <span
                        className={`h-0.5 w-full transition-colors ${
                          resizingRow === r.id ? "bg-blue-600" : "group-hover:bg-blue-500"
                        }`}
                      />
                    </div>
                  );

                  return (
                    <tr key={r.id} style={trStyle} className={`border-t ${ROW_TONE[priority]}`}>
                      <td style={tdStyle} className={`${cellCls} relative overflow-hidden num`}>
                        {idx + 1}
                        {rowResizeHandle}
                      </td>
                      {canEdit ? (
                        <EditableCell
                          className={cellCls}
                          tdStyle={tdStyle}
                          value={r.executive_name || ""}
                          format={(v) => (
                            <span className={textSpanCls} title={v || ""}>
                              {v || "-"}
                            </span>
                          )}
                          onSave={(v) => saveField(r, "executive_name", v)}
                          rowResizeHandle={rowResizeHandle}
                        />
                      ) : (
                        <td style={tdStyle} className={`${cellCls} relative overflow-hidden`}>
                          <span className={textSpanCls} title={r.executive_name || ""}>
                            {r.executive_name || "-"}
                          </span>
                          {rowResizeHandle}
                        </td>
                      )}
                      <td style={tdStyle} className={`${cellCls} relative overflow-hidden`}>
                        {canEdit ? (
                          <input
                            defaultValue={r.company_name}
                            title={r.company_name}
                            onBlur={(e) => {
                              if (e.target.value !== r.company_name)
                                saveField(r, "company_name", e.target.value);
                            }}
                            onKeyDown={(e) => e.key === "Enter" && e.target.blur()}
                            className="font-medium border border-transparent hover:border-slate-300 focus:border-slate-400 rounded px-1 -mx-1 bg-transparent w-full min-w-0"
                          />
                        ) : (
                          <p className={`font-medium ${textSpanCls}`} title={r.company_name}>
                            {r.company_name}
                          </p>
                        )}
                        {rowResizeHandle}
                      </td>
                      <td style={tdStyle} className={`${cellCls} relative overflow-hidden`}>
                        {canEdit ? (
                          <span className="flex items-center gap-2 w-full min-w-0">
                            <input
                              defaultValue={r.phone_number}
                              title={r.phone_number}
                              onBlur={(e) => {
                                if (e.target.value !== r.phone_number)
                                  saveField(r, "phone_number", e.target.value);
                              }}
                              onKeyDown={(e) => e.key === "Enter" && e.target.blur()}
                              className="border border-transparent hover:border-slate-300 focus:border-slate-400 rounded px-1 -mx-1 bg-transparent min-w-0 flex-1"
                            />
                            {normalizePhone(r.phone_number) && (
                              <span className="inline-flex items-center gap-1 shrink-0">
                                <a
                                  href={`tel:+${normalizePhone(r.phone_number)}`}
                                  title="Call"
                                  className="inline-flex items-center justify-center h-6 w-6 rounded-full bg-blue-100 text-blue-600 hover:bg-blue-200 shrink-0"
                                >
                                  <Phone size={12} strokeWidth={2.5} />
                                </a>
                                <a
                                  href={`https://wa.me/${normalizePhone(r.phone_number)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title="WhatsApp"
                                  className="inline-flex items-center justify-center h-6 w-6 rounded-full bg-emerald-100 text-emerald-600 hover:bg-emerald-200 shrink-0"
                                >
                                  <MessageCircle size={12} strokeWidth={2.5} />
                                </a>
                              </span>
                            )}
                          </span>
                        ) : (
                          <PhoneActions phone={r.phone_number} />
                        )}
                        {rowResizeHandle}
                      </td>
                      {canEdit ? (
                        <EditableCell
                          className={cellCls}
                          tdStyle={tdStyle}
                          value={r.area || ""}
                          format={(v) => (
                            <span className={textSpanCls} title={v || ""}>
                              {v || "-"}
                            </span>
                          )}
                          onSave={(v) => saveField(r, "area", v)}
                          rowResizeHandle={rowResizeHandle}
                        />
                      ) : (
                        <td style={tdStyle} className={`${cellCls} relative overflow-hidden`}>
                          <span className={textSpanCls} title={r.area || ""}>
                            {r.area || "-"}
                          </span>
                          {rowResizeHandle}
                        </td>
                      )}
                      {canEdit ? (
                        <EditableCell
                          className={cellCls}
                          tdStyle={tdStyle}
                          value={r.location || ""}
                          format={(v) => (
                            <span className={textSpanCls} title={v || ""}>
                              {v || "-"}
                            </span>
                          )}
                          onSave={(v) => saveField(r, "location", v)}
                          rowResizeHandle={rowResizeHandle}
                        />
                      ) : (
                        <td style={tdStyle} className={`${cellCls} relative overflow-hidden`}>
                          <span className={textSpanCls} title={r.location || ""}>
                            {r.location || "-"}
                          </span>
                          {rowResizeHandle}
                        </td>
                      )}
                      {canEdit ? (
                        <EditableCell
                          className={cellCls}
                          tdStyle={tdStyle}
                          type="date"
                          value={r.last_bill || ""}
                          onSave={(v) => saveField(r, "last_bill", v)}
                          rowResizeHandle={rowResizeHandle}
                        />
                      ) : (
                        <td style={tdStyle} className={`${cellCls} relative overflow-hidden`}>
                          <span className="block truncate">{r.last_bill || "-"}</span>
                          {rowResizeHandle}
                        </td>
                      )}
                      {canEdit ? (
                        <EditableCell
                          className={`${cellCls} text-right num`}
                          tdStyle={tdStyle}
                          type="number"
                          value={r.received_amount}
                          format={fmt}
                          onSave={(v) => saveField(r, "received_amount", v)}
                          rowResizeHandle={rowResizeHandle}
                        />
                      ) : (
                        <td style={tdStyle} className={`${cellCls} relative overflow-hidden text-right num`}>
                          {fmt(r.received_amount)}
                          {rowResizeHandle}
                        </td>
                      )}
                      {canEdit ? (
                        <EditableCell
                          className={`${cellCls} text-right num`}
                          tdStyle={tdStyle}
                          type="number"
                          value={r.due_amount}
                          format={fmt}
                          onSave={(v) => saveField(r, "due_amount", v)}
                          rowResizeHandle={rowResizeHandle}
                        />
                      ) : (
                        <td style={tdStyle} className={`${cellCls} relative overflow-hidden text-right num`}>
                          {fmt(r.due_amount)}
                          {rowResizeHandle}
                        </td>
                      )}
                      {canEdit ? (
                        <EditableCell
                          className={cellCls}
                          tdStyle={tdStyle}
                          type="select"
                          options={["Due", "Received"]}
                          value={r.payment_status}
                          onSave={(v) => saveField(r, "payment_status", v)}
                          rowResizeHandle={rowResizeHandle}
                        />
                      ) : (
                        <td style={tdStyle} className={`${cellCls} relative overflow-hidden`}>
                          {r.payment_status}
                          {rowResizeHandle}
                        </td>
                      )}
                      {canEdit ? (
                        <EditableCell
                          className={`${cellCls} text-right num`}
                          tdStyle={tdStyle}
                          type="number"
                          value={r.ledger_due}
                          format={fmt}
                          onSave={(v) => saveField(r, "ledger_due", v)}
                          rowResizeHandle={rowResizeHandle}
                        />
                      ) : (
                        <td style={tdStyle} className={`${cellCls} relative overflow-hidden text-right num`}>
                          {fmt(r.ledger_due)}
                          {rowResizeHandle}
                        </td>
                      )}
                      {canEdit ? (
                        <EditableCell
                          className={cellCls}
                          tdStyle={tdStyle}
                          value={r.note || ""}
                          format={(v) => (
                            <span className={textSpanCls} title={v || ""}>
                              {v || "-"}
                            </span>
                          )}
                          onSave={(v) => saveField(r, "note", v)}
                          rowResizeHandle={rowResizeHandle}
                        />
                      ) : (
                        <td style={tdStyle} className={`${cellCls} relative overflow-hidden`}>
                          <span className={textSpanCls} title={r.note || ""}>
                            {r.note || "-"}
                          </span>
                          {rowResizeHandle}
                        </td>
                      )}
                      {canEdit ? (
                        <EditableCell
                          className={cellCls}
                          tdStyle={tdStyle}
                          type="date"
                          value={latest === "-" ? "" : latest}
                          onSave={(v) => saveLatestFollowup(r, v)}
                          rowResizeHandle={rowResizeHandle}
                        />
                      ) : (
                        <td style={tdStyle} className={`${cellCls} relative overflow-hidden`}>
                          <span className="block truncate">{latest}</span>
                          {rowResizeHandle}
                        </td>
                      )}
                      <td style={tdStyle} className={`${cellCls} relative overflow-hidden`}>
                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${BADGE_TONE[priority]}`}>
                          {BADGE_LABEL[priority]}
                        </span>
                        {rowResizeHandle}
                      </td>
                      {canEdit && (
                        <td style={tdStyle} className={`${cellCls} relative overflow-hidden whitespace-nowrap space-x-2`}>
                          <button onClick={() => startEdit(r)} className="text-xs text-blue-600 underline">
                            Edit
                          </button>
                          <button onClick={() => handleDelete(r)} className="text-xs text-red-600 underline">
                            Delete
                          </button>
                          {rowResizeHandle}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* ---------- MOBILE: stacked cards ---------- */}
          <div className="lg:hidden space-y-3">
            {filteredSorted.map((r) => {
              const priority = followupPriority(r);
              const latest = getLatestFollowup(r);
              return (
                <div key={r.id} className={`rounded-xl border border-slate-200 shadow-sm p-4 ${ROW_TONE[priority]}`}>
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div>
                      <p className="font-semibold">{r.company_name}</p>
                      <p className="text-xs text-slate-500">
                        {r.executive_name} · <TruncatedText text={r.location} chars={15} />
                      </p>
                      {r.note && (
                        <p className="text-xs text-slate-400 mt-0.5 truncate" title={r.note}>
                          {r.note}
                        </p>
                      )}
                      <p className="text-xs text-slate-600 mt-1">
                        <PhoneActions phone={r.phone_number} />
                      </p>
                    </div>
                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium shrink-0 ${BADGE_TONE[priority]}`}>
                      {BADGE_LABEL[priority]}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-y-1 text-sm text-slate-600">
                    <span>Area</span>
                    <span className="text-right">{r.area || "-"}</span>
                    <span>Last Bill</span>
                    <span className="text-right">{r.last_bill || "-"}</span>
                    <span>Received</span>
                    <span className="text-right num">{fmt(r.received_amount)}</span>
                    <span>Due</span>
                    <span className="text-right num">{fmt(r.due_amount)}</span>
                    <span>Ledger Due</span>
                    <span className="text-right num">{fmt(r.ledger_due)}</span>
                    <span>Latest Followup</span>
                    <span className="text-right">{latest}</span>
                  </div>
                  {canEdit && (
                    <div className="flex gap-4 mt-2 pt-2 border-t">
                      <button onClick={() => startEdit(r)} className="text-xs text-blue-600 underline">
                        Edit
                      </button>
                      <button onClick={() => handleDelete(r)} className="text-xs text-red-600 underline">
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function LabeledInput({ label, value, onChange, type = "text", required }) {
  return (
    <div>
      <label className="text-xs text-slate-500">{label}</label>
      <input
        type={type}
        required={required}
        className="w-full border rounded-lg px-3 py-2 mt-0.5 text-sm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
      }
