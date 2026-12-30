"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  GraduationCap,
  ShieldCheck,
  UserCog,
  UserCheck,
  Crown,
  Search,
  Loader2,
  Mail,
  Phone,
  DoorOpen,
  CircleDot,
  Users,
  UserPlus,
  KeyRound,
  Trash2,
  X,
  Pencil,
  Lock,
  Unlock,
  Filter,
  Sparkles,
  CheckCircle2,
  RotateCcw,
  AlertCircle,
  Camera,
  PenLine,
} from "lucide-react";
import { apiFetch, apiFetchWithHeaders } from "@/app/lib/api";
import { getInitials } from "@/app/lib/userProfile";
import { HOSTELS, HOSTEL_GENDER_LABEL, RESIDENCY, isDayScholar } from "@/app/lib/hostels";

const TABS = [
  { key: "Student", label: "Students", icon: GraduationCap },
  { key: "Guard", label: "Guards", icon: ShieldCheck },
  { key: "Caretaker", label: "Caretakers", icon: UserCog },
  { key: "Warden", label: "Wardens", icon: UserCheck },
  { key: "ChiefWarden", label: "Chief Warden", icon: Crown },
];


const HOSTEL_ROLES = ["Caretaker", "Warden"];

// Roles that sign leave approvals, so their signatures can need an admin reset.
const SIGNING_STAFF_ROLES = ["Caretaker", "Warden", "ChiefWarden"];

const ROLE_LABELS = {
  Student: "Student",
  Guard: "Guard",
  Caretaker: "Caretaker",
  Warden: "Warden",
  ChiefWarden: "Chief Warden",
};

const ROLE_PLURALS = {
  Student: "students",
  Guard: "guards",
  Caretaker: "caretakers",
  Warden: "wardens",
  ChiefWarden: "Chief Wardens",
};

const CAMPUS_TONE = {
  Inside: "bg-emerald-100 text-emerald-700",
  Outside: "bg-amber-100 text-amber-700",
  OnLeave: "bg-purple-100 text-purple-700",
  Overdue: "bg-rose-100 text-rose-700",
  DayScholar: "bg-sky-100 text-sky-700",
};

const formatDay = (iso) =>
  iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "—";

const formatWhen = (iso) =>
  iso ? new Date(iso).toLocaleString("en-US", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

// A caretaker oversees one specific hostel (managedHostel).
// One caretaker account per hostel; taken hostels drop out of the Add/Assign pickers.
const HOSTEL_OPTIONS = HOSTELS.map((h) => ({ value: h.name, label: h.name, gender: h.gender }));

// Values must match what registration and the student self-edit form store
// ("1st".."4th", "M.Tech", ...); the backend matches year exactly (case-insensitive),
// so a "3rd Year" filter would find none of the "3rd" rows.
const ACADEMIC_YEARS = [
  { value: "1st", label: "1st Year" },
  { value: "2nd", label: "2nd Year" },
  { value: "3rd", label: "3rd Year" },
  { value: "4th", label: "4th Year" },
  { value: "5th", label: "5th Year" },
  { value: "M.Tech", label: "M.Tech" },
  { value: "MCA", label: "MCA" },
  { value: "PhD", label: "PhD" },
  { value: "Graduated", label: "Graduated" },
];

const DEPARTMENTS = [
  "CSE",
  "ECE",
  "EE",
  "ME",
  "CE",
  "Architecture",
];

const CAMPUS_STATUS_OPTIONS = [
  { value: "ALL", label: "All Statuses" },
  { value: "Inside", label: "Inside" },
  { value: "Outside", label: "Outside (outing)" },
  { value: "OnLeave", label: "On leave" },
  { value: "Overdue", label: "Overdue" },
  // Not a campus status: day scholars are never inside/outside, so they are their own bucket.
  { value: "DayScholar", label: "Day scholars" },
];

export default function PeopleView() {
  const [role, setRole] = useState("Student");
  const [people, setPeople] = useState([]);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [filterHostel, setFilterHostel] = useState("ALL");
  const [filterYear, setFilterYear] = useState("ALL");
  const [filterDept, setFilterDept] = useState("ALL");
  const [filterStatus, setFilterStatus] = useState("ALL");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [totalCount, setTotalCount] = useState(null);
  const [isTruncated, setIsTruncated] = useState(false);

  // --- Student direct edit modal ---
  const [editStudentTarget, setEditStudentTarget] = useState(null);
  const [editStudentForm, setEditStudentForm] = useState({
    name: "",
    studentId: "",
    department: "",
    year: "",
    roomNumber: "",
    hostelName: "",
    residency: RESIDENCY.HOSTEL,
    gender: "",
    phoneNumber: "",
    guardianPhoneNumber: "",
    email: "",
  });
  const [editStudentSaving, setEditStudentSaving] = useState(false);
  const [editStudentError, setEditStudentError] = useState("");

  // --- Delete student modal ---
  const [deleteTarget, setDeleteTarget] = useState(null); // the student, or null
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  // --- Photo & signature ---
  // Users cannot change either once set (a student swapping in a friend's face is how
  // outings were taken in someone else's name). The admin's only lever is a reset, which
  // clears it so the owner uploads a fresh one that locks again.
  const [mediaTarget, setMediaTarget] = useState(null);
  const [mediaPhoto, setMediaPhoto] = useState(null);
  const [mediaPhotoLoading, setMediaPhotoLoading] = useState(false);
  const [mediaBusy, setMediaBusy] = useState("");
  const [mediaMsg, setMediaMsg] = useState("");

  // --- Annual profile-update window ---
  // Students edit their own details every 1 July and lock themselves on save; there is no
  // per-student unlock and no batch promote. The admin can only reopen or close it for everyone.
  const [profileWindow, setProfileWindow] = useState(null);
  const [reopening, setReopening] = useState(false);
  const [closing, setClosing] = useState(false);

  // Debounce search input so backend isn't hammered on every keypress
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ role });
      if (debouncedSearch.trim()) params.set("search", debouncedSearch.trim());
      if (role === "Student") {
        if (filterHostel && filterHostel !== "ALL") params.set("hostelName", filterHostel);
        if (filterYear && filterYear !== "ALL") params.set("year", filterYear);
        if (filterDept && filterDept !== "ALL") params.set("department", filterDept);
        if (filterStatus && filterStatus !== "ALL") params.set("campusStatus", filterStatus);
      }
      const { data, headers } = await apiFetchWithHeaders(`/admin/users?${params.toString()}`);
      setPeople(data);
      
      const total = headers.get("X-Total-Count");
      const truncated = headers.get("X-Truncated") === "true";
      setTotalCount(total ? parseInt(total, 10) : null);
      setIsTruncated(truncated);
      
      setError("");
    } catch (err) {
      setError(err.message || "Could not load users");
    } finally {
      setLoading(false);
    }
  }, [role, debouncedSearch, filterHostel, filterYear, filterDept, filterStatus]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const loadProfileWindow = useCallback(async () => {
    try {
      setProfileWindow(await apiFetch("/admin/profile-window"));
    } catch {
      // Informational panel only; the roster still works without it.
      setProfileWindow(null);
    }
  }, []);

  useEffect(() => {
    if (role !== "Student") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadProfileWindow();
  }, [role, loadProfileWindow]);

  const visible = people;

  const openEditStudent = (student) => {
    setEditStudentTarget(student);
    setEditStudentForm({
      name: student.name || "",
      studentId: student.studentId || "",
      department: student.department || "",
      year: student.year || "",
      roomNumber: student.roomNumber || "",
      hostelName: student.hostelName || "",
      residency: student.residency || RESIDENCY.HOSTEL,
      gender: student.gender || "",
      phoneNumber: student.phoneNumber || "",
      guardianPhoneNumber: student.guardianPhoneNumber || "",
      email: student.email || "",
    });
    setEditStudentError("");
  };

  const handleSaveStudentEdit = async (e) => {
    e.preventDefault();
    if (!editStudentTarget) return;
    setEditStudentSaving(true);
    setEditStudentError("");
    try {
      // A day scholar's gender is their own; a hostel student's comes from the hostel, so
      // it is only sent for a day scholar. Hostel and room go blank for one.
      const { gender, ...rest } = editStudentForm;
      const body = rest.residency === RESIDENCY.DAY_SCHOLAR
        ? { ...rest, gender, hostelName: "", roomNumber: "" }
        : rest;
      await apiFetch(`/admin/students/${editStudentTarget._id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setSuccessMsg(`Details updated for ${editStudentForm.name}.`);
      setEditStudentTarget(null);
      await load();
      setTimeout(() => setSuccessMsg(""), 4000);
    } catch (err) {
      setEditStudentError(err.message || "Failed to update student.");
    } finally {
      setEditStudentSaving(false);
    }
  };

  const confirmDeleteStudent = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError("");
    try {
      const res = await apiFetch(`/admin/students/${deleteTarget._id}`, { method: "DELETE" });
      setDeleteTarget(null);
      setSuccessMsg(res.message || `${deleteTarget.name}'s account was deleted.`);
      setTimeout(() => setSuccessMsg(""), 5000);
      await Promise.all([load(), loadProfileWindow()]);
    } catch (err) {
      setDeleteError(err.message || "Could not delete the account.");
    } finally {
      setDeleting(false);
    }
  };

  const openMedia = async (person) => {
    setMediaTarget(person);
    setMediaPhoto(null);
    setMediaMsg("");
    if (person.role !== "Student" || !person.hasPhoto) return;
    setMediaPhotoLoading(true);
    try {
      const { photo } = await apiFetch(`/admin/users/${person._id}/photo`);
      setMediaPhoto(photo || null);
    } catch {
      // Preview only; the reset still works without it.
    } finally {
      setMediaPhotoLoading(false);
    }
  };

  const resetMedia = async (kind) => {
    if (!mediaTarget) return;
    const label = kind === "photo" ? "profile photo" : "signature";
    if (!window.confirm(
      `Reset ${mediaTarget.name}'s ${label}?\n\nIt is deleted now. They will be asked to upload a new one, which locks again once saved. Verify their identity in person first.`
    )) return;
    setMediaBusy(kind);
    setMediaMsg("");
    try {
      const res = await apiFetch(`/admin/users/${mediaTarget._id}/${kind}`, { method: "DELETE" });
      const flag = kind === "photo" ? "hasPhoto" : "hasSignature";
      setMediaTarget((t) => (t ? { ...t, [flag]: false } : t));
      setPeople((list) => list.map((u) => (u._id === mediaTarget._id ? { ...u, [flag]: false } : u)));
      if (kind === "photo") setMediaPhoto(null);
      setSuccessMsg(res.message || `The ${label} was reset.`);
      setTimeout(() => setSuccessMsg(""), 5000);
    } catch (err) {
      setMediaMsg(err.message || `Could not reset the ${label}.`);
    } finally {
      setMediaBusy("");
    }
  };

  const reopenForAll = async () => {
    if (!window.confirm(
      "Open profile editing for ALL students now?\n\nEvery student will be able to update their year, hostel, room and contacts once. Each profile locks again as soon as that student saves."
    )) return;
    setReopening(true);
    setError("");
    try {
      const res = await apiFetch("/admin/profile-window/reopen", { method: "POST" });
      setSuccessMsg(res.message || "Profile editing reopened for all students.");
      await Promise.all([load(), loadProfileWindow()]);
      setTimeout(() => setSuccessMsg(""), 5000);
    } catch (err) {
      setError(err.message || "Could not reopen profile editing.");
    } finally {
      setReopening(false);
    }
  };

  const closeForAll = async () => {
    if (!window.confirm(
      "Lock profile editing for ALL students now?\n\nNo student will be able to change their year, hostel, room or contacts until it opens again on 1 July, or until you reopen it."
    )) return;
    setClosing(true);
    setError("");
    try {
      const res = await apiFetch("/admin/profile-window/close", { method: "POST" });
      setSuccessMsg(res.message || "Profile editing locked for all students.");
      await Promise.all([load(), loadProfileWindow()]);
      setTimeout(() => setSuccessMsg(""), 5000);
    } catch (err) {
      setError(err.message || "Could not lock profile editing.");
    } finally {
      setClosing(false);
    }
  };

  const resetFilters = () => {
    setSearch("");
    setFilterHostel("ALL");
    setFilterYear("ALL");
    setFilterDept("ALL");
    setFilterStatus("ALL");
  };

  const hasActiveFilters = search || filterHostel !== "ALL" || filterYear !== "ALL" || filterDept !== "ALL" || filterStatus !== "ALL";

  // Only staff are provisioned here; students self-register.
  const isStaffTab = role === "Guard" || role === "Caretaker" || role === "Warden" || role === "ChiefWarden";
  const isHostelRole = HOSTEL_ROLES.includes(role);
  // Wardens and the Chief Warden sign in with their college Google account: they are
  // added by email and have no ID or PIN.
  const isGoogleRole = role === "Warden" || role === "ChiefWarden";

  // One caretaker per hostel. Wardens have no such limit (warden + assistant wardens).
  const isOnePerHostel = role === "Caretaker";
  const takenHostels = useMemo(() => {
    if (!isOnePerHostel) return new Set();
    return new Set(people.map((p) => p.managedHostel).filter(Boolean));
  }, [isOnePerHostel, people]);
  const allHostelsTaken = isOnePerHostel && takenHostels.size >= HOSTEL_OPTIONS.length;

  const chiefWardenExists = role === "ChiefWarden" && people.length > 0;
  const addDisabled = allHostelsTaken || chiefWardenExists;

  // --- Add staff modal ---
  const emptyAddForm = { name: "", staffId: "", email: "", pin: "", phoneNumber: "", managedHostel: "" };
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState(emptyAddForm);
  const [busy, setBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState("");

  // --- Reset PIN modal ---
  const [resetTarget, setResetTarget] = useState(null); // the staff member, or null
  const [resetPin, setResetPin] = useState("");

  // --- Assign hostel modal (caretaker gender scope) ---
  const [scopeTarget, setScopeTarget] = useState(null); // the caretaker, or null
  const [scopeValue, setScopeValue] = useState("");

  // --- Edit staff details modal ---
  const [editStaffTarget, setEditStaffTarget] = useState(null);
  const [editStaffForm, setEditStaffForm] = useState({ name: "", phoneNumber: "", email: "" });
  const [editStaffSaving, setEditStaffSaving] = useState(false);
  const [editStaffError, setEditStaffError] = useState("");

  const openAdd = () => {
    setAddForm(emptyAddForm);
    setActionMsg("");
    setShowAdd(true);
  };

  const submitAdd = async (e) => {
    e.preventDefault();
    setBusy(true);
    setActionMsg("");
    try {
      await apiFetch("/admin/staff", {
        method: "POST",
        body: JSON.stringify({
          name: addForm.name,
          role, // the currently selected tab: "Guard", "Caretaker", "Warden", or "ChiefWarden"
          ...(isGoogleRole
            ? { email: addForm.email }
            : { staffId: addForm.staffId, pin: addForm.pin }),
          phoneNumber: addForm.phoneNumber,

          ...(isHostelRole ? { managedHostel: addForm.managedHostel } : {}),
        }),
      });
      setShowAdd(false);
      await load();
    } catch (err) {
      setActionMsg(err.message || "Could not create the account.");
    } finally {
      setBusy(false);
    }
  };

  const submitResetPin = async (e) => {
    e.preventDefault();
    if (!resetTarget) return;
    setBusy(true);
    setActionMsg("");
    try {
      await apiFetch(`/admin/staff/${resetTarget._id}/pin`, {
        method: "PATCH",
        body: JSON.stringify({ pin: resetPin }),
      });
      setResetTarget(null);
      setResetPin("");
      await load();
    } catch (err) {
      setActionMsg(err.message || "Could not reset the PIN.");
    } finally {
      setBusy(false);
    }
  };

  const submitScope = async (e) => {
    e.preventDefault();
    if (!scopeTarget) return;
    setBusy(true);
    setActionMsg("");
    try {
      await apiFetch(`/admin/staff/${scopeTarget._id}/scope`, {
        method: "PATCH",
        body: JSON.stringify({ managedHostel: scopeValue }),
      });
      setScopeTarget(null);
      setScopeValue("");
      await load();
    } catch (err) {
      setActionMsg(err.message || "Could not update the scope.");
    } finally {
      setBusy(false);
    }
  };

  const removePerson = async (person) => {
    if (!window.confirm(`Remove ${person.name}? This permanently deletes their ${ROLE_LABELS[role].toLowerCase()} account.`)) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/admin/staff/${person._id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err.message || "Could not remove the account.");
    } finally {
      setBusy(false);
    }
  };

  const openEditStaff = (person) => {
    setEditStaffTarget(person);
    setEditStaffForm({
      name: person.name || "",
      phoneNumber: person.phoneNumber || "",
      email: person.email || "",
    });
    setEditStaffError("");
  };

  const handleSaveStaffEdit = async (e) => {
    e.preventDefault();
    if (!editStaffTarget) return;
    setEditStaffSaving(true);
    setEditStaffError("");
    try {
      const body = { name: editStaffForm.name, phoneNumber: editStaffForm.phoneNumber };
      // Email is only sent for Google-sign-in roles (Warden, ChiefWarden) — backend enforces this.
      if (isGoogleRole) body.email = editStaffForm.email;
      await apiFetch(`/admin/staff/${editStaffTarget._id}/details`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setSuccessMsg(`Details updated for ${editStaffForm.name}.`);
      setEditStaffTarget(null);
      await load();
      setTimeout(() => setSuccessMsg(""), 4000);
    } catch (err) {
      setEditStaffError(err.message || "Failed to update details.");
    } finally {
      setEditStaffSaving(false);
    }
  };

  return (
    <section className="space-y-4 sm:space-y-5">
      {/* Search & Filter Toolbar */}
      <div className="rounded-2xl border border-white/70 bg-white/80 p-3 shadow-sm backdrop-blur sm:rounded-3xl sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-100 text-indigo-600 sm:h-12 sm:w-12 sm:rounded-2xl">
              <Users className="h-5 w-5 sm:h-6 sm:w-6" />
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900 sm:text-lg">People &amp; Status</h2>
              <p className="text-xs text-slate-600 sm:text-sm">
                {isTruncated 
                  ? (search ? `Showing ${visible.length} matches in newest ${people.length} of ${totalCount}` : `Showing newest ${people.length} of ${totalCount}`)
                  : (search || hasActiveFilters ? `Showing ${visible.length} filtered results` : `Total ${totalCount ?? visible.length}`)} {ROLE_PLURALS[role]}
              </p>
            </div>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="relative min-w-0 flex-1 sm:flex-none">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={role === "Student" ? "Search name / roll / email / room / phone..." : "Search name / id / email..."}
                className="w-full rounded-full border border-slate-200 bg-white py-2 pl-9 pr-4 text-sm text-slate-700 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none sm:w-64"
              />
            </div>
            {isStaffTab && (
              <button
                onClick={openAdd}
                disabled={addDisabled}
                title={allHostelsTaken ? `Every hostel already has a ${role.toLowerCase()} account.` : chiefWardenExists ? "Only one Chief Warden account is allowed." : undefined}
                className="inline-flex shrink-0 items-center gap-2 rounded-full bg-gradient-to-r from-indigo-600 to-cyan-500 px-4 py-2 text-sm font-bold text-white shadow transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                <UserPlus className="h-4 w-4" /> Add {ROLE_LABELS[role]}
              </button>
            )}
          </div>
        </div>

        {/* Extended filters row for Students */}
        {role === "Student" && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs">
            <div className="flex items-center gap-1.5 text-slate-500 font-semibold shrink-0">
              <Filter className="h-3.5 w-3.5 text-indigo-500" /> Filters:
            </div>
            {/* Hostel filter */}
            <select
              value={filterHostel}
              onChange={(e) => setFilterHostel(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 focus:border-indigo-400 focus:outline-none cursor-pointer"
            >
              <option value="ALL">All Hostels</option>
              {HOSTELS.map((h) => (
                <option key={h.name} value={h.name}>{h.name}</option>
              ))}
            </select>

            {/* Year filter */}
            <select
              value={filterYear}
              onChange={(e) => setFilterYear(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 focus:border-indigo-400 focus:outline-none cursor-pointer"
            >
              <option value="ALL">All Years</option>
              {ACADEMIC_YEARS.map((y) => (
                <option key={y.value} value={y.value}>{y.label}</option>
              ))}
            </select>

            {/* Department filter */}
            <select
              value={filterDept}
              onChange={(e) => setFilterDept(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 focus:border-indigo-400 focus:outline-none cursor-pointer"
            >
              <option value="ALL">All Depts</option>
              {DEPARTMENTS.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>

            {/* Campus Status filter */}
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 focus:border-indigo-400 focus:outline-none cursor-pointer"
            >
              {CAMPUS_STATUS_OPTIONS.map((s) => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>

            {hasActiveFilters && (
              <button
                onClick={resetFilters}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-600 font-semibold hover:bg-slate-100 cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" /> Clear
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5 sm:gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => { setRole(t.key); setSearch(""); }}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition sm:gap-2 sm:px-4 sm:py-2 sm:text-sm ${
              role === t.key ? "bg-gradient-to-r from-indigo-600 to-cyan-500 text-white shadow" : "bg-white text-slate-500 hover:bg-slate-100"
            }`}
          >
            <t.icon className="h-4 w-4" /> {t.label}
          </button>
        ))}
      </div>

      {successMsg && (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800 shadow-sm animate-in fade-in">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          {successMsg}
        </div>
      )}

      {error && <p className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">{error}</p>}

      {role === "Student" && profileWindow && profileWindow.open === false && (
        <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-2.5">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
            <div className="min-w-0 text-sm">
              <p className="font-bold text-slate-900">
                Profile updates locked by admin on {formatDay(profileWindow.closedAt)}
              </p>
              <p className="text-xs text-slate-600">
                No student can edit their details. Opens again automatically on {formatDay(profileWindow.nextAnnualOpen)}, or when you reopen it.
              </p>
            </div>
          </div>
          <button
            onClick={reopenForAll}
            disabled={reopening}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full border border-emerald-300 bg-white px-4 py-2 text-xs font-bold text-emerald-800 transition hover:bg-emerald-50 disabled:opacity-60 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" /> {reopening ? "Reopening…" : "Reopen for all"}
          </button>
        </div>
      )}

      {role === "Student" && profileWindow && profileWindow.open !== false && (
        <div className="flex flex-col gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/60 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-2.5">
            <Unlock className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <div className="min-w-0 text-sm">
              <p className="font-bold text-slate-900">
                Profile update window opened {formatDay(profileWindow.windowStart)}
                {profileWindow.openedBy === "admin" ? " (reopened by admin)" : ""}
              </p>
              <p className="text-xs text-slate-600">
                {profileWindow.pendingStudents} of {profileWindow.totalStudents} students have not updated yet.
                {" "}Opens again automatically on {formatDay(profileWindow.nextAnnualOpen)}; each profile locks once the student saves.
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <button
              onClick={closeForAll}
              disabled={closing || reopening}
              className="inline-flex items-center justify-center gap-1.5 rounded-full border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              <Lock className="h-3.5 w-3.5" /> {closing ? "Locking…" : "Lock for all"}
            </button>
            <button
              onClick={reopenForAll}
              disabled={reopening || closing}
              className="inline-flex items-center justify-center gap-1.5 rounded-full border border-emerald-300 bg-white px-4 py-2 text-xs font-bold text-emerald-800 transition hover:bg-emerald-50 disabled:opacity-60 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" /> {reopening ? "Reopening…" : "Reopen for all"}
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin" /> Loading {ROLE_PLURALS[role]}…
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-200 bg-white py-16 text-center">
          <Users className="mx-auto h-10 w-10 text-slate-300" />
          <p className="mt-3 font-semibold text-slate-700">No {ROLE_PLURALS[role]} found</p>
          <p className="text-sm text-slate-400">
            {hasActiveFilters ? "Try clearing filters or search term to see more results." : "They will appear here once registered."}
          </p>
          {hasActiveFilters && (
            <button
              onClick={resetFilters}
              className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-4 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" /> Reset Filters
            </button>
          )}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
          {visible.map((p) => (
            <article key={p._id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:rounded-3xl sm:p-5">
              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-cyan-400 font-bold text-white">
                  {getInitials(p.name)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold text-slate-900">{p.name}</p>
                  <p className="truncate text-xs text-slate-500">{p.studentId || p.email}</p>
                </div>
                {role === "Student" && (
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${CAMPUS_TONE[isDayScholar(p) ? "DayScholar" : p.campusStatus] || CAMPUS_TONE.Inside}`}>
                      {isDayScholar(p) ? "Day scholar" : p.campusStatus === "OnLeave" ? "On leave" : p.campusStatus || "Inside"}
                    </span>
                    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      p.profileUnlocked ? "bg-amber-100 text-amber-700 border border-amber-200" : "bg-slate-100 text-slate-500"
                    }`}>
                      {p.profileUnlocked ? <Unlock className="h-2.5 w-2.5" /> : <Lock className="h-2.5 w-2.5" />}
                      {p.profileUnlocked ? "Update pending" : "Locked"}
                    </span>
                  </div>
                )}
                {role === "Guard" && (
                  <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${p.onDuty ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
                    <CircleDot className="h-3 w-3" /> {p.onDuty ? "On Duty" : "Off Duty"}
                  </span>
                )}
                {role === "Caretaker" && (
                  <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${p.managedHostel ? "bg-indigo-100 text-indigo-700" : "bg-amber-100 text-amber-700"}`}>
                    {p.managedHostel || "No hostel"}
                  </span>
                )}
                {role === "Warden" && (
                  <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${p.managedHostel ? "bg-purple-100 text-purple-700" : "bg-amber-100 text-amber-700"}`}>
                    {p.managedHostel || "No hostel"}
                  </span>
                )}
                {role === "ChiefWarden" && (
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700">
                    All hostels
                  </span>
                )}
              </div>

              <div className="mt-4 space-y-2 text-sm text-slate-600">
                {(p.department || p.year) && (
                  <p className="flex items-center gap-2">
                    <GraduationCap className="h-4 w-4 text-slate-400 shrink-0" />
                    <span className="truncate">{[p.department, p.year].filter(Boolean).join(" · ")}</span>
                  </p>
                )}
                {(p.hostelName || p.roomNumber) && (
                  <p className="flex items-center gap-2">
                    <DoorOpen className="h-4 w-4 text-slate-400 shrink-0" />
                    <span className="truncate">{[p.hostelName, p.roomNumber && `Room ${p.roomNumber}`].filter(Boolean).join(" · ")}</span>
                  </p>
                )}
                {p.email && (
                  <p className="flex items-center gap-2 truncate">
                    <Mail className="h-4 w-4 shrink-0 text-slate-400" />
                    <span className="truncate">{p.email}</span>
                  </p>
                )}
                {p.phoneNumber && (
                  <p className="flex items-center gap-2">
                    <Phone className="h-4 w-4 shrink-0 text-slate-400" /> {p.phoneNumber}
                  </p>
                )}
                {p.guardianPhoneNumber && (
                  <p className="flex items-center gap-2 text-xs text-slate-500">
                    <Phone className="h-4 w-4 shrink-0 text-indigo-400" />
                    <span className="truncate">Parent: {p.guardianPhoneNumber}</span>
                  </p>
                )}
              </div>

              <div className="mt-4 border-t border-slate-100 pt-3 text-[11px] font-medium text-slate-400">
                {role === "Student"
                  ? `Last seen ${formatWhen(p.lastSeenAt)}`
                  : `Last active ${formatWhen(p.lastActiveAt)}`}
              </div>

              {role === "Student" && (!p.hasPhoto || !p.hasSignature) && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {!p.hasPhoto && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                      <Camera className="h-2.5 w-2.5" /> No photo
                    </span>
                  )}
                  {!p.hasSignature && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-700">
                      <PenLine className="h-2.5 w-2.5" /> No signature
                    </span>
                  )}
                </div>
              )}

              {role === "Student" && (
                <div className="mt-3 flex gap-2">
                  <button
                    onClick={() => openEditStudent(p)}
                    disabled={busy}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
                  >
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </button>
                  <button
                    onClick={() => openMedia(p)}
                    disabled={busy}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                  >
                    <Camera className="h-3.5 w-3.5" /> Photo &amp; Sign
                  </button>
                  <button
                    onClick={() => { setDeleteTarget(p); setDeleteError(""); }}
                    disabled={busy}
                    aria-label={`Delete ${p.name}'s account`}
                    title="Delete account"
                    className="inline-flex shrink-0 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-rose-600 transition hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {SIGNING_STAFF_ROLES.includes(role) && (
                <button
                  onClick={() => openMedia(p)}
                  disabled={busy}
                  className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                >
                  <PenLine className="h-3.5 w-3.5" /> Signature {p.hasSignature ? "" : "(not set up)"}
                </button>
              )}

              {isHostelRole && (
                <button
                  onClick={() => { setScopeTarget(p); setScopeValue(p.managedHostel || ""); setActionMsg(""); }}
                  disabled={busy}
                  className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-600 transition hover:bg-indigo-100 disabled:opacity-50"
                >
                  <UserCog className="h-3.5 w-3.5" /> {p.managedHostel ? "Change hostel" : "Assign hostel"}
                </button>
              )}

              {isStaffTab && (
                <div className="mt-3 flex gap-2">
                  <button
                    onClick={() => openEditStaff(p)}
                    disabled={busy}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
                  >
                    <Pencil className="h-3.5 w-3.5" /> Edit Details
                  </button>
                  {/* Google sign-in accounts have no PIN; removing the account revokes access. */}
                  {!isGoogleRole && <button
                    onClick={() => { setResetTarget(p); setResetPin(""); setActionMsg(""); }}
                    disabled={busy}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
                  >
                    <KeyRound className="h-3.5 w-3.5" /> Reset PIN
                  </button>}
                  <button
                    onClick={() => removePerson(p)}
                    disabled={busy}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-600 transition hover:bg-rose-100 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Remove
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {/* Add staff modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm">
          <div className="max-h-[calc(100vh-2rem)] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                <UserPlus className="h-5 w-5 text-indigo-600" /> Add {ROLE_LABELS[role]}
              </h3>
              <button onClick={() => setShowAdd(false)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              {isGoogleRole
                ? `Add a ${ROLE_LABELS[role].toLowerCase()} by their college email. They sign in on the ${ROLE_LABELS[role].toLowerCase()} page with "Sign in with Google" using that email. There is no ID or PIN to share.`
                : `Create a ${ROLE_LABELS[role].toLowerCase()} account. They sign in on the ${ROLE_LABELS[role].toLowerCase()} page with the ID and PIN you set here.`}
            </p>

            {actionMsg && (
              <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">{actionMsg}</p>
            )}

            <form onSubmit={submitAdd} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Full Name</label>
                <input
                  value={addForm.name}
                  onChange={(e) => setAddForm((f) => ({ ...f, name: e.target.value }))}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none"
                  required
                />
              </div>
              {isGoogleRole ? (
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">College Email</label>
                  <input
                    type="email"
                    value={addForm.email}
                    onChange={(e) => setAddForm((f) => ({ ...f, email: e.target.value }))}
                    placeholder="E.g. rakeshk.me@nitp.ac.in"
                    pattern="[^@\s]+@nitp\.ac\.in"
                    title="A college email ending in @nitp.ac.in"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none"
                    required
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">{ROLE_LABELS[role]} ID</label>
                  <input
                    value={addForm.staffId}
                    onChange={(e) => setAddForm((f) => ({ ...f, staffId: e.target.value }))}
                    placeholder={role === "Guard" ? "E.g. GRD001" : "E.g. CTK001"}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none"
                    required
                  />
                </div>
              )}
              {isHostelRole && (
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Hostel</label>
                  <select
                    value={addForm.managedHostel}
                    onChange={(e) => setAddForm((f) => ({ ...f, managedHostel: e.target.value }))}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
                    required
                  >
                    <option value="" disabled>Select hostel…</option>
                    {/* Only hostels without an account of THIS role yet; grouped by boys'/girls'. */}
                    {["Male", "Female"].map((g) => {
                      const opts = HOSTEL_OPTIONS.filter((h) => h.gender === g && !takenHostels.has(h.value));
                      if (opts.length === 0) return null;
                      return (
                        <optgroup key={g} label={HOSTEL_GENDER_LABEL[g]}>
                          {opts.map((h) => (
                            <option key={h.value} value={h.value}>{h.label}</option>
                          ))}
                        </optgroup>
                      );
                    })}
                  </select>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {role === "Warden"
                      ? "A hostel can have several wardens (warden and assistant wardens). They rank above the caretaker: any of them can decide the requests the caretaker forwards up, and that decision is final."
                      : "Each hostel has one caretaker login. This account will only see and manage students of the selected hostel."}
                  </p>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                {!isGoogleRole && <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Initial PIN</label>
                  <input
                    value={addForm.pin}
                    onChange={(e) => setAddForm((f) => ({ ...f, pin: e.target.value }))}
                    placeholder="Min 4 chars"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none"
                    required
                  />
                </div>}
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Phone (optional)</label>
                  <input
                    value={addForm.phoneNumber}
                    onChange={(e) => setAddForm((f) => ({ ...f, phoneNumber: e.target.value }))}
                    placeholder="10-digit"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-600 transition hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex-1 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-500 px-4 py-2.5 text-sm font-bold text-white shadow transition hover:brightness-110 disabled:opacity-60"
                >
                  {busy ? "Creating…" : `Create ${ROLE_LABELS[role]}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset PIN modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm">
          <div className="max-h-[calc(100vh-2rem)] w-full max-w-sm overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                <KeyRound className="h-5 w-5 text-indigo-600" /> Reset PIN
              </h3>
              <button onClick={() => setResetTarget(null)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              Set a new PIN for <span className="font-semibold text-slate-700">{resetTarget.name}</span>. They&apos;ll set up Quick Login again on next login.
            </p>

            {actionMsg && (
              <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">{actionMsg}</p>
            )}

            <form onSubmit={submitResetPin} className="mt-4 space-y-3">
              <input
                value={resetPin}
                onChange={(e) => setResetPin(e.target.value)}
                placeholder="New PIN (min 4 chars)"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none"
                required
              />
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-600 transition hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex-1 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-500 px-4 py-2.5 text-sm font-bold text-white shadow transition hover:brightness-110 disabled:opacity-60"
                >
                  {busy ? "Resetting…" : "Reset PIN"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign scope modal (caretaker/warden hostel) */}
      {scopeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm">
          <div className="max-h-[calc(100vh-2rem)] w-full max-w-sm overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                <UserCog className="h-5 w-5 text-indigo-600" /> Assign Hostel
              </h3>
              <button onClick={() => setScopeTarget(null)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              Choose which hostel <span className="font-semibold text-slate-700">{scopeTarget.name}</span> oversees.{" "}
              {scopeTarget.role === "Warden"
                ? "They will decide the requests that hostel's caretaker forwards up to them."
                : "They will only see and manage students of that hostel."}
            </p>

            {actionMsg && (
              <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">{actionMsg}</p>
            )}

            <form onSubmit={submitScope} className="mt-4 space-y-3">
              <select
                value={scopeValue}
                onChange={(e) => setScopeValue(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
                required
              >
                <option value="" disabled>Select hostel…</option>
                {["Male", "Female"].map((g) => {
                  const opts = HOSTEL_OPTIONS.filter(
                    (h) => h.gender === g && (!takenHostels.has(h.value) || h.value === scopeTarget.managedHostel)
                  );
                  if (opts.length === 0) return null;
                  return (
                    <optgroup key={g} label={HOSTEL_GENDER_LABEL[g]}>
                      {opts.map((h) => (
                        <option key={h.value} value={h.value}>{h.label}</option>
                      ))}
                    </optgroup>
                  );
                })}
              </select>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setScopeTarget(null)}
                  className="flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-600 transition hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex-1 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-500 px-4 py-2.5 text-sm font-bold text-white shadow transition hover:brightness-110 disabled:opacity-60"
                >
                  {busy ? "Saving…" : "Save hostel"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Photo & signature reset modal */}
      {mediaTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm">
          <div className="max-h-[calc(100vh-2rem)] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                <Lock className="h-5 w-5 text-indigo-600" />
                {mediaTarget.role === "Student" ? "Photo & Signature" : "Signature"}
              </h3>
              <button onClick={() => setMediaTarget(null)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 cursor-pointer">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              <span className="font-semibold text-slate-800">{mediaTarget.name}</span> cannot change{" "}
              {mediaTarget.role === "Student" ? "these" : "this"} once saved. Resetting deletes the current one so they
              can upload a new one, which locks again.
            </p>

            {mediaMsg && (
              <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">{mediaMsg}</p>
            )}

            <div className="mt-4 space-y-3">
              {mediaTarget.role === "Student" && (
                <div className="flex items-center gap-4 rounded-2xl border border-slate-200 p-3">
                  <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-slate-100 text-slate-400">
                    {mediaPhotoLoading ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : mediaPhoto ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={mediaPhoto} alt={mediaTarget.name} className="h-full w-full object-cover" />
                    ) : (
                      <Camera className="h-6 w-6" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-slate-900">Profile photo</p>
                    <p className="text-xs text-slate-500">{mediaTarget.hasPhoto ? "On file, locked" : "Not uploaded; the student is prompted to add one"}</p>
                    <button
                      onClick={() => resetMedia("photo")}
                      disabled={!mediaTarget.hasPhoto || Boolean(mediaBusy)}
                      className="mt-2 inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-600 transition hover:bg-rose-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> {mediaBusy === "photo" ? "Resetting…" : "Reset photo"}
                    </button>
                  </div>
                </div>
              )}

              <div className="flex items-center gap-4 rounded-2xl border border-slate-200 p-3">
                <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                  <PenLine className="h-6 w-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-slate-900">Signature</p>
                  <p className="text-xs text-slate-500">{mediaTarget.hasSignature ? "On file, locked" : "Not set up; they are asked for one when needed"}</p>
                  <button
                    onClick={() => resetMedia("signature")}
                    disabled={!mediaTarget.hasSignature || Boolean(mediaBusy)}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-600 transition hover:bg-rose-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> {mediaBusy === "signature" ? "Resetting…" : "Reset signature"}
                  </button>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setMediaTarget(null)}
              className="mt-5 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-600 transition hover:bg-slate-50 cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* Edit Student Modal */}
      {editStudentTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm">
          <div className="max-h-[calc(100vh-2rem)] w-full max-w-lg overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                <Pencil className="h-5 w-5 text-indigo-600" /> Edit Student Details
              </h3>
              <button onClick={() => setEditStudentTarget(null)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 cursor-pointer">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              Update official academic, hostel, and contact details for <span className="font-semibold text-slate-800">{editStudentTarget.name}</span>.
            </p>

            {editStudentError && (
              <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">{editStudentError}</p>
            )}

            <form onSubmit={handleSaveStudentEdit} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Full Name</label>
                  <input
                    value={editStudentForm.name}
                    onChange={(e) => setEditStudentForm((f) => ({ ...f, name: e.target.value }))}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Roll Number (Student ID)</label>
                  <input
                    value={editStudentForm.studentId}
                    onChange={(e) => setEditStudentForm((f) => ({ ...f, studentId: e.target.value }))}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Academic Year</label>
                  <select
                    value={editStudentForm.year}
                    onChange={(e) => setEditStudentForm((f) => ({ ...f, year: e.target.value }))}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none cursor-pointer"
                  >
                    <option value="">Select Year...</option>
                    {ACADEMIC_YEARS.map((y) => (
                      <option key={y.value} value={y.value}>{y.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Department / Branch</label>
                  <input
                    value={editStudentForm.department}
                    onChange={(e) => setEditStudentForm((f) => ({ ...f, department: e.target.value }))}
                    placeholder="E.g. CSE, ECE, ME"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Residency</label>
                  <select
                    value={editStudentForm.residency}
                    onChange={(e) => setEditStudentForm((f) => ({ ...f, residency: e.target.value }))}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none cursor-pointer"
                  >
                    <option value={RESIDENCY.HOSTEL}>Hostel resident</option>
                    <option value={RESIDENCY.DAY_SCHOLAR}>Day scholar (lives at home)</option>
                  </select>
                </div>
                {editStudentForm.residency === RESIDENCY.DAY_SCHOLAR && (
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Gender</label>
                    <select
                      value={editStudentForm.gender}
                      onChange={(e) => setEditStudentForm((f) => ({ ...f, gender: e.target.value }))}
                      className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none cursor-pointer"
                    >
                      <option value="">Select...</option>
                      <option value="Male">Male</option>
                      <option value="Female">Female</option>
                    </select>
                  </div>
                )}
              </div>

              {editStudentForm.residency !== RESIDENCY.DAY_SCHOLAR && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Hostel</label>
                  <select
                    value={editStudentForm.hostelName}
                    onChange={(e) => setEditStudentForm((f) => ({ ...f, hostelName: e.target.value }))}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none cursor-pointer"
                  >
                    <option value="">Select Hostel...</option>
                    {["Male", "Female"].map((g) => (
                      <optgroup key={g} label={HOSTEL_GENDER_LABEL[g]}>
                        {HOSTEL_OPTIONS.filter((h) => h.gender === g).map((h) => (
                          <option key={h.value} value={h.value}>{h.label}</option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Room Number</label>
                  <input
                    value={editStudentForm.roomNumber}
                    onChange={(e) => setEditStudentForm((f) => ({ ...f, roomNumber: e.target.value }))}
                    placeholder="E.g. 214"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Student Mobile</label>
                  <input
                    value={editStudentForm.phoneNumber}
                    onChange={(e) => setEditStudentForm((f) => ({ ...f, phoneNumber: e.target.value }))}
                    placeholder="10-digit number"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Parent / Guardian Mobile</label>
                  <input
                    value={editStudentForm.guardianPhoneNumber}
                    onChange={(e) => setEditStudentForm((f) => ({ ...f, guardianPhoneNumber: e.target.value }))}
                    placeholder="10-digit emergency contact"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Email Address</label>
                <input
                  type="email"
                  value={editStudentForm.email}
                  onChange={(e) => setEditStudentForm((f) => ({ ...f, email: e.target.value }))}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditStudentTarget(null)}
                  className="flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-600 transition hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editStudentSaving}
                  className="flex-1 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-500 px-4 py-2.5 text-sm font-bold text-white shadow transition hover:brightness-110 disabled:opacity-60 cursor-pointer"
                >
                  {editStudentSaving ? "Saving…" : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete student confirmation */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-student-title"
            aria-describedby="delete-student-desc"
            onKeyDown={(e) => { if (e.key === "Escape" && !deleting) setDeleteTarget(null); }}
            className="max-h-[calc(100vh-2rem)] w-full max-w-sm overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-center justify-between">
              <h3 id="delete-student-title" className="flex items-center gap-2 text-lg font-bold text-slate-900">
                <Trash2 className="h-5 w-5 text-rose-600" /> Delete student account?
              </h3>
              <button
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                aria-label="Close"
                className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-cyan-400 font-bold text-white">
                {getInitials(deleteTarget.name)}
              </div>
              <div className="min-w-0">
                <p className="truncate font-bold text-slate-900">{deleteTarget.name}</p>
                <p className="truncate text-xs text-slate-500">
                  {[deleteTarget.studentId, isDayScholar(deleteTarget) ? "Day scholar" : deleteTarget.hostelName].filter(Boolean).join(" · ")}
                </p>
              </div>
            </div>

            <div id="delete-student-desc" className="mt-4 space-y-2 text-sm text-slate-600">
              <p>
                This permanently deletes their profile, photo and signature, along with all their outings, leaves, gate logs and SOS alerts. <span className="font-semibold text-rose-700">It cannot be undone.</span>
              </p>
              <p>They can register again with the same email and roll number, and will start as inside campus.</p>
            </div>

            {deleteError && (
              <p role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">{deleteError}</p>
            )}

            <div className="mt-5 flex gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDeleteStudent}
                disabled={deleting}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-bold text-white shadow transition hover:bg-rose-700 disabled:opacity-60 cursor-pointer"
              >
                {deleting ? <><Loader2 className="h-4 w-4 animate-spin" /> Deleting…</> : "Delete account"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Staff Details modal */}
      {editStaffTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm">
          <div className="max-h-[calc(100vh-2rem)] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                <Pencil className="h-5 w-5 text-indigo-600" /> Edit {ROLE_LABELS[role]} Details
              </h3>
              <button onClick={() => setEditStaffTarget(null)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 cursor-pointer">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              Update contact details for <span className="font-semibold text-slate-800">{editStaffTarget.name}</span>.
            </p>

            {editStaffError && (
              <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">{editStaffError}</p>
            )}

            <form onSubmit={handleSaveStaffEdit} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Full Name</label>
                <input
                  value={editStaffForm.name}
                  onChange={(e) => setEditStaffForm((f) => ({ ...f, name: e.target.value }))}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">Phone Number <span className="normal-case font-normal text-slate-400">(optional)</span></label>
                <input
                  type="tel"
                  value={editStaffForm.phoneNumber}
                  onChange={(e) => setEditStaffForm((f) => ({ ...f, phoneNumber: e.target.value }))}
                  placeholder="10-digit mobile number"
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none"
                />
              </div>

              {/* Email is the login credential for Warden / ChiefWarden (Google sign-in) */}
              {isGoogleRole && (
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">College Email <span className="normal-case font-normal text-rose-500">(changes who can sign in)</span></label>
                  <input
                    type="email"
                    value={editStaffForm.email}
                    onChange={(e) => setEditStaffForm((f) => ({ ...f, email: e.target.value }))}
                    placeholder="E.g. rakeshk.me@nitp.ac.in"
                    pattern="[^@\s]+@nitp\.ac\.in"
                    title="A college email ending in @nitp.ac.in"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none"
                    required
                  />
                  <p className="mt-1 text-[11px] text-amber-600 font-medium">⚠ Changing the email updates who can sign in with Google. Verify the new address carefully.</p>
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditStaffTarget(null)}
                  className="flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-600 transition hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editStaffSaving}
                  className="flex-1 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-500 px-4 py-2.5 text-sm font-bold text-white shadow transition hover:brightness-110 disabled:opacity-60 cursor-pointer"
                >
                  {editStaffSaving ? "Saving…" : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </section>
  );
}
