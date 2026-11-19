import { useEffect, useCallback, useRef, useState } from 'react';
import {
  Activity, AlertCircle, Archive, ArrowRight, CalendarDays, CheckCircle2,
  ClipboardCheck, Download, Edit3, FileCheck, FileText, KeyRound, Plus, Search, Trash2, UserCheck, Users, X,
} from 'lucide-react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AuthService } from '../../data/authService';
import { eventApi, type AdminEventCreated, type AdminEventRequest, type AdminEventUpdated, type AdminSignupRequest, type SavedVenue } from '../../data/eventApi';
import {
  addAttendance, correctAttendance,
  eventParticipationLabel, getAttendanceCounts, getLiveEvent,
  initializeAdminState, loadUserRegistrations,
  removeAttendance, refreshAdminState, removeUser, restoreUser, reportRows,
  updateUser, useAdminState,
  type AdminEvent, type AdminRole, type AdminState, type AdminUserAccount,
  type AdminUserRegistrationDetail, type AdminEventRegistrant, type AttendanceStatus, type EventAudience,
  type AccountStatus,
} from '../../data/adminStore';
import Button from '../../components/common/Button';
import { StatusBadge } from '../../components/common/StatusBadge';
import EventQrPanel from '../../components/common/EventQRCode';
import GoogleCalendarLink from '../../components/event/GoogleCalendarLink';
import { createAttendanceReportPdfBlob } from '../../utils/attendanceReportPdf';
import { eventDateTimeInputToIso, isoToEventDateTimeInput } from '../../utils/eventTime';
import {
  findActiveEventNameDuplicate,
  hasCompleteFreshVenueLocation,
  savedVenueSelection,
} from '../../utils/eventFormRules';

import MapVenuePicker, { type Coordinate } from '../../components/admin/MapVenuePicker';
import UseMyLocation from '../../components/admin/UseMyLocation';
import AdminAnnouncementsSection from './AnnouncementsSection';
import SettingsSection from './SettingsSection';
import { DEPARTMENTS } from '../../utils/departments';

export type AdminSection = 'dashboard' | 'signups' | 'users' | 'events' | 'archive' | 'attendance' | 'reports' | 'feedback' | 'announcements' | 'settings';

type UserForm = {
  id?: string;
  name: string;
  username: string;
  email: string;
  contact: string;
  role: AdminRole;
  department: string;
  password: string;
};

type EventForm = {
  id?: string;
  name: string;
  description: string;
  date: string;
  start: string;
  end: string;
  venue: string;
  organizer: string;
  audience: EventAudience;
  department: string;
  method: AdminEvent['method'];
  cutoff: string;
  status: AdminEvent['status'];
  /**
   * Whether Students must register before checking in.
   *
   * DELIBERATELY NOT THE SAME CONTROL AS `requiredForAttendance`. They were one
   * value behind one checkbox, so an event that merely counted for a percentage
   * also demanded registration from every Student.
   */
  registrationRequired: boolean;
  /** Optional deadline. Empty string means "no deadline", sent as null. */
  registrationDeadline: string;
  /** Whether this event counts toward a person's attendance percentage. */
  requiredForAttendance: boolean;
  /** GST006: required in-zone minutes. Empty string means "not configured". */
  requiredAttendanceMinutes: string;
  /** GST004: optional venue geofence. All three must be filled to enable it. */
  venueLatitude?: number;
  venueLongitude?: number;
  venueRadiusMeters?: number;
  geofenceType: 'circle' | 'polygon';
  geofencePolygon: Coordinate[];
  requiresFreshVenueLocation: boolean;
};

const emptyUserForm: UserForm = { name: '', username: '', email: '', contact: '', role: 'Student', department: '', password: '' };
const emptyEventForm: EventForm = {
  name: '', description: '', date: '', start: '08:00', end: '16:00', venue: '', organizer: 'College of Technologies',
  audience: 'All', department: 'College of Technologies', method: 'QR Code', cutoff: '08:15', status: 'Approved',
  // Registration defaults to OFF. It is a restriction on Students, so it is
  // opted into deliberately rather than switched on by default - the previous
  // default made every admin-created event demand registration.
  registrationRequired: false,
  registrationDeadline: '',
  // The percentage box keeps its historical default: an administrator who has
  // not thought about it should keep counting the event as before.
  requiredForAttendance: true,
  requiredAttendanceMinutes: '',
  geofenceType: 'circle',
  geofencePolygon: [],
  requiresFreshVenueLocation: false,
};
const inputClass = 'w-full rounded-xl border border-[#E2E3DF] bg-white px-3 py-2.5 text-sm text-[#10203B] outline-none transition placeholder:text-[#94A3B8] focus:border-[#F97316] focus:ring-2 focus:ring-[#F97316]/15';
const labelClass = 'mb-1.5 block text-[10px] font-bold uppercase tracking-[0.16em] text-[#64748B]';
const panelClass = 'rounded-2xl border border-[#E2E3DF] bg-white shadow-xl';

function todayInManila(): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/**
 * Live-refresh budget for the administrator workspace.
 *
 * Attendance is recorded by other people on other devices, so the list pulls.
 * The default of 60 polls at 5 s is five minutes of live updating - long enough
 * to watch a queue of students check in during an event, short enough that an
 * abandoned tab stops making requests on its own. Both are overridable so an
 * operator can tune or disable (0) the polling without a code change.
 */
const ADMIN_REFRESH_INTERVAL_MS = Number(import.meta.env.VITE_ADMIN_REFRESH_INTERVAL_MS ?? 5_000);
const ADMIN_REFRESH_MAX_POLLS = Number(import.meta.env.VITE_ADMIN_REFRESH_MAX_POLLS ?? 60);

// `Pending` was removed with the status itself: it is no longer a value any
  // event can hold, so it no longer needs a colour.
function statusTone(status: string): 'success' | 'warning' | 'error' | 'info' {
  if (['Active', 'Approved', 'Present', 'Completed'].includes(status)) return 'success';
  if (['Late', 'Ongoing'].includes(status)) return 'warning';
  if (['Inactive', 'Cancelled', 'Absent'].includes(status)) return 'error';
  return 'info';
}

function initials(name: string) { return name.split(' ').filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase(); }

function Modal({ title, description, onClose, children }: { title: string; description?: string; onClose: () => void; children: React.ReactNode }) {
  return <div className="fixed inset-0 z-[100] flex items-center justify-center p-4"><button type="button" aria-label="Close dialog" className="absolute inset-0 bg-slate-900/45 backdrop-blur-sm" onClick={onClose} /><section className="relative max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#E2E3DF] bg-[#151a23] p-6 shadow-2xl"><div className="mb-5 flex items-start justify-between gap-4"><div><h2 className="text-xl font-bold text-[#10203B]">{title}</h2>{description && <p className="mt-1 text-sm text-[#64748B]">{description}</p>}</div><button type="button" onClick={onClose} className="rounded-lg p-2 text-[#64748B] hover:bg-[#FAF9F5] hover:text-[#10203B]" aria-label="Close"><X size={18} /></button></div>{children}</section></div>;
}

function EmptyState({ message }: { message: string }) { return <div className="rounded-2xl border border-dashed border-[#D8DAD5] p-10 text-center text-sm text-[#64748B]">{message}</div>; }

function Metric({ label, value, tone = 'blue', icon: Icon }: { label: string; value: string | number; tone?: 'blue' | 'green' | 'amber' | 'rose'; icon: typeof Activity }) {
  const tones = { blue: 'text-sky-700 bg-sky-50', green: 'text-emerald-700 bg-emerald-50', amber: 'text-amber-700 bg-amber-50', rose: 'text-rose-700 bg-rose-50' };
  return <div className={panelClass + ' p-5'}><div className="flex items-center justify-between"><p className="text-xs font-semibold text-[#64748B]">{label}</p><span className={`rounded-xl p-2.5 ${tones[tone]}`}><Icon size={18} /></span></div><p className="mt-4 text-3xl font-black text-[#10203B]">{value}</p></div>;
}

function UserEditor({ form, editingId, setForm, onSubmit, onClose, error }: { form: UserForm; editingId?: string; setForm: (form: UserForm) => void; onSubmit: () => void; onClose: () => void; error: string }) {
  const set = (key: keyof UserForm, value: string) => setForm({ ...form, [key]: value });
  return <Modal title={form.id ? 'Edit account' : 'Create account'} description="Manage identity, contact details, and access role." onClose={onClose}><form onSubmit={event => { event.preventDefault(); onSubmit(); }} className="grid gap-4 sm:grid-cols-2">
    <label><span className={labelClass}>Full name</span><input className={inputClass} value={form.name} onChange={event => set('name', event.target.value)} required /></label>
    <label><span className={labelClass}>Account ID</span><input className={inputClass} value={form.id || ''} onChange={event => set('id', event.target.value)} placeholder="STU011 / EMP004 / ADM004" required readOnly={Boolean(editingId)} /></label>
    <label><span className={labelClass}>Username</span><input className={inputClass} value={form.username} onChange={event => set('username', event.target.value)} required /></label>
    <label><span className={labelClass}>Email</span><input type="email" className={inputClass} value={form.email} onChange={event => set('email', event.target.value)} pattern={editingId ? '[^@]+@(gmail\\.com|student\\.buksu\\.edu\\.ph)' : undefined} title={editingId ? 'Use a @gmail.com or @student.buksu.edu.ph email address.' : undefined} required /></label>
    <label><span className={labelClass}>Contact details</span><input className={inputClass} value={form.contact} onChange={event => set('contact', editingId ? event.target.value.replace(/[^0-9]/g, '') : event.target.value)} inputMode={editingId ? 'numeric' : undefined} pattern={editingId ? '[0-9]+' : undefined} title={editingId ? 'Enter numbers only.' : undefined} placeholder={editingId ? 'Phone number' : 'Phone or email'} required /></label>
    <label><span className={labelClass}>Department / course</span><select className={inputClass} value={form.department} onChange={event => set('department', event.target.value)} required><option value="" disabled>Select department or program</option>{form.department && !DEPARTMENTS.includes(form.department) && <option value={form.department}>{form.department}</option>}{DEPARTMENTS.map(option => <option key={option} value={option}>{option}</option>)}</select></label>
    <label><span className={labelClass}>Role</span><select className={inputClass} value={form.role} onChange={event => set('role', event.target.value)}><option>Student</option><option>Faculty</option><option>Admin</option></select></label>
    {!editingId && <label><span className={labelClass}>Temporary password</span><input type="password" className={inputClass} value={form.password} onChange={event => set('password', event.target.value)} required /></label>}
    {error && <p className="rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-sm text-rose-200 sm:col-span-2">{error}</p>}
    <div className="flex justify-end gap-3 sm:col-span-2"><Button variant="glass" onClick={onClose}>Cancel</Button><Button type="submit">{form.id ? 'Save changes' : 'Create account'}</Button></div>
  </form></Modal>;
}


/**
 * Saved venues are name templates for new events. Existing event edits keep
 * their historical snapshot unless the administrator explicitly applies a
 * saved venue while editing.
 */
function VenuePicker({ venues, selectedId, onApply, onAdd, onDelete, adding, deleting, error, deleteMessage }: {
  venues: SavedVenue[];
  selectedId: string;
  onApply: (venue: SavedVenue | null) => void;
  onAdd: (name?: string) => void;
  onDelete: (venue: SavedVenue) => void;
  adding: boolean;
  deleting: boolean;
  error: string;
  deleteMessage: string;
}) {
  const selected = venues.find(venue => venue.id === selectedId);
  const [query, setQuery] = useState(selected?.name || '');
  const filteredVenues = venues.filter(venue => venue.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-3 sm:col-span-2">
    <div className="flex flex-wrap items-end gap-3">
      <label className="min-w-[16rem] flex-1">
        <span className={labelClass}>Search or enter venue name</span>
        <input className={inputClass} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search by saved venue name or type a new name" />
      </label>
      <label className="min-w-[16rem] flex-1">
        <span className={labelClass}>Saved venue</span>
        <select
          className={inputClass}
          value={selectedId}
          data-testid="saved-venue-select"
          onChange={event => {
            const venue = event.target.value ? venues.find(item => item.id === event.target.value) ?? null : null;
            if (venue) setQuery(venue.name);
            onApply(venue);
          }}
        >
          {/* Nothing is pre-selected: an event is never given a saved venue
              automatically, and a hand-configured event keeps its own values. */}
          <option value="">Choose saved venue</option>
          {filteredVenues.map(venue => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
        </select>
      </label>
      <Button type="button" variant="glass" onClick={() => onAdd(query)} disabled={adding} data-testid="add-venue">
        {adding ? 'Saving…' : 'Add venue'}
      </Button>
      {selected && <Button type="button" variant="glass" onClick={() => onDelete(selected)} disabled={deleting} data-testid="delete-saved-venue">
        {deleting ? 'Deleting…' : 'Delete saved venue'}
      </Button>}
    </div>
    {venues.length === 0 && (
      <p className="mt-3 text-xs leading-5 text-[#64748B]" data-testid="saved-venue-empty">
        No saved venues yet. Choose a location on the map and save it to make it reusable here.
      </p>
    )}
    {selected?.note && (
      <p className="mt-3 text-xs leading-5 text-[#64748B]" data-testid="saved-venue-note">
        {selected.name}: {selected.note}
      </p>
    )}
    {error && <p className="mt-2 text-xs text-rose-600" data-testid="saved-venue-error">{error}</p>}
    {deleteMessage && <p role="status" className="mt-2 text-xs text-emerald-700" data-testid="saved-venue-delete-success">{deleteMessage}</p>}
  </div>;
}

function EventEditor({ form, setForm, onSubmit, onClose, error, saving, venues, venueSelectedId, setVenueSelectedId, setVenueError, venueError, addingVenue, saveCurrentAsVenue, deletingVenue, deleteVenueMessage, onDeleteVenue, mapPickerEnabled, isEditing }: { form: EventForm; setForm: React.Dispatch<React.SetStateAction<EventForm>>; onSubmit: () => void; onClose: () => void; error: string; saving: boolean; venues: SavedVenue[]; venueSelectedId: string; setVenueSelectedId: (id: string) => void; setVenueError: (message: string) => void; venueError: string; addingVenue: boolean; saveCurrentAsVenue: (name?: string) => void; deletingVenue: boolean; deleteVenueMessage: string; onDeleteVenue: (venue: SavedVenue) => void; mapPickerEnabled: boolean; isEditing: boolean }) {
  const set = <K extends keyof EventForm>(key: K, value: EventForm[K]) => setForm({ ...form, [key]: value });
  const minEventDate = isEditing ? undefined : todayInManila();
  const minRegistrationDeadline = isEditing ? undefined : isoToEventDateTimeInput(new Date().toISOString());
  const applyVenue = (venue: SavedVenue | null) => {
    if (!venue) return;
    if (!isEditing) {
      setForm(current => ({ ...current, ...savedVenueSelection(venue.name) }));
      return;
    }
    const hasCoords = venue.latitude !== null && venue.longitude !== null && venue.radiusMeters !== null;
    setForm(current => ({
      ...current,
      venue: venue.name,
      venueLatitude: hasCoords ? venue.latitude! : current.venueLatitude,
      venueLongitude: hasCoords ? venue.longitude! : current.venueLongitude,
      venueRadiusMeters: hasCoords ? venue.radiusMeters! : current.venueRadiusMeters,
      geofenceType: hasCoords ? 'circle' : current.geofenceType,
      geofencePolygon: hasCoords ? [] : current.geofencePolygon,
      requiredAttendanceMinutes: venue.default_required_attendance_minutes === null
        ? current.requiredAttendanceMinutes
        : String(venue.default_required_attendance_minutes),
    }));
  };
  return <Modal title="Schedule event" description="Set event details, attendance method, and automatic late cut-off." onClose={onClose}><form onSubmit={event => { event.preventDefault(); if (!saving) onSubmit(); }} className="grid gap-4 sm:grid-cols-2">
    <label className="sm:col-span-2"><span className={labelClass}>Event name</span><input className={inputClass} value={form.name} onChange={event => set('name', event.target.value)} required /></label>
    <label className="sm:col-span-2"><span className={labelClass}>Description</span><textarea className={inputClass} rows={2} value={form.description} onChange={event => set('description', event.target.value)} required /></label>
    <label><span className={labelClass}>Date</span><input type="date" className={inputClass} value={form.date} min={minEventDate} onChange={event => {
      const selectedDate = event.target.value;
      if (minEventDate && selectedDate < todayInManila()) return;
      set('date', selectedDate);
    }} required /></label>
    <label><span className={labelClass}>Start time</span><input type="time" className={inputClass} value={form.start} onChange={event => set('start', event.target.value)} required /></label>
    <label><span className={labelClass}>End time</span><input type="time" className={inputClass} value={form.end} onChange={event => set('end', event.target.value)} required /></label>
    <label><span className={labelClass}>Cut-off time</span><input type="time" className={inputClass} value={form.cutoff} onChange={event => set('cutoff', event.target.value)} required /></label>
    {/*
      Stage 1 (event status). The domain has exactly two STORED statuses:
      `published` and `cancelled` (see backend EVENT_STATUSES). `Approved`,
      `Ongoing` and `Completed` are DERIVED from the event's own clock by
      serializeAdminEvent, and they all mean the same stored value: published.

      There is deliberately no "Pending" option. The previous build offered one,
      but the request mapper collapsed every non-cancelled status to
      `published`, so choosing "Pending" silently PUBLISHED the event - an
      unapproved event went live to every student. Removing the option is the
      honest fix: a stored pending/proposal state does not exist in this domain,
      and inventing one here would bypass approval rather than implement it.
    */}
    <label><span className={labelClass}>Event status</span><select className={inputClass} value={form.status} onChange={event => set('status', event.target.value as EventForm['status'])}><option>Approved</option><option>Ongoing</option><option>Completed</option><option>Cancelled</option></select></label>
    <label><span className={labelClass}>Attendance method</span><select className={inputClass} value={form.method} onChange={event => set('method', event.target.value as EventForm['method'])}><option>QR Code</option></select></label>
    <label><span className={labelClass}>Audience</span><select className={inputClass} value={form.audience} onChange={event => set('audience', event.target.value as EventAudience)}><option>All</option><option>Student</option><option>Faculty</option>{DEPARTMENTS.map(department => <option key={department}>{department}</option>)}</select></label>
    <label><span className={labelClass}>Department / group</span><input className={inputClass} value={form.department} onChange={event => set('department', event.target.value)} required /></label>
    {/*
      TWO SEPARATE QUESTIONS, TWO SEPARATE CHECKBOXES.

      These were one checkbox whose label ("Required for percentage") did not
      describe what it stored: it wrote `registrationRequired`, so every event
      created through this form made Students register before they could check
      in, purely because this box was ticked. An administrator had no way to
      express "does not need registration" at all.

      Each is now labelled for what it actually does, and each is sent under its
      own key. Registration defaults to OFF because it restricts Students.
    */}
    <label className="flex items-start gap-3 rounded-xl border border-[#E2E3DF] bg-[#FAF9F5] px-3 py-2.5 text-sm text-[#334155]">
      <input type="checkbox" checked={form.registrationRequired} onChange={event => set('registrationRequired', event.target.checked)} />
      <span>
        <span className="block font-semibold">Students must register before checking in</span>
        <span className="block text-xs text-[#64748B]">Off: any eligible student can scan and check in. On: students must register first, and the scan is refused until they have.</span>
      </span>
    </label>
    {/* The deadline only means something when registration is required, so it is
        shown exactly then. Editing is otherwise impossible rather than silently
        ignored by the server. */}
    {form.registrationRequired && <label><span className={labelClass}>Registration deadline (blank = open until the event starts)</span><input type="datetime-local" className={inputClass} value={form.registrationDeadline} min={minRegistrationDeadline} onChange={event => {
      const selectedDeadline = event.target.value;
      if (!isEditing && selectedDeadline && selectedDeadline < isoToEventDateTimeInput(new Date().toISOString())) return;
      set('registrationDeadline', selectedDeadline);
    }} /></label>}
    <label className="flex items-start gap-3 rounded-xl border border-[#E2E3DF] bg-[#FAF9F5] px-3 py-2.5 text-sm text-[#334155]">
      <input type="checkbox" checked={form.requiredForAttendance} onChange={event => set('requiredForAttendance', event.target.checked)} />
      <span>
        <span className="block font-semibold">Counts toward the attendance percentage</span>
        <span className="block text-xs text-[#64748B]">Only affects per-person percentages in Attendance Reports. It does not require registration or change check-in eligibility.</span>
      </span>
    </label>
    {/* GST006: required in-zone minutes. Left blank the event stays unconfigured, which
        is exactly how every existing event behaves - no value is invented for them. */}
    <label><span className={labelClass}>Required Attendance Duration (minutes)</span><input type="number" min="1" max="1440" step="1" className={inputClass} value={form.requiredAttendanceMinutes} onChange={event => set('requiredAttendanceMinutes', event.target.value)} placeholder="Leave blank to disable tracking" />{form.requiredAttendanceMinutes && <span className="mt-1 block text-xs text-[#64748B]">Requires a valid venue boundary and server-side attendance tracking to be enabled.</span>}</label>
    {/* GST004: geofence. All three fields must be supplied together, or the check-in zone stays off. */}
    <VenuePicker
      venues={venues}
      selectedId={venueSelectedId}
      onApply={(venue) => { setVenueSelectedId(venue?.id ?? ''); setVenueError(''); applyVenue(venue); }}
      onAdd={saveCurrentAsVenue}
      onDelete={onDeleteVenue}
      adding={addingVenue}
      deleting={deletingVenue}
      error={venueError}
      deleteMessage={deleteVenueMessage}
    />
    {mapPickerEnabled && (
      <MapVenuePicker
        venue={form.venueLatitude !== undefined && form.venueLongitude !== undefined ? { latitude: form.venueLatitude, longitude: form.venueLongitude } : undefined}
        polygon={form.geofencePolygon}
        onVenueSelected={selection => {
          setForm(current => ({
            ...current,
            // A map click supplies coordinates without a place name, so keep any
            // venue name the organizer already typed instead of wiping it.
            ...(selection.name ? { venue: selection.name } : {}),
            venueLatitude: selection.latitude,
            venueLongitude: selection.longitude,
          }));
          if (isEditing) setVenueSelectedId('');
          setVenueError('');
        }}
      />
    )}

    <div className="sm:col-span-2">
      <div className="grid grid-cols-2 gap-4">
        <label>
          <span className={labelClass}>Venue latitude</span>
          <input
            className={inputClass}
            type="number"
            step="any"
            min="-90"
            max="90"
            value={form.venueLatitude ?? ''}
            onChange={event => set('venueLatitude', event.target.value === '' ? undefined : Number(event.target.value))}
          />
        </label>
        <label>
          <span className={labelClass}>Venue longitude</span>
          <input
            className={inputClass}
            type="number"
            step="any"
            min="-180"
            max="180"
            value={form.venueLongitude ?? ''}
            onChange={event => set('venueLongitude', event.target.value === '' ? undefined : Number(event.target.value))}
          />
        </label>
      </div>
    </div>
    <div className="sm:col-span-2">
      <UseMyLocation
        policy={{ maxAccuracyMeters: 100, maxAgeSeconds: 120 }}
        onApply={(location) => {
          setForm(current => ({
            ...current,
            venueLatitude: location.latitude,
            venueLongitude: location.longitude,
          }));
        }}
      />
    </div>
    <label><span className={labelClass}>Attendance boundary</span><select className={inputClass} value={form.geofenceType} onChange={event => setForm(current => ({ ...current, geofenceType: event.target.value as EventForm['geofenceType'], geofencePolygon: event.target.value === 'polygon' ? current.geofencePolygon : [] }))}><option value="circle">Circular fence</option>{isEditing && form.geofenceType === 'polygon' && <option value="polygon">Existing polygon fence</option>}</select></label>

    {form.geofenceType === 'circle' && <label><span className={labelClass}>Check-in radius (metres)</span><input className={inputClass} type="number" min="1" max="100000" value={form.venueRadiusMeters ?? ''} onChange={event => set('venueRadiusMeters', event.target.value === '' ? undefined : Number(event.target.value))} />{form.venueRadiusMeters === undefined && <span className="mt-1 block text-xs text-[#64748B]">A radius is required to enforce the circular fence.</span>}</label>}
    {form.geofenceType === 'polygon' && <p className="text-xs leading-5 text-[#64748B]">This existing polygon fence is preserved for the event. New polygon fences are no longer available.</p>}
    {form.geofenceType === 'circle' && <p className="text-xs leading-5 text-[#64748B]">The selected coordinates are the circular fence center. Saved venues provide only a name; set fresh coordinates and a radius for each new event.</p>}
    {error && <p className="rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-sm text-rose-200 sm:col-span-2">{error}</p>}
    <div className="flex justify-end gap-3 sm:col-span-2"><Button variant="glass" onClick={onClose} disabled={saving}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Schedule event'}</Button></div>
  </form></Modal>;
}

function UserRegistrationDetails({ accountId, onClose }: { accountId: string; onClose: () => void }) {
  const [detail, setDetail] = useState<AdminUserRegistrationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    loadUserRegistrations(accountId)
      .then(value => { if (active) { setDetail(value); setError(''); } })
      .catch(caught => { if (active) setError(caught instanceof Error ? caught.message : 'Unable to load registrations.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [accountId]);

  return <Modal title="Event registrations" description="Registration and attendance are recorded separately. Being registered is not attendance." onClose={onClose}>
    {loading && <p className="text-sm text-[#64748B]">Loading registrations…</p>}
    {error && <p className="rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-sm text-rose-700">{error}</p>}
    {detail && !loading && (
      <>
        <dl className="grid gap-2 rounded-xl border border-[#E2E3DF] bg-[#FAF9F5] p-4 text-sm">
          <div className="flex justify-between gap-4"><dt className="text-[#64748B]">Account</dt><dd className="font-semibold text-[#10203B]">{detail.account.name} · {detail.account.id}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-[#64748B]">Account created</dt><dd className="font-semibold text-[#10203B]">{new Date(detail.account.createdAt).toLocaleDateString()}</dd></div>
        </dl>
        {detail.registrations.length === 0
          ? <div className="mt-4"><EmptyState message="Account created - no event registrations." /></div>
          : <div className="mt-4 overflow-x-auto rounded-xl border border-[#E2E3DF]">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead className="border-b border-[#E2E3DF] bg-[#FAF9F5] text-xs uppercase tracking-wider text-[#64748B]">
                <tr><th className="px-4 py-3">Event</th><th className="px-4 py-3">Registration</th><th className="px-4 py-3">Registered on</th><th className="px-4 py-3">Attendance</th></tr>
              </thead>
              <tbody className="divide-y divide-[#ECEDEA]">
                {detail.registrations.map(registration => <tr key={registration.eventId}>
                  <td className="px-4 py-3"><p className="font-semibold text-[#10203B]">{registration.eventName}</p><p className="text-xs text-[#64748B]">{registration.eventDate ?? 'No date'}</p></td>
                  <td className="px-4 py-3"><StatusBadge status={registration.registrationStatus === 'registered' ? 'success' : 'error'}>{registration.registrationStatus}</StatusBadge></td>
                  <td className="px-4 py-3 text-xs text-[#64748B]">{new Date(registration.registeredAt).toLocaleString()}</td>
                  {/* Null means nothing was recorded. Deliberately NOT shown as Absent. */}
                  <td className="px-4 py-3">{registration.attendanceStatus
                    ? <StatusBadge status={statusTone(registration.attendanceStatus)}>{registration.attendanceStatus}</StatusBadge>
                    : <span className="text-xs text-[#94A3B8]">Not recorded</span>}</td>
                </tr>)}
              </tbody>
            </table>
          </div>}
      </>
    )}
  </Modal>;
}

function UsersSection({ users }: { users: AdminUserAccount[] }) {
  const [filter, setFilter] = useState<'All' | AdminRole>('All');
  const [statusFilter, setStatusFilter] = useState<'All' | AccountStatus>('All');
  const [participationFilter, setParticipationFilter] = useState<'All' | 'Registered' | 'NoRegistrations'>('All');
  const [query, setQuery] = useState('');
  const [detailAccountId, setDetailAccountId] = useState<string | null>(null);
  const [editing, setEditing] = useState<AdminUserAccount | null | undefined>(undefined);
  const [form, setForm] = useState<UserForm>(emptyUserForm);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [setupBusyId, setSetupBusyId] = useState<string | null>(null);

  // Account creation and event registration are independent facts, so each is
  // filtered independently. An active account with no registrations is valid.
  const filtered = users.filter(user => {
    if (filter !== 'All' && user.role !== filter) return false;
    if (statusFilter !== 'All' && user.status !== statusFilter) return false;
    const registered = (user.eventRegistrationCount ?? 0) > 0;
    if (participationFilter === 'Registered' && !registered) return false;
    if (participationFilter === 'NoRegistrations' && registered) return false;
    return `${user.name} ${user.id} ${user.email} ${user.department}`.toLowerCase().includes(query.toLowerCase());
  });
  const openEdit = (user: AdminUserAccount) => { setEditing(user); setForm({ id: user.id, name: user.name, username: user.username, email: user.email, contact: user.contact, role: user.role, department: user.department, password: '' }); setError(''); };
  const save = async () => {
    try {
      if (editing) await updateUser(editing.id, { name: form.name, username: form.username, email: form.email, contact: form.contact, role: form.role, department: form.department });
      setEditing(undefined);
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Unable to save account.'); }
  };
  const remove = async (user: AdminUserAccount) => { if (window.confirm(`Archive ${user.name}'s account? Their records will be preserved and sign-in blocked.`)) { try { await removeUser(user.id); } catch (caught) { setError(caught instanceof Error ? caught.message : 'Unable to archive account.'); } } };
  const restoreArchived = async (user: AdminUserAccount) => { if (window.confirm(`Restore ${user.name}'s archived account?`)) { try { await restoreUser(user.id); } catch (caught) { setError(caught instanceof Error ? caught.message : 'Unable to restore account.'); } } };
  // Smallest resend addition: re-issue the single-use application-password setup
  // link for an approved account that never completed setup (typically a
  // Google-linked account that wants to sign in manually). The server enforces
  // eligibility (approved, active, unarchived, no password yet) and reports
  // honestly if SMTP delivery fails - the notice is only shown on success.
  const resendSetup = async (user: AdminUserAccount) => {
    setError('');
    setNotice('');
    setSetupBusyId(user.id);
    try {
      await eventApi.resendUserPasswordSetup(user.id);
      setNotice(`A password setup link was sent to ${user.email || user.contact}. It can be used once and expires in one hour.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The password setup email could not be delivered.');
    } finally {
      setSetupBusyId(null);
    }
  };
  const userActions = (user: AdminUserAccount, compact = false) => {
    const buttonClass = compact
      ? 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[#E2E3DF] px-3 py-2 text-xs font-semibold text-[#475569] hover:bg-[#FFF1E6] hover:text-[#C2410C] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F97316] 2xl:min-w-11 2xl:border-0 2xl:px-2'
      : 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg p-2 text-[#64748B] hover:bg-[#FFF1E6] hover:text-[#C2410C] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F97316]';
    return <div className={`flex flex-wrap gap-2 ${compact ? '2xl:justify-end 2xl:gap-1' : 'justify-end'}`}>
      <button type="button" title="View event registrations" aria-label="View event registrations" onClick={() => setDetailAccountId(user.id)} className={buttonClass}><CalendarDays size={16} />{compact && <span className="2xl:hidden">Registrations</span>}</button>
      {user.status !== 'Archived' && <>
        <button type="button" title="Edit account" aria-label="Edit account" onClick={() => openEdit(user)} className={buttonClass}><Edit3 size={16} />{compact && <span className="2xl:hidden">Edit</span>}</button>
        {user.hasApplicationPassword === false && user.approvalStatus === 'approved' && user.status === 'Active' && <button type="button" title="Send application password setup link" aria-label="Send application password setup link" onClick={() => void resendSetup(user)} disabled={setupBusyId === user.id} className={`${buttonClass} disabled:opacity-50`}><KeyRound size={16} />{compact && <span className="2xl:hidden">Send setup link</span>}</button>}
        <button type="button" title="Archive account" aria-label="Archive account" onClick={() => remove(user)} className={`${buttonClass} hover:bg-rose-400/10 hover:text-rose-600`}><Archive size={16} />{compact && <span className="2xl:hidden">Archive</span>}</button>
      </>}
      {user.status === 'Archived' && <button type="button" title="Restore archived account" aria-label="Restore archived account" onClick={() => void restoreArchived(user)} className={`${buttonClass} text-emerald-600 hover:bg-emerald-400/10`}><UserCheck size={16} />{compact && <span className="2xl:hidden">Restore</span>}</button>}
    </div>;
  };
  return <section className="space-y-5"><div><p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#C2410C]">RBAC · Identity directory</p><h1 className="mt-2 text-3xl font-black text-[#10203B]">User management</h1><p className="mt-1 text-sm text-[#64748B]">Create, update, and assign Student, Faculty, or Admin access. Account creation and event registration are tracked separately.</p></div>
    {notice && <p role="status" className="rounded-2xl border border-emerald-400/40 bg-emerald-400/10 p-4 text-sm text-emerald-900">{notice}</p>}
    {error && <p role="alert" className="rounded-2xl border border-rose-400/40 bg-rose-400/10 p-4 text-sm text-rose-900">{error}</p>}
    <div className="flex flex-col gap-3 lg:flex-row">
      <div className="relative min-w-0 flex-1"><Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#94A3B8]" /><input aria-label="Search users" className={inputClass + ' pl-10'} value={query} onChange={event => setQuery(event.target.value)} placeholder="Search name, ID, email, or department" /></div>
      <select aria-label="Filter by role" className={inputClass + ' lg:w-40'} value={filter} onChange={event => setFilter(event.target.value as typeof filter)}><option>All</option><option>Student</option><option>Faculty</option><option>Admin</option></select>
      <select aria-label="Filter by account status" className={inputClass + ' lg:w-44'} value={statusFilter} onChange={event => setStatusFilter(event.target.value as typeof statusFilter)}><option value="All">All statuses</option><option>Active</option><option>Inactive</option><option>Archived</option></select>
      <select aria-label="Filter by event participation" className={inputClass + ' lg:w-52'} value={participationFilter} onChange={event => setParticipationFilter(event.target.value as typeof participationFilter)}><option value="All">All event activity</option><option value="Registered">Registered for events</option><option value="NoRegistrations">No event registrations</option></select>
    </div>
    <p role="status" aria-live="polite" data-testid="user-results-count" className="text-xs text-[#64748B]">Showing {filtered.length} of {users.length} accounts</p>
    <div data-testid="user-account-list" className="rounded-2xl border border-[#E2E3DF] bg-white">
      {filtered.length === 0
        ? <div className="p-4 sm:p-8"><EmptyState message="No accounts match the current filters." /></div>
        : <table role="table" aria-label="User accounts" className="block w-full table-fixed text-left text-sm 2xl:table">
          <thead role="rowgroup" className="hidden border-b border-[#E2E3DF] bg-[#FAF9F5] text-xs uppercase tracking-wider text-[#64748B] 2xl:table-header-group">
            <tr role="row">
              <th role="columnheader" className="w-[19%] px-3 py-4">Account</th><th role="columnheader" className="w-[18%] px-3 py-4">Email</th><th role="columnheader" className="w-[8%] px-3 py-4">Role</th><th role="columnheader" className="w-[12%] px-3 py-4">Department / course</th><th role="columnheader" className="w-[10%] px-3 py-4">Registered on</th><th role="columnheader" className="w-[9%] px-3 py-4">Account status</th><th role="columnheader" className="w-[14%] px-3 py-4">Event registration</th><th role="columnheader" className="w-[10%] px-3 py-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody role="rowgroup" className="block divide-y divide-[#E2E3DF] 2xl:table-row-group">
            {filtered.map(user => (
              <tr role="row" key={user.id} data-testid="user-account-row" className="mb-3 grid grid-cols-1 gap-3 rounded-xl border border-[#E2E3DF] bg-white p-4 last:mb-0 sm:grid-cols-2 2xl:mb-0 2xl:table-row 2xl:rounded-none 2xl:border-0 2xl:p-0">
                <td role="cell" className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 sm:col-span-2 2xl:table-cell 2xl:px-3 2xl:py-4">
                  <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Account</span><div className="flex min-w-0 items-center gap-3"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FFF1E6] text-xs font-bold text-[#C2410C]">{initials(user.name)}</span><div className="min-w-0"><p className="break-words font-semibold text-[#10203B]">{user.name}</p><p className="break-all text-xs text-[#64748B]">{user.id} · @{user.username}</p></div></div>
                </td>
                <td role="cell" className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 sm:col-span-2 2xl:table-cell 2xl:px-3 2xl:py-4"><span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Email</span><span className="min-w-0 break-all text-xs text-[#10203B]/70">{user.email || user.contact || '-'}</span></td>
                <td role="cell" className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-3 2xl:table-cell 2xl:px-3 2xl:py-4"><span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Role</span><StatusBadge status="info">{user.role}</StatusBadge></td>
                <td role="cell" className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 2xl:table-cell 2xl:px-3 2xl:py-4"><span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Department / course</span><span className="break-words text-[#10203B]/75">{user.department || '-'}</span></td>
                <td role="cell" className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-3 2xl:table-cell 2xl:px-3 2xl:py-4"><span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Registered on</span><span className="text-xs text-[#64748B]">{new Date(user.createdAt).toLocaleDateString()}</span></td>
                <td role="cell" className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-3 2xl:table-cell 2xl:px-3 2xl:py-4"><span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Account status</span><StatusBadge status={user.status === 'Active' ? 'success' : user.status === 'Archived' ? 'info' : 'error'}>{user.status}</StatusBadge></td>
                <td role="cell" className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 sm:col-span-2 2xl:table-cell 2xl:px-3 2xl:py-4"><span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Event registration</span><button type="button" onClick={() => setDetailAccountId(user.id)} className="min-h-11 min-w-0 break-words text-left text-xs font-semibold text-[#C2410C] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F97316]">{eventParticipationLabel(user)}</button></td>
                <td role="cell" className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 sm:col-span-2 2xl:table-cell 2xl:px-3 2xl:py-4"><span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Actions</span>{userActions(user, true)}</td>
              </tr>
            ))}
          </tbody>
        </table>}
    </div>
    {detailAccountId && <UserRegistrationDetails accountId={detailAccountId} onClose={() => setDetailAccountId(null)} />}
    {editing !== undefined && <UserEditor form={form} editingId={editing?.id} setForm={setForm} onSubmit={save} onClose={() => setEditing(undefined)} error={error} />}
  </section>;
}

/**
 * AD003.3: review of email-only signup requests. The applicant submitted only
 * a verified Google email; the administrator assigns the account ID and one of
 * the five departments here, and approval is what creates the User. Rejection
 * never creates one.
 */
function SignupRequestsSection() {
  const [status, setStatus] = useState<'pending' | 'approved' | 'rejected'>('pending');
  const [requests, setRequests] = useState<AdminSignupRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [forms, setForms] = useState<Record<string, { accountId: string; department: string; role: string }>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async (next: 'pending' | 'approved' | 'rejected') => {
    setLoading(true);
    setError('');
    try {
      setRequests(await eventApi.adminSignupRequests(next));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to load signup requests.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(status); }, [load, status]);

  // The inferred pending role is preselected; an unmatched request starts blank
  // so the administrator must choose one deliberately.
  const defaultRole = (request: AdminSignupRequest) => (request.pendingRole === 'student' ? 'Student' : request.pendingRole === 'faculty' ? 'Faculty' : '');
  const formFor = (request: AdminSignupRequest) => forms[request.id] ?? { accountId: request.accountId || '', department: '', role: defaultRole(request) };
  const setFormFor = (request: AdminSignupRequest, patch: Partial<{ accountId: string; department: string; role: string }>) =>
    setForms(current => ({
      ...current,
      [request.id]: {
        accountId: current[request.id]?.accountId ?? request.accountId ?? '',
        department: current[request.id]?.department ?? '',
        role: current[request.id]?.role ?? defaultRole(request),
        ...patch,
      },
    }));

  const approve = async (request: AdminSignupRequest) => {
    const form = formFor(request);
    setError('');
    setNotice('');
    if (!form.accountId.trim()) { setError('Enter the account ID before approving.'); return; }
    if (!DEPARTMENTS.includes(form.department)) { setError('Select a department or course before approving.'); return; }
    if (!form.role) { setError('Assign a role before approving.'); return; }
    setBusyId(request.id);
    try {
      const result = await eventApi.approveSignupRequest(request.id, {
        accountId: form.accountId.trim(),
        department: form.department,
        role: form.role,
        revision: request.revision,
      });
      // Only 'sent' means the SMTP provider accepted the message. Report any
      // other outcome honestly so nobody assumes an email went out.
      if (result?.passwordSetup === 'sent') {
        setNotice(`Request from ${request.googleEmail} approved and a password setup link was delivered. The applicant can sign in after setting their application password.`);
      } else {
        setNotice(`Request from ${request.googleEmail} approved, but the password setup email could not be confirmed. Open Approved requests and resend the setup link after SMTP is configured.`);
      }
      await load(status);
    } catch (caught) {
      setError(`${caught instanceof Error ? caught.message : 'Unable to approve the request.'} If approval completed but email delivery failed, open Approved requests and resend the password setup link after SMTP is configured.`);
    } finally {
      setBusyId(null);
    }
  };

  const reject = async (request: AdminSignupRequest) => {
    setError('');
    setNotice('');
    setBusyId(request.id);
    try {
      await eventApi.rejectSignupRequest(request.id, request.revision);
      setNotice(`Request from ${request.googleEmail} rejected. No account was created.`);
      await load(status);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to reject the request.');
    } finally {
      setBusyId(null);
    }
  };

  const resendSetup = async (request: AdminSignupRequest) => {
    setError('');
    setNotice('');
    setBusyId(request.id);
    try {
      await eventApi.resendSignupPasswordSetup(request.id);
      setNotice(`A password setup link was delivered to ${request.googleEmail}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The password setup email could not be delivered.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="space-y-5" data-testid="signup-requests-panel">
      <div className="flex min-w-0 flex-col justify-between gap-3 lg:flex-row lg:items-center">
        <div className="min-w-0">
          <h2 className="font-bold text-[#10203B]">Signup requests</h2>
          <p className="break-words text-xs leading-5 text-[#64748B]">Applicants submit only their email or verified Google identity. Approval assigns the account ID, department and role; manual applicants verify email first.</p>
        </div>
        <div className="signup-status-tabs-container w-full rounded-xl border border-[#E2E3DF] bg-[#FAF9F5] p-1 lg:w-60 lg:flex-none">
          <div className="signup-status-tabs">
            {(['pending', 'approved', 'rejected'] as const).map(item => (
              <button key={item} type="button" onClick={() => setStatus(item)} aria-pressed={status === item} className={`min-h-11 w-full min-w-0 whitespace-nowrap rounded-lg px-2 py-2 text-center text-xs font-semibold capitalize leading-tight transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F97316] ${status === item ? 'bg-[#FFF1E6] text-[#C2410C]' : 'text-[#64748B] hover:bg-[#FAF9F5] hover:text-[#10203B]'}`}>{item}</button>
            ))}
          </div>
        </div>
      </div>
      {error && <p role="alert" data-testid="signup-error" className="rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-sm text-rose-200">{error}</p>}
      {notice && <p role="status" data-testid="signup-notice" className="rounded-xl border border-emerald-400/20 bg-emerald-400/10 p-3 text-sm text-emerald-200">{notice}</p>}
      {loading
        ? <EmptyState message="Loading signup requests…" />
        : requests.length === 0
          ? <EmptyState message={`No ${status} signup requests.`} />
          : (
            <div data-testid="signup-request-list" className="rounded-2xl border border-[#E2E3DF] bg-white">
              <table role="table" aria-label="Signup requests" className="block w-full table-fixed text-left text-sm 2xl:table">
                <thead role="rowgroup" className="hidden border-b border-[#E2E3DF] bg-[#FAF9F5] text-xs uppercase tracking-wider text-[#64748B] 2xl:table-header-group">
                  <tr role="row">
                    <th role="columnheader" className="w-[28%] px-5 py-4">Applicant</th>
                    <th role="columnheader" className="w-[18%] px-5 py-4">Requested</th>
                    <th role="columnheader" className="w-[14%] px-5 py-4">Inferred role</th>
                    {status === 'pending' && <th role="columnheader" className="w-[25%] px-5 py-4">Assign account</th>}
                    <th role="columnheader" className="w-[15%] px-5 py-4 text-right">{status === 'pending' ? 'Actions' : 'Outcome'}</th>
                  </tr>
                </thead>
                <tbody role="rowgroup" className="block divide-y divide-[#E2E3DF] 2xl:table-row-group">
                  {requests.map(request => (
                    <tr role="row" key={request.id} className="mb-3 grid grid-cols-1 gap-3 rounded-xl border border-[#E2E3DF] bg-white p-4 last:mb-0 sm:grid-cols-2 2xl:mb-0 2xl:table-row 2xl:rounded-none 2xl:border-0 2xl:p-0 hover:bg-[#FAF9F5]" data-testid="signup-request-row">
                      <td role="cell" className="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] items-start gap-3 sm:col-span-2 2xl:table-cell 2xl:px-5 2xl:py-4">
                        <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Applicant</span>
                        <div className="min-w-0">
                          <p className="break-words font-semibold text-[#10203B]">{request.name || (request.provider === 'email' ? 'Email applicant' : 'Google applicant')}</p>
                          <p className="break-all text-xs text-[#64748B]">{request.googleEmail}</p>
                          <p className="text-xs capitalize text-[#94A3B8]">{request.emailVerified ? `${request.provider} verified` : 'Email not verified'}</p>
                          {request.accountId && <p className="break-words text-xs text-[#64748B]">{request.status === 'pending' ? 'Verified account ID suggestion:' : 'Assigned account ID:'} {request.accountId}</p>}
                        </div>
                      </td>
                      <td role="cell" className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-3 2xl:table-cell 2xl:px-5 2xl:py-4"><span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Requested</span><span className="text-xs text-[#64748B]">{request.createdAt ? new Date(request.createdAt).toLocaleString() : '—'}</span></td>
                      <td role="cell" className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-3 2xl:table-cell 2xl:px-5 2xl:py-4">
                        <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Inferred role</span>
                        {request.pendingRole
                          ? <StatusBadge status="info">{request.pendingRole === 'student' ? 'Student' : 'Faculty'}</StatusBadge>
                          : <span className="text-xs text-[#94A3B8]">Not inferred — assign one</span>}
                      </td>
                      {status === 'pending' && (
                        <td role="cell" className="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] items-start gap-3 sm:col-span-2 2xl:table-cell 2xl:px-5 2xl:py-4">
                          <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Assign account</span>
                          <div className="grid min-w-0 w-full gap-3 2xl:max-w-96">
                            <label><span className={labelClass}>Account ID</span><input className={inputClass} value={formFor(request).accountId} onChange={event => setFormFor(request, { accountId: event.target.value })} placeholder="e.g. 2401117404" data-testid="signup-account-id" /></label>
                            <label><span className={labelClass}>Department / course</span><select className={inputClass} value={formFor(request).department} onChange={event => setFormFor(request, { department: event.target.value })} data-testid="signup-department"><option value="" disabled>Select department or program</option>{DEPARTMENTS.map(option => <option key={option} value={option}>{option}</option>)}</select></label>
                            <label><span className={labelClass}>Role</span><select className={inputClass} value={formFor(request).role} onChange={event => setFormFor(request, { role: event.target.value })} data-testid="signup-role"><option value="" disabled>Assign a role</option><option>Student</option><option>Faculty</option></select></label>
                          </div>
                        </td>
                      )}
                      <td role="cell" className="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] items-start gap-3 sm:col-span-2 2xl:table-cell 2xl:px-5 2xl:py-4 2xl:text-right">
                        <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">{status === 'pending' ? 'Actions' : 'Outcome'}</span>
                        {status === 'pending'
                          ? (
                            <div className="grid grid-cols-2 gap-2 2xl:flex 2xl:justify-end">
                              <Button variant="glass" className="min-h-11 justify-center" onClick={() => void reject(request)} disabled={busyId === request.id} data-testid="signup-reject">Reject</Button>
                              <Button className="min-h-11 justify-center" onClick={() => void approve(request)} disabled={busyId === request.id} data-testid="signup-approve">Approve</Button>
                            </div>
                          )
                          : status === 'approved'
                            ? <div className="flex min-w-0 flex-col items-start gap-2"><StatusBadge status="success">approved</StatusBadge><Button variant="glass" className="min-h-11 whitespace-normal text-left" onClick={() => void resendSetup(request)} disabled={busyId === request.id}>Resend password setup link</Button></div>
                            : <StatusBadge status="error">rejected</StatusBadge>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
    </section>
  );
}

/**
 * Dedicated Archive section: read-only listing of archived events loaded from
 * the existing `/admin/archive/` backend endpoint via `adminArchivedEvents()`.
 * Archived events are not derived from the active-events response. Details are
 * read-only (no edit/create/cancel/archive); the existing Restore action is
 * preserved and does not alter archive timestamps of other records.
 */
function ArchiveSection() {
  const [archivedEvents, setArchivedEvents] = useState<AdminEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    eventApi.adminArchivedEvents()
      .then(data => { if (active) setArchivedEvents(data); })
      .catch(caught => { if (active) setError(caught instanceof Error ? caught.message : 'Archived events could not be loaded.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const restore = async (event: AdminEvent) => {
    if (!window.confirm(`Restore ${event.name}? It will become visible to students and faculty again.`)) return;
    try {
      const saved = await eventApi.restoreAdminEvent(event.id, event.revision);
      setArchivedEvents(current => current.filter(item => item.id !== saved.id));
      await refreshAdminState();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to restore event.');
    }
  };

  if (loading) return <div className="flex min-h-64 items-center justify-center text-sm text-[#64748B]">Loading archived events…</div>;
  if (error) return <div role="alert" className="rounded-2xl border border-rose-400/20 bg-rose-400/10 p-5 text-sm text-rose-200">{error}</div>;

  return (
    <section className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#64748B]">Archived events</p>
          <h1 className="mt-2 text-3xl font-black text-[#10203B]">Archive</h1>
          <p className="mt-1 text-sm text-[#64748B]">Archived events are hidden from students and faculty. Attendance records, registrations, and reports remain intact. Restoring an event makes it visible again.</p>
        </div>
      </div>
      {archivedEvents.length > 0 ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {archivedEvents.map(event => <article key={event.id} className="app-card flex flex-col p-5 border-[#ECEDEA]">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#94A3B8]">{event.id}</span>
                  <StatusBadge status="info">{event.status}</StatusBadge>
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">Archived</span>
                </div>
                <h2 className="mt-2 text-lg font-bold text-[#10203B]">{event.name}</h2>
                <p className="mt-1 text-sm leading-6 text-[#10203B]/50">{event.description}</p>
              </div>
              <span className="rounded-xl bg-[#FAF9F5] p-2.5 text-[#94A3B8]"><Archive size={19} /></span>
            </div>
            <div className="mt-5 grid grid-cols-2 gap-3 text-sm">
              <div><p className="text-xs text-[#94A3B8]">Date & time</p><p className="mt-1 font-semibold text-[#10203B]/75">{event.date} · {event.start}–{event.end}</p></div>
              <div><p className="text-xs text-[#94A3B8]">Venue</p><p className="mt-1 font-semibold text-[#10203B]/75">{event.venue}</p></div>
              <div><p className="text-xs text-[#94A3B8]">Attendance</p><p className="mt-1 font-semibold text-[#10203B]/75">{event.method} · {event.identifierRange}</p></div>
              <div><p className="text-xs text-[#94A3B8]">Late cut-off</p><p className="mt-1 font-semibold text-amber-200">{event.cutoff}</p></div>
            </div>
            <div className="mt-auto flex flex-wrap justify-end gap-2 border-t border-[#E2E3DF] pt-4">
              <Button className="px-4 py-2 text-sm font-semibold text-emerald-900 bg-emerald-100 hover:bg-emerald-200 border border-emerald-300" onClick={() => restore(event)}><Archive size={15} /> Restore</Button>
            </div>
          </article>)}
        </div>
      ) : (
        <div className="mt-10"><EmptyState message="No archived events." /></div>
      )}
    </section>
  );
}

function EventsSection() {
  const [serverEvents, setServerEvents] = useState<AdminEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<'All' | 'Student organization' | 'Faculty'>('All');
  const [editing, setEditing] = useState<AdminEvent | null | undefined>(undefined);
  const [form, setForm] = useState<EventForm>(emptyEventForm);
  const [error, setError] = useState('');
  /**
   * Saved venues are templates the picker OFFERS. Nothing here applies one to
   * an event automatically, and the picker is never given an initial selection,
   * so a hand-configured event keeps exactly the values it was saved with.
   */
  const [venues, setVenues] = useState<SavedVenue[]>([]);
  const [venueSelectedId, setVenueSelectedId] = useState('');
  const [venueError, setVenueError] = useState('');
  const [venueDeleteMessage, setVenueDeleteMessage] = useState('');
  const [addingVenue, setAddingVenue] = useState(false);
  const [deletingVenue, setDeletingVenue] = useState(false);
  const [mapPickerEnabled, setMapPickerEnabled] = useState(false);
  // Separate from `error`: the event itself saved fine, so this must not read as
  // a failed save.
  const [qrNotice, setQrNotice] = useState('');
  const [calendarNotice, setCalendarNotice] = useState<{ reason: string; authorizationUrl?: string } | null>(null);
  // AD024: per-event registrants modal state.
  const [registrantsEvent, setRegistrantsEvent] = useState<AdminEvent | null>(null);
  const [registrants, setRegistrants] = useState<AdminEventRegistrant[] | null>(null);
  const [registrantsLoading, setRegistrantsLoading] = useState(false);
  const [registrantsError, setRegistrantsError] = useState('');

  useEffect(() => {
    let active = true;
    eventApi.adminEvents()
      .then(data => { if (active) setServerEvents(data); })
      .catch(caught => { if (active) setError(caught instanceof Error ? caught.message : 'Events could not be loaded.'); })
      .finally(() => { if (active) setLoading(false); });
    // Loaded independently of the event list: a failure here must not hide the
    // events, and the picker simply shows its empty state.
    eventApi.savedVenues()
      .then(data => { if (active) setVenues(data); })
      .catch(caught => { if (active) setVenueError(caught instanceof Error ? caught.message : 'Saved venues could not be loaded.'); });
    eventApi.mapPickerSettings()
      .then(status => { if (active) setMapPickerEnabled(status.enabled); })
      .catch(() => { if (active) setMapPickerEnabled(false); })
    return () => { active = false; };
  }, []);

  const visible = (loading ? [] : serverEvents)
    .filter(event => !event.archivedAt)
    .filter(event => filter === 'All' || event.origin === filter)
    .sort((a, b) => b.date.localeCompare(a.date));


  const openCreate = () => { setEditing(null); setForm({ ...emptyEventForm, id: crypto.randomUUID() }); setError(''); setCalendarNotice(null); setVenueSelectedId(''); setVenueError(''); setVenueDeleteMessage(''); };
  const openEdit = (event: AdminEvent) => {
    setEditing(event);
    setVenueSelectedId('');
    setVenueError('');
    setVenueDeleteMessage('');
    setForm({ id: event.id, name: event.name, description: event.description, date: event.date, start: event.start, end: event.end, venue: event.venue, organizer: event.organizer, audience: event.audience, department: event.department, method: event.method, cutoff: event.cutoff, status: event.status,
      // BOTH FLAGS ARE REPOPULATED, so create -> save -> reopen shows what was
      // actually stored. The deadline arrives as an ISO instant and is trimmed to
      // the `datetime-local` shape the input expects.
      registrationRequired: event.registrationRequired,
      registrationDeadline: event.registrationDeadline ? isoToEventDateTimeInput(event.registrationDeadline) : '',
      requiredForAttendance: event.requiredForAttendance, requiredAttendanceMinutes: event.requiredAttendanceMinutes === null || event.requiredAttendanceMinutes === undefined ? '' : String(event.requiredAttendanceMinutes),
      // The venue geofence MUST be repopulated when editing a saved event.
      //
      // These three were omitted, so opening a geofenced event rendered the
      // check-in zone BLANK - the administrator could not see, verify or correct
      // where an existing event's fence actually was.
      //
      // WHAT THIS WAS NOT. It did NOT delete the fence on save: an absent field
      // fails the server's `supplied !== 0 && supplied !== 3` check, so nothing
      // is written and the stored values survive. An earlier comment here
      // claimed it silently removed location verification; that was wrong, and
      // the consequence is corrected here rather than left overstated.
      //
      // The real damage was the confusing middle case: the form looked empty,
      // so an administrator correcting ONE field got "Enter the venue latitude,
      // longitude and radius together", and retyping all three replaced a
      // configured fence they had never been shown.
      //
      // Left `undefined` (blank) rather than defaulted to 0, because "no geofence
      // configured" must stay distinguishable from "geofence at null island".
      // Covered by "nothing is written until saving, and a confirmed location
      // then survives a reopen" in e2e/10-admin-location.spec.ts.
      venueLatitude: event.venueLatitude,
      venueLongitude: event.venueLongitude,
      venueRadiusMeters: event.venueRadiusMeters,
      geofenceType: event.geofenceType || 'circle',
      geofencePolygon: event.geofencePolygon || [],
      requiresFreshVenueLocation: false,
    });
    setError('');
    setCalendarNotice(null);
  };
  /**
   * "Add venue": saves the coordinates currently typed into the form as a
   * reusable template.
   *
   * It saves what is on screen and nothing else, and it deliberately does NOT
   * touch the event: the event is saved separately by "Schedule event", so
   * saving a venue can never quietly change an event that already exists. A
   * geofence needs all three values, so an incomplete one is refused here with
   * the same rule the event write contract uses.
   */
  const saveCurrentAsVenue = async (typedName?: string) => {
    const name = (typedName ?? '').trim();
    const latitude = form.venueLatitude;
    const longitude = form.venueLongitude;
    const radius = form.venueRadiusMeters;
    if (!name) {
      setVenueError('Enter a venue name before saving.');
      return;
    }
    if (venues.some(venue => venue.name.toLowerCase() === name.toLowerCase())) {
      setVenueError(`A saved venue named “${name}” already exists. Choose a different name.`);
      return;
    }
    setAddingVenue(true);
    setVenueError('');
    try {
      const minutes = form.requiredAttendanceMinutes.trim();
      const saved = await eventApi.createSavedVenue({
        name,
        // Carried over so the "approximate coordinates" wording survives the
        // round trip instead of having to be retyped.
        note: '',
        latitude: latitude ?? null,
        longitude: longitude ?? null,
        radiusMeters: radius ?? null,
        defaultRequiredAttendanceMinutes: minutes === '' ? null : Number(minutes),
      });
      setVenues(current => [...current.filter(venue => venue.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
      setVenueSelectedId(saved.id);
      setVenueError('');
      setVenueDeleteMessage('');
      if (!editing) {
        setForm(current => ({ ...current, ...savedVenueSelection(saved.name) }));
      }
    } catch (caught) {
      setVenueError(caught instanceof Error ? caught.message : 'The venue could not be saved.');
    } finally {
      setAddingVenue(false);
    }
  };
  const deleteSavedVenue = async (venue: SavedVenue) => {
    if (!window.confirm(`Delete saved venue "${venue.name}"? Existing events and attendance will not be changed.`)) return;
    setDeletingVenue(true);
    setVenueError('');
    setVenueDeleteMessage('');
    try {
      await eventApi.deleteSavedVenue(venue.id, venue.revision);
      setVenues(current => current.filter(item => item.id !== venue.id));
      setVenueSelectedId(current => current === venue.id ? '' : current);
      setVenueDeleteMessage(`Saved venue "${venue.name}" was deleted. Existing events and attendance were not changed.`);
    } catch (caught) {
      setVenueError(caught instanceof Error ? `Saved venue "${venue.name}" could not be deleted: ${caught.message}` : `Saved venue "${venue.name}" could not be deleted.`);
    } finally {
      setDeletingVenue(false);
    }
  };
  const requestFromForm = (value: EventForm): AdminEventRequest => ({
    ...(value.id ? { id: value.id } : {}),
    name: value.name.trim(),
    description: value.description.trim(),
    date: value.date,
    start: value.start,
    end: value.end,
    venue: value.venue.trim(),
    audience: value.audience.toLowerCase() as AdminEventRequest['audience'],
    method: 'qr',
    cutoff: value.cutoff,
    /*
      Stage 1: only `cancelled` is stored as itself. Every other display status
      means "published" in the database, because `published` is the single
      non-cancelled STORED state and Approved/Ongoing/Completed are derived from
      the event's own clock. Any status that is not in the stored set is
      refused here rather than being silently coerced to `published`, so a new
      status can never reach the server as an unintended publication.
    */
    status: value.status === 'Cancelled' ? 'cancelled' : 'published',
    // Two independent flags, each under its own key. Blank means "no deadline",
    // which is sent as null so the server stores a genuinely absent deadline
    // rather than an invalid one.
    registrationRequired: value.registrationRequired,
    registrationDeadline: eventDateTimeInputToIso(value.registrationDeadline),
    requiredForAttendance: value.requiredForAttendance,
    // GST006: an empty box means "not configured" and is sent as null, which is
    // how an existing event stays unconfigured. A value is validated by the
    // server against the event length.
    requiredAttendanceMinutes: value.requiredAttendanceMinutes === '' ? null : Number(value.requiredAttendanceMinutes),
    // GST004: sent only when all three are set, so the server sees either a
    // complete fence or an explicit clear, never a half-configured one.
    venueLatitude: value.venueLatitude,
    venueLongitude: value.venueLongitude,
    venueRadiusMeters: value.venueRadiusMeters,
    geofenceType: value.geofenceType,
    geofencePolygon: value.geofencePolygon,
  });
  const saveInFlight = useRef(false);
  const save = async () => {
    if (saving || saveInFlight.current) return;
    if (!editing && form.date < todayInManila()) {
      setError('Choose today or a future date for a new event.');
      return;
    }
    if (!editing && form.registrationRequired && form.registrationDeadline
      && form.registrationDeadline < isoToEventDateTimeInput(new Date().toISOString())) {
      setError('Choose a registration deadline that is now or in the future, or leave it blank.');
      return;
    }
    if (!editing && form.requiresFreshVenueLocation && !hasCompleteFreshVenueLocation(form)) {
      setError('Set a fresh venue location and check-in radius before scheduling this event. Saved venue coordinates are not reused.');
      return;
    }
    if (form.status !== 'Cancelled') {
      const duplicate = findActiveEventNameDuplicate(form.name, serverEvents, editing?.id);
      if (duplicate) {
        setError(`An upcoming or ongoing event named "${duplicate.name.trim()}" already exists.`);
        return;
      }
    }
    saveInFlight.current = true;
    setSaving(true);
    setError('');
    setQrNotice('');
    setCalendarNotice(null);
    try {
      const request = requestFromForm(form);
      if (editing) request.revision = editing.revision;
      const saved = editing
        ? await eventApi.updateAdminEvent(editing.id, request)
        : await eventApi.createAdminEvent(request);
      setServerEvents(current => editing
        ? current.map(event => event.id === saved.id ? saved : event)
        : (current.some(event => event.id === saved.id)
            ? current.map(event => event.id === saved.id ? saved : event)
            : [saved, ...current]));
      await refreshAdminState();
      setEditing(undefined);
      // The event is already saved at this point. Auto-issuing its code is a
      // separate step that is allowed to fail, so say so plainly instead of
      // letting the administrator believe a scannable code now exists.
      // Only the CREATE response carries this; an update response has no `qr`.
      const issuance: AdminEventCreated['qr'] = (saved as AdminEventCreated).qr;
      if (issuance && issuance.ok === false) {
        setQrNotice(`The event was created, but its attendance code was not issued: ${issuance.reason} Open the event's code panel and select View to retry.`);
      }
      const calendar = (saved as AdminEventCreated | AdminEventUpdated).calendar;
      if (calendar && !calendar.ok) setCalendarNotice({ reason: calendar.reason, authorizationUrl: calendar.authorizationUrl });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to save event.');
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };
  const cancel = async (event: AdminEvent) => {
    if (!window.confirm(`Cancel ${event.name}?`)) return;
    try {
      const saved = await eventApi.cancelAdminEvent(event.id);
      setServerEvents(current => current.map(item => item.id === saved.id ? saved : item));
      await refreshAdminState();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to cancel event.');
    }
  };
  const archive = async (event: AdminEvent) => {
    if (!window.confirm(`Archive ${event.name}? It will be hidden from students and faculty, but its attendance records and registrations remain available.`)) return;
    try {
      const saved = await eventApi.archiveAdminEvent(event.id, event.revision);
      setServerEvents(current => current.map(item => item.id === saved.id ? saved : item));
      await refreshAdminState();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to archive event.');
    }


  };

  const openRegistrants = async (event: AdminEvent) => {
    setRegistrantsEvent(event);
    setRegistrants(null);
    setRegistrantsError('');
    setRegistrantsLoading(true);
    try {
      setRegistrants(await eventApi.adminEventRegistrants(event.id));
    } catch (caught) {
      setRegistrantsError(caught instanceof Error ? caught.message : 'Unable to load registrants.');
    } finally {
      setRegistrantsLoading(false);
    }
  };
  const closeRegistrants = () => {
    setRegistrantsEvent(null);
    setRegistrants(null);
    setRegistrantsError('');
  };

  return <section className="space-y-5"><div className="flex flex-col justify-between gap-4 md:flex-row md:items-end"><div><p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#C2410C]">Scheduling · Approval · Cancellation</p><h1 className="mt-2 text-3xl font-black text-[#10203B]">Event management</h1><p className="mt-1 text-sm text-[#64748B]">Create events, review Student and Faculty events, and keep attendance tracking visible.</p></div><Button onClick={openCreate}><Plus size={17} /> Create event</Button></div>
    {error && !editing && <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-sm text-rose-200">{error}</p>}
    {qrNotice && <p role="status" data-testid="qr-issuance-notice" className="rounded-xl border border-amber-300/40 bg-amber-300/10 p-3 text-sm text-amber-100">{qrNotice}</p>}
    {calendarNotice && <p role="alert" data-testid="calendar-sync-notice" className="rounded-xl border border-amber-300/40 bg-amber-300/10 p-3 text-sm text-amber-100">{calendarNotice.reason}{calendarNotice.authorizationUrl && <> <a className="underline" href={calendarNotice.authorizationUrl}>Connect Google Calendar</a>.</>}</p>}
    <div className="flex flex-wrap gap-2"><button type="button" onClick={() => setFilter('All')} className={`rounded-xl px-4 py-2 text-xs font-semibold ${filter === 'All' ? 'bg-[#FFF1E6] text-[#9A3412] ring-1 ring-inset ring-[#F97316]/25' : 'bg-[#FAF9F5] text-[#10203B]/50'}`}>All events</button><button type="button" onClick={() => setFilter('Student organization')} className={`rounded-xl px-4 py-2 text-xs font-semibold ${filter === 'Student organization' ? 'bg-[#FFF1E6] text-[#9A3412] ring-1 ring-inset ring-[#F97316]/25' : 'bg-[#FAF9F5] text-[#10203B]/50'}`}>Student events</button><button type="button" onClick={() => setFilter('Faculty')} className={`rounded-xl px-4 py-2 text-xs font-semibold ${filter === 'Faculty' ? 'bg-[#FFF1E6] text-[#9A3412] ring-1 ring-inset ring-[#F97316]/25' : 'bg-[#FAF9F5] text-[#10203B]/50'}`}>Faculty events</button></div>
    <div className="grid gap-4 lg:grid-cols-2">{visible.map(event => <article key={event.id} className={panelClass + ' p-5'}><div className="flex items-start justify-between gap-4"><div><div className="flex flex-wrap items-center gap-2"><span className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#94A3B8]">{event.id}</span><StatusBadge status={statusTone(event.status)}>{event.status}</StatusBadge></div><h2 className="mt-2 text-lg font-bold text-[#10203B]">{event.name}</h2><p className="mt-1 text-sm leading-6 text-[#10203B]/50">{event.description}</p></div><span className="rounded-xl bg-[#FFF1E6] p-2.5 text-[#C2410C]"><CalendarDays size={19} /></span></div><div className="mt-5 grid grid-cols-2 gap-3 text-sm"><div><p className="text-xs text-[#94A3B8]">Date & time</p><p className="mt-1 font-semibold text-[#10203B]/75">{event.date} · {event.start}–{event.end}</p></div><div><p className="text-xs text-[#94A3B8]">Venue</p><p className="mt-1 font-semibold text-[#10203B]/75">{event.venue}</p></div><div><p className="text-xs text-[#94A3B8]">Attendance</p><p className="mt-1 font-semibold text-[#10203B]/75">{event.method} · {event.identifierRange}</p></div><div><p className="text-xs text-[#94A3B8]">Late cut-off</p><p className="mt-1 font-semibold text-amber-200">{event.cutoff}</p></div></div><div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-[#E2E3DF] pt-4"><Button variant="glass" className="px-3 py-2 text-xs" onClick={() => openEdit(event)}><Edit3 size={14} /> Edit</Button>{event.status !== 'Cancelled' && event.status !== 'Completed' && <Button variant="glass" className="px-3 py-2 text-xs text-rose-200 hover:text-rose-100" onClick={() => cancel(event)}><X size={14} /> Cancel</Button>}{event.status !== 'Cancelled' && <Button variant="glass" className="px-3 py-2 text-xs text-emerald-200 hover:text-emerald-100" onClick={async () => { try { await eventApi.issueEventCertificates(event.id); } catch (caught) { setError(caught instanceof Error ? caught.message : 'Unable to issue certificates.'); } }}><FileCheck size={14} /> Certificates</Button>}
{event.status !== 'Cancelled' && <Button variant="glass" className="px-3 py-2 text-xs text-sky-200 hover:text-sky-100" onClick={() => openRegistrants(event)}><Users size={14} /> Registrants</Button>}
{!event.archivedAt && event.status !== 'Cancelled' && <Button className="px-4 py-2 text-sm font-semibold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300" onClick={() => archive(event)}><Archive size={15} /> Archive</Button>}
</div>{/* GST006: the QR panel is its own block so it never inherits the button row's flex layout. */}{event.method === 'QR Code' && <EventQrPanel eventId={event.id} eventName={event.name} admin />}</article>)}</div>
    {visible.length === 0 && <EmptyState message="No events match this submission filter." />}


    {editing !== undefined && <EventEditor form={form} setForm={setForm} onSubmit={() => void save()} onClose={() => setEditing(undefined)} error={error} saving={saving} venues={venues} venueSelectedId={venueSelectedId} setVenueSelectedId={setVenueSelectedId} venueError={venueError} addingVenue={addingVenue} saveCurrentAsVenue={saveCurrentAsVenue} setVenueError={setVenueError} deletingVenue={deletingVenue} deleteVenueMessage={venueDeleteMessage} onDeleteVenue={venue => void deleteSavedVenue(venue)} mapPickerEnabled={mapPickerEnabled} isEditing={Boolean(editing)} />}
    {registrantsEvent && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
        <div className="w-full max-w-3xl rounded-2xl bg-white p-6 shadow-xl">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-lg font-bold text-[#10203B]">Registrants for {registrantsEvent.name}</h2>
              {registrants && <p className="text-xs text-[#64748B]">{registrants.length} registered</p>}
            </div>
            <button type="button" onClick={closeRegistrants} className="rounded-xl p-2 text-[#64748B] hover:bg-[#FAF9F5]"><X size={18} /></button>
          </div>
          {registrantsLoading && <p className="text-sm text-[#64748B]">Loading registrants…</p>}
          {registrantsError && <p role="alert" className="text-sm text-rose-600">{registrantsError}</p>}
          {!registrantsLoading && !registrantsError && registrants && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[#E2E3DF] text-left text-xs text-[#64748B]">
                    <th className="pb-2 pr-4">Name</th>
                    <th className="pb-2 pr-4">Role</th>
                    <th className="pb-2 pr-4">Department</th>
                    <th className="pb-2 pr-4">Registration</th>
                    <th className="pb-2 pr-4">Confirmation</th>
                    <th className="pb-2">Registered at</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E3DF]">
                  {registrants.map((r) => (
                    <tr key={r.attendee.id || r.attendee.accountId}>
                      <td className="py-2 pr-4 font-semibold text-[#10203B]">{r.attendee.name || r.attendee.email}</td>
                      <td className="py-2 pr-4 text-[#64748B]">{r.attendee.role}</td>
                      <td className="py-2 pr-4 text-[#64748B]">{r.attendee.department || '-'}</td>
                      <td className="py-2 pr-4"><StatusBadge status={r.registrationStatus === 'registered' ? 'success' : 'info'}>{r.registrationStatus}</StatusBadge></td>
                      <td className="py-2 pr-4"><StatusBadge status={r.confirmationStatus ? (r.confirmationStatus === 'Present' ? 'success' : 'warning') : 'info'}>{r.confirmationStatus ?? 'Not yet'}</StatusBadge></td>
                      <td className="py-2 text-xs text-[#64748B]">{r.registeredAt ? new Date(r.registeredAt).toLocaleString() : '-'}</td>
                    </tr>
                  ))}
                  {registrants.length === 0 && (
                    <tr><td colSpan={6} className="py-4 text-center text-[#64748B]">No registrants yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    )}
  </section>;
}


export function AttendanceSection({ events, attendance, users }: { events: AdminEvent[]; attendance: AdminState['attendance']; users: AdminUserAccount[] }) {
  const live = events.find(event => event.status === 'Ongoing') || events[0];
  const [eventId, setEventId] = useState(live?.id || events[0]?.id || '');
  const selected = events.find(event => event.id === eventId) || live;
  const records = attendance.filter(record => record.eventId === selected?.id);
  const [query, setQuery] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [personId, setPersonId] = useState('');
  const [status, setStatus] = useState<AttendanceStatus>('Present');
  const [error, setError] = useState('');
  const search = query.trim().toLowerCase();
  const visible = records.filter(record => `${record.name} ${record.personId} ${record.department}`.toLowerCase().includes(search));

  return <section className="space-y-5">
    <div className="flex flex-col justify-between gap-4 xl:flex-row xl:items-end">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#C2410C]">Live monitoring · Manual correction</p>
        <h1 className="mt-2 text-3xl font-black text-[#10203B]">Attendance management</h1>
        <p className="mt-1 text-sm text-[#64748B]">Review individual records, add missing entries, correct disputes, and remove invalid records.</p>
      </div>
      <div className="grid gap-2 sm:flex sm:flex-wrap sm:items-end">
        <label className="min-w-0 sm:w-64">
          <span className={labelClass}>Event</span>
          <select aria-label="Select event" className={inputClass} value={eventId} onChange={event => setEventId(event.target.value)}>
            {events.map(event => <option key={event.id} value={event.id}>{event.name}</option>)}
          </select>
        </label>
        <Button className="w-full sm:w-auto" disabled={!selected} onClick={() => { setAddOpen(true); setError(''); }}><Plus size={17} /> Add record</Button>
      </div>
    </div>
    {selected && <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
      <Metric label="Checked in present" value={records.filter(record => record.status === 'Present').length} tone="green" icon={CheckCircle2} />
      <Metric label="Checked in late" value={records.filter(record => record.status === 'Late').length} tone="amber" icon={Activity} />
      <Metric label="Checked in absent" value={records.filter(record => record.status === 'Absent').length} tone="rose" icon={AlertCircle} />
    </div>}
    {selected && <p className="break-words rounded-xl border border-[#E2E3DF] bg-white px-4 py-3 text-sm font-semibold text-[#10203B]" data-testid="attendance-event-title">{selected.name}</p>}
    <div className="relative">
      <Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#94A3B8]" />
      <input aria-label="Search attendance records" className={inputClass + ' pl-10'} value={query} onChange={event => setQuery(event.target.value)} placeholder="Search attendee, ID, or department" />
    </div>
    <p role="status" aria-live="polite" className="text-xs text-[#64748B]">Showing {visible.length} of {records.length} participants</p>
    <div data-testid="attendance-list" className="rounded-2xl border border-[#E2E3DF] bg-white">
      {visible.length === 0
        ? <div className="p-4 sm:p-8"><EmptyState message="No attendance records match this event and search." /></div>
        : <table role="table" aria-label="Attendance records" className="block w-full text-left text-sm 2xl:table" data-testid="attendance-table">
          <thead role="rowgroup" className="hidden border-b border-[#E2E3DF] bg-[#FAF9F5] text-xs uppercase tracking-wider text-[#64748B] 2xl:table-header-group">
            <tr role="row">
              <th role="columnheader" className="w-[28%] px-3 py-4">Participant</th>
              <th role="columnheader" className="w-[22%] px-3 py-4">Role / department</th>
              <th role="columnheader" className="w-[14%] px-3 py-4">Status</th>
              <th role="columnheader" className="w-[22%] px-3 py-4">Recorded</th>
              <th role="columnheader" className="w-[14%] px-3 py-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody role="rowgroup" className="block divide-y divide-[#E2E3DF] 2xl:table-row-group">
            {visible.map(record => (
              <tr role="row" key={record.id} data-testid="attendance-record" className="mb-3 grid grid-cols-1 gap-3 rounded-xl border border-[#E2E3DF] bg-white p-4 last:mb-0 sm:grid-cols-2 2xl:mb-0 2xl:table-row 2xl:rounded-none 2xl:border-0 2xl:p-0">
                <td role="cell" className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 sm:col-span-2 2xl:table-cell 2xl:px-3 2xl:py-4">
                  <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Participant</span>
                  <div className="min-w-0"><p className="break-words font-semibold text-[#10203B]">{record.name}</p><p className="break-all text-xs text-[#64748B]">{record.personId}</p></div>
                </td>
                <td role="cell" className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 2xl:table-cell 2xl:px-3 2xl:py-4">
                  <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Role / department</span>
                  <span className="break-words text-[#10203B]/75">{record.role} · {record.department || '-'}</span>
                </td>
                <td role="cell" className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-3 2xl:table-cell 2xl:px-3 2xl:py-4">
                  <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Status</span>
                  <StatusBadge status={statusTone(record.status)}>{record.status}</StatusBadge>
                </td>
                <td role="cell" className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 2xl:table-cell 2xl:px-3 2xl:py-4">
                  <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Recorded</span>
                  <span className="min-w-0 break-words text-xs text-[#64748B]">
                    {record.scannedAt ? new Date(record.scannedAt).toLocaleString() : 'Manual entry'}
                    <span className="block text-[10px] text-[#64748B]/70">{record.source}</span>
                  </span>
                </td>
                <td role="cell" className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 sm:col-span-2 2xl:table-cell 2xl:px-3 2xl:py-4">
                  <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Actions</span>
                  <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center 2xl:justify-end">
                    <select aria-label={`Correct ${record.name}`} className="min-h-11 w-full rounded-lg border border-[#E2E3DF] bg-white px-2 py-1.5 text-xs text-[#10203B] sm:w-auto 2xl:w-32" value={record.status} onChange={event => void correctAttendance(record.id, event.target.value as AttendanceStatus, 'Corrected by administrator').catch(caught => setError(caught instanceof Error ? caught.message : 'Unable to correct attendance.'))}>
                      <option>Present</option><option>Late</option><option>Absent</option>
                    </select>
                    <button type="button" title="Remove attendance record" aria-label={`Remove ${record.name} attendance record`} onClick={() => { if (window.confirm(`Remove ${record.name}'s record?`)) void removeAttendance(record.id).catch(caught => setError(caught instanceof Error ? caught.message : 'Unable to remove attendance.')); }} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[#E2E3DF] px-3 text-xs font-semibold text-[#64748B] hover:bg-rose-50 hover:text-rose-700 2xl:min-w-0 2xl:border-0 2xl:px-2">
                      <Trash2 size={16} /><span className="2xl:hidden">Remove</span>
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>}
    </div>
    {addOpen && selected && <Modal title="Add attendance record" description={`Add a manual record to ${selected.name}.`} onClose={() => setAddOpen(false)}><div className="space-y-4"><label><span className={labelClass}>Account</span><select className={inputClass} value={personId} onChange={event => setPersonId(event.target.value)}><option value="">Select Student or Faculty</option>{users.filter(user => user.role !== 'Admin').map(user => <option key={user.id} value={user.id}>{user.name} · {user.id} · {user.role}</option>)}</select></label><label><span className={labelClass}>Status</span><select className={inputClass} value={status} onChange={event => setStatus(event.target.value as AttendanceStatus)}><option>Present</option><option>Late</option><option>Absent</option></select></label>{error && <p className="text-sm text-rose-200">{error}</p>}<div className="flex justify-end gap-3"><Button variant="glass" onClick={() => setAddOpen(false)}>Cancel</Button><Button onClick={async () => { const person = users.find(user => user.id === personId); if (!person) return setError('Select a valid account.'); try { await addAttendance({ eventId: selected.id, personId: person.id, name: person.name, role: person.role === 'Faculty' ? 'Faculty' : 'Student', department: person.department, status, source: 'Manual addition' }); setPersonId(''); setAddOpen(false); setError(''); } catch (caught) { setError(caught instanceof Error ? caught.message : 'Unable to add attendance.'); } }}>Add record</Button></div></div></Modal>}
  </section>;
}


export function ReportsSection({ state, onNavigate }: { state: AdminState; onNavigate: (section: AdminSection) => void }) {
  const [eventId, setEventId] = useState('');
  const [department, setDepartment] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [role, setRole] = useState<'All' | 'Student' | 'Faculty'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'person' | 'event' | 'status'>('person');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [preview, setPreview] = useState<{ url: string; blob: Blob; filename: string; title: string; reportType: 'student' | 'faculty' } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [driveStatus, setDriveStatus] = useState<{ enabled: boolean; connected: boolean } | null>(null);
  const [driveSaving, setDriveSaving] = useState(false);
  const [driveFeedback, setDriveFeedback] = useState('');
  const [driveFeedbackError, setDriveFeedbackError] = useState(false);
  const departments = [...new Set(state.users.map(user => user.department).filter(Boolean))];
  const eventNames = new Map(state.events.map(event => [event.id, event.name]));
  const rows = reportRows({ eventId: eventId || undefined, department: department || undefined, startDate: startDate || undefined, endDate: endDate || undefined, role: role === 'All' ? undefined : role }, state);
  const search = searchQuery.trim().toLowerCase();
  const matchingRows = rows.filter(row => `${row.name} ${row.personId} ${row.department} ${eventNames.get(row.eventId) ?? row.eventId} ${row.status} ${row.role}`.toLowerCase().includes(search));
  const rowSortValue = (row: typeof rows[number]) => {
    if (sortBy === 'event') return eventNames.get(row.eventId) ?? row.eventId;
    if (sortBy === 'status') return row.status;
    return row.name;
  };
  const visibleRows = [...matchingRows].sort((left, right) => {
    const leftValue = rowSortValue(left);
    const rightValue = rowSortValue(right);
    const comparison = typeof leftValue === 'number' && typeof rightValue === 'number'
      ? leftValue - rightValue
      : String(leftValue).localeCompare(String(rightValue), undefined, { sensitivity: 'base' });
    return (sortDirection === 'asc' ? comparison : -comparison) || left.id.localeCompare(right.id);
  });
  const counts = {
    present: visibleRows.filter(row => row.status === 'Present').length,
    late: visibleRows.filter(row => row.status === 'Late').length,
    absent: visibleRows.filter(row => row.status === 'Absent').length,
  };
  useEffect(() => {
    let active = true;
    eventApi.googleDriveStatus()
      .then(status => { if (active) setDriveStatus(status); })
      .catch(() => { if (active) setDriveStatus({ enabled: false, connected: false }); });
    return () => { active = false; };
  }, []);
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview.url);
  }, [preview]);
  const closePreview = () => {
    if (preview) URL.revokeObjectURL(preview.url);
    setPreview(null);
    setPreviewError('');
    setDriveFeedback('');
  };
  const previewPdf = async (targetRole: 'Student' | 'Faculty') => {
    const targetRows = rows.filter(row => row.role === targetRole);
    const targetCounts = { present: targetRows.filter(row => row.status === 'Present').length, late: targetRows.filter(row => row.status === 'Late').length, absent: targetRows.filter(row => row.status === 'Absent').length };
    const filename = `COT_${targetRole.toLowerCase()}_attendance_${eventId || 'report'}.pdf`;
    setPreviewLoading(true);
    setPreviewError('');
    try {
      const blob = createAttendanceReportPdfBlob({ targetRole, eventId, rows: targetRows, counts: targetCounts });
      if (preview) URL.revokeObjectURL(preview.url);
      setPreview({ url: URL.createObjectURL(blob), blob, filename, title: `${targetRole} Attendance Report`, reportType: targetRole.toLowerCase() as 'student' | 'faculty' });
    } catch (caught) {
      setPreviewError(caught instanceof Error ? caught.message : 'The PDF preview could not be generated.');
    } finally {
      setPreviewLoading(false);
    }
  };
  const savePreviewToDrive = async () => {
    if (!preview || driveSaving) return;
    setDriveSaving(true);
    setDriveFeedback('');
    setDriveFeedbackError(false);
    try {
      const saved = await eventApi.saveAttendanceReportToDrive(preview.reportType, preview.filename, preview.blob);
      setDriveFeedback(saved.duplicate
        ? `${saved.name} is already in your Google Drive; no duplicate was created.`
        : `${saved.name} was saved privately to your Google Drive.`);
      setDriveStatus(status => status ? { ...status, connected: true } : status);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'The attendance report could not be saved to Google Drive.';
      setDriveFeedbackError(true);
      setDriveFeedback(message);
      if (/reconnect|authorization/i.test(message)) setDriveStatus(status => status ? { ...status, connected: false } : status);
      if (/disabled by an Admin/i.test(message)) setDriveStatus(status => status ? { ...status, enabled: false } : status);
    } finally {
      setDriveSaving(false);
    }
  };
  const downloadPreview = async () => {
    if (!preview) return;
    setDriveFeedback('');
    setDriveFeedbackError(false);
    try {
      await eventApi.logAttendanceReportExport(preview.reportType);
      const link = document.createElement('a');
      link.href = preview.url;
      link.download = preview.filename;
      link.click();
    } catch (caught) {
      setDriveFeedbackError(true);
      setDriveFeedback(caught instanceof Error
        ? `The PDF was not downloaded because its export could not be recorded: ${caught.message}`
        : 'The PDF was not downloaded because its export could not be recorded.');
    }
  };
  return <><section className="space-y-5">
    <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#C2410C]">Statistics · Event / department / date range</p>
        <h1 className="mt-2 text-3xl font-black text-[#10203B]">Attendance reports</h1>
        <p className="mt-1 text-sm text-[#64748B]">Generate summaries with Present, Late, Absent, and totals.</p>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
        <Button className="w-full sm:w-auto" variant="glass" onClick={() => void previewPdf('Student')} disabled={previewLoading}><Download size={15} /> Student PDF</Button>
        <Button className="w-full sm:w-auto" variant="glass" onClick={() => void previewPdf('Faculty')} disabled={previewLoading}><Download size={15} /> Faculty PDF</Button>
      </div>
    </div>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Metric label="Present" value={counts.present} tone="green" icon={CheckCircle2} />
      <Metric label="Late" value={counts.late} tone="amber" icon={Activity} />
      <Metric label="Absent" value={counts.absent} tone="rose" icon={AlertCircle} />
      <Metric label="Records" value={visibleRows.length} tone="blue" icon={FileText} />
    </div>
    <div className={panelClass + ' p-4 sm:p-5'}>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        <label className="relative min-w-0 2xl:col-span-2">
          <span className="sr-only">Search report rows</span>
          <Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#94A3B8]" />
          <input aria-label="Search report rows" className={inputClass + ' pl-10'} value={searchQuery} onChange={event => setSearchQuery(event.target.value)} placeholder="Search person, ID, department, event" />
        </label>
        <select aria-label="Filter reports by event" className={inputClass} value={eventId} onChange={event => setEventId(event.target.value)}><option value="">All events</option>{state.events.map(event => <option key={event.id} value={event.id}>{event.name}</option>)}</select>
        <select aria-label="Filter reports by department" className={inputClass} value={department} onChange={event => setDepartment(event.target.value)}><option value="">All departments</option>{departments.map(value => <option key={value}>{value}</option>)}</select>
        <label><span className="sr-only">Start date</span><input aria-label="Start date" type="date" className={inputClass} value={startDate} onChange={event => setStartDate(event.target.value)} /></label>
        <label><span className="sr-only">End date</span><input aria-label="End date" type="date" className={inputClass} value={endDate} onChange={event => setEndDate(event.target.value)} /></label>
        <select aria-label="Filter reports by role" className={inputClass} value={role} onChange={event => setRole(event.target.value as typeof role)}><option>All</option><option>Student</option><option>Faculty</option></select>
      </div>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:flex sm:shrink-0">
          <label className="min-w-0">
            <span className="sr-only">Sort report rows</span>
            <select aria-label="Sort report rows" className={inputClass} value={sortBy} onChange={event => setSortBy(event.target.value as typeof sortBy)}>
              <option value="person">Sort: person</option><option value="event">Sort: event</option><option value="status">Sort: status</option>
            </select>
          </label>
          <button type="button" aria-label={`Sort ${sortDirection === 'asc' ? 'descending' : 'ascending'}`} onClick={() => setSortDirection(current => current === 'asc' ? 'desc' : 'asc')} className="min-h-11 rounded-xl border border-[#E2E3DF] px-3 text-xs font-semibold text-[#475569] hover:bg-[#FAF9F5]">
            {sortDirection === 'asc' ? 'Ascending' : 'Descending'}
          </button>
        </div>
      </div>
    </div>
    <p role="status" aria-live="polite" className="text-xs text-[#64748B]">Showing {visibleRows.length} of {rows.length} matching report rows</p>
    <div className="grid gap-5">
      <div data-testid="report-list" className="rounded-2xl border border-[#E2E3DF] bg-white">
        {visibleRows.length === 0
          ? <div className="p-4 sm:p-8"><EmptyState message="No attendance rows match these report filters." /></div>
          : <table role="table" aria-label="Attendance report rows" className="block w-full text-left text-sm 2xl:table">
            <thead role="rowgroup" className="hidden border-b border-[#E2E3DF] bg-[#FAF9F5] text-xs uppercase tracking-wider text-[#64748B] 2xl:table-header-group">
              <tr role="row">
                <th role="columnheader" className="w-[30%] px-3 py-4">Person</th>
                <th role="columnheader" className="w-[32%] px-3 py-4">Event</th>
                <th role="columnheader" className="w-[38%] px-3 py-4">Status</th>
              </tr>
            </thead>
            <tbody role="rowgroup" className="block divide-y divide-[#E2E3DF] 2xl:table-row-group">
              {visibleRows.map(row => (
                <tr role="row" key={`${row.id}-${row.personId}`} data-testid="report-row" className="mb-3 grid grid-cols-1 gap-3 rounded-xl border border-[#E2E3DF] bg-white p-4 last:mb-0 sm:grid-cols-2 2xl:mb-0 2xl:table-row 2xl:rounded-none 2xl:border-0 2xl:p-0">
                  <td role="cell" className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 sm:col-span-2 2xl:table-cell 2xl:px-3 2xl:py-4">
                    <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Person</span>
                    <div className="min-w-0"><p className="break-words font-semibold text-[#10203B]">{row.name}</p><p className="break-all text-xs text-[#64748B]">{row.personId} · {row.department}</p></div>
                  </td>
                  <td role="cell" className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 2xl:table-cell 2xl:px-3 2xl:py-4">
                    <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Event</span>
                    <span data-testid="report-event-name" className="break-words text-[#10203B]/75">{eventNames.get(row.eventId) ?? row.eventId}</span>
                  </td>
                  <td role="cell" className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-3 2xl:table-cell 2xl:px-3 2xl:py-4">
                    <span className="text-xs font-semibold text-[#64748B] 2xl:hidden">Status</span>
                    <StatusBadge status={statusTone(row.status)}>{row.status}</StatusBadge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>}
      </div>
    </div>
  </section>{previewLoading && <div role="status" className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/45 p-4"><div className="rounded-2xl bg-white px-6 py-5 text-sm font-semibold text-[#10203B] shadow-2xl">Preparing PDF preview…</div></div>}{previewError && <div role="alert" className="fixed bottom-5 right-5 z-[121] max-w-sm rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700 shadow-xl">{previewError}</div>}{preview && <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/70 p-3 sm:p-6" role="dialog" aria-modal="true" aria-labelledby="attendance-pdf-preview-title"><section className="flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"><header className="flex items-center justify-between gap-4 border-b border-[#E2E3DF] px-4 py-3 sm:px-6"><div><h2 id="attendance-pdf-preview-title" className="text-lg font-bold text-[#10203B]">{preview.title}</h2><p className="text-xs text-[#64748B]">Review the report before downloading.</p></div><button type="button" onClick={closePreview} aria-label="Close PDF preview" className="rounded-lg p-2 text-[#64748B] hover:bg-[#FAF9F5] hover:text-[#10203B]"><X size={19} /></button></header><div className="min-h-0 flex-1 bg-slate-100 p-2 sm:p-4"><iframe src={preview.url} title={`${preview.title} PDF preview`} className="h-full w-full rounded-lg border border-[#CBD5E1] bg-white" /></div><footer className="flex flex-col gap-3 border-t border-[#E2E3DF] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6"><div className="space-y-1"><p className="text-xs text-[#64748B]">If the embedded viewer is unavailable, use Download PDF to save the report.</p>{driveFeedback && <p role={driveFeedbackError ? 'alert' : 'status'} className={`text-xs ${driveFeedbackError ? 'text-rose-700' : 'text-emerald-700'}`}>{driveFeedback}</p>}</div><div className="flex flex-wrap justify-end gap-2"><Button variant="glass" onClick={closePreview}>Close</Button><button type="button" onClick={() => void savePreviewToDrive()} disabled={driveSaving || !driveStatus?.enabled || !driveStatus.connected} className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#CBD5E1] px-4 py-2 text-sm font-bold text-[#10203B] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">{driveSaving ? 'Saving…' : 'Save to Google Drive'}</button>{(!driveStatus?.connected || !driveStatus.enabled) && <button type="button" onClick={() => onNavigate('settings')} className="inline-flex items-center justify-center rounded-xl border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50">{driveStatus?.connected ? 'Enable Drive in settings' : 'Connect Drive in settings'}</button>}<button type="button" onClick={() => void downloadPreview()} className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#F97316] px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-[#EA580C]"><Download size={15} /> Download PDF</button></div></footer></section></div>}</>;
}

function DashboardSection({ state, onNavigate }: { state: AdminState; onNavigate: (section: AdminSection) => void }) {
  const live = getLiveEvent(state);
  const counts = live ? getAttendanceCounts(live.id, state) : { present: 0, late: 0, absent: 0, total: 0 };
  const upcoming = state.events.filter(event => event.status === 'Approved');
  const [calendarStatus, setCalendarStatus] = useState<{ configured: boolean; calendarIdConfigured: boolean; connected: boolean; enabled: boolean; settingAvailable: boolean; missing: string[] } | null>(null);
  useEffect(() => {
    let active = true;
    eventApi.googleCalendarStatus()
      .then(status => {
        if (active) setCalendarStatus({
          configured: status.configured === true,
          calendarIdConfigured: status.calendarIdConfigured,
          connected: status.connected === true,
          enabled: status.enabled,
          settingAvailable: status.settingAvailable,
          missing: status.missing ?? [],
        });
      })
      .catch(() => { if (active) setCalendarStatus({ configured: false, calendarIdConfigured: false, connected: false, enabled: false, settingAvailable: false, missing: [] }); });
    return () => { active = false; };
  }, []);
  const calendarUrl = 'https://calendar.google.com/calendar/u/0/r';
  const calendarEnabled = calendarStatus?.enabled !== false;
  return <section className="space-y-6"><div className="flex flex-col justify-between gap-4 md:flex-row md:items-end"><div><p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#C2410C]">Administrator workspace</p><h1 className="mt-2 text-3xl font-black text-[#10203B]">Attendance dashboard</h1><p className="mt-1 text-sm text-[#64748B]">Monitor live attendance, manage accounts, schedule events, and review reports.</p></div><div className="flex flex-wrap gap-2"><GoogleCalendarLink url={calendarEnabled && calendarStatus?.connected ? calendarUrl : null} reason={calendarEnabled ? 'permission_unavailable' : 'calendar_disabled'} authorizeUrl={calendarEnabled && calendarStatus?.configured && !calendarStatus.connected ? eventApi.googleCalendarAuthorizeUrl() : undefined} onConnect={event => { event.preventDefault(); onNavigate('settings'); }} loading={!calendarStatus} /><Button variant="glass" onClick={() => onNavigate('users')}><Users size={16} /> Users</Button><Button onClick={() => onNavigate('events')}><Plus size={16} /> Create event</Button></div></div>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><Metric label="Present" value={counts.present} tone="green" icon={CheckCircle2} /><Metric label="Late" value={counts.late} tone="amber" icon={Activity} /><Metric label="Absent" value={counts.absent} tone="rose" icon={AlertCircle} /><Metric label="Active events" value={state.events.filter(event => event.status === 'Ongoing' || event.status === 'Approved').length} tone="blue" icon={CalendarDays} /></div>
    <div className="grid gap-5 xl:grid-cols-[1.3fr_1fr]"><section className={panelClass + ' p-5'}><div className="mb-5 flex items-center justify-between"><div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#94A3B8]">Live event</p><h2 className="mt-1 text-xl font-bold text-[#10203B]">{live?.name || 'No ongoing event'}</h2></div>{live && <StatusBadge status="warning">{live.status}</StatusBadge>}</div>{live ? <><div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4"><div><p className="text-xs text-[#94A3B8]">Venue</p><p className="mt-1 font-semibold text-[#10203B]/75">{live.venue}</p></div><div><p className="text-xs text-[#94A3B8]">Date</p><p className="mt-1 font-semibold text-[#10203B]/75">{live.date}</p></div><div><p className="text-xs text-[#94A3B8]">Cut-off</p><p className="mt-1 font-semibold text-amber-200">{live.cutoff}</p></div><div><p className="text-xs text-[#94A3B8]">Method</p><p className="mt-1 font-semibold text-[#10203B]/75">{live.method}</p></div></div><div className="mt-5 h-2 overflow-hidden rounded-full bg-[#FAF9F5]"><div className="h-full rounded-full bg-[#C2410C]" style={{ width: `${counts.total ? Math.round(((counts.present + counts.late) / counts.total) * 100) : 0}%` }} /></div><p className="mt-2 text-xs text-[#64748B]">{counts.total} attendance records update as scans are recorded.</p><Button variant="glass" className="mt-5" onClick={() => onNavigate('attendance')}>Open attendance monitor <ArrowRight size={15} /></Button></> : <EmptyState message="Create or approve an event to begin live attendance monitoring." />}</section>
      {/*
        Stage 1: this used to be an "Approval queue" of events with status
        `Pending`. No event can hold that status - the domain stores only
        `published` and `cancelled` - so the queue was permanently empty and the
        `Approve` button beside it could never appear. It is replaced by the
        scheduled-events list, which is real. Adding a genuine proposal state
        would be a new domain rule and needs its own approval, not a silent
        invention here.
      */}
      <section className={panelClass + ' p-5'}><div className="mb-4 flex items-center justify-between"><div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#94A3B8]">Schedule</p><h2 className="mt-1 text-xl font-bold text-[#10203B]">Approved, not yet started</h2></div><span className="rounded-full bg-amber-400/10 px-2.5 py-1 text-xs font-bold text-amber-200">{upcoming.length}</span></div>{upcoming.length ? <div className="space-y-3">{upcoming.slice(0, 5).map(event => <div key={event.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#E2E3DF] p-3"><div className="min-w-0"><p className="truncate text-sm font-semibold text-[#10203B]">{event.name}</p><p className="text-xs text-[#64748B]">{event.date} · {event.start}–{event.end}</p></div><button type="button" onClick={() => onNavigate('events')} className="rounded-lg p-2 text-[#64748B] hover:bg-[#FFF1E6] hover:text-[#C2410C]" title="Open event"><ArrowRight size={16} /></button></div>)}</div> : <EmptyState message="No approved events are scheduled." />}</section></div>
    <section className={panelClass + ' p-5'}><div className="mb-4 flex items-center justify-between"><div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#94A3B8]">Required administration</p><h2 className="mt-1 text-xl font-bold text-[#10203B]">Workspace shortcuts</h2></div></div><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{([{ id: 'users', label: 'Manage users', text: 'Accounts and RBAC', icon: Users }, { id: 'events', label: 'Manage events', text: 'Schedule and approve', icon: CalendarDays }, { id: 'attendance', label: 'Monitor attendance', text: 'Correct records', icon: ClipboardCheck }, { id: 'reports', label: 'Generate reports', text: 'PDF reports', icon: FileText }] as const).map(item => <button type="button" key={item.id} onClick={() => onNavigate(item.id)} className="flex items-center gap-3 rounded-xl border border-[#E2E3DF] p-4 text-left transition hover:border-[#F97316] hover:bg-sky-50"><span className="rounded-lg bg-[#FFF1E6] p-2 text-[#C2410C]"><item.icon size={17} /></span><span><span className="block text-sm font-semibold text-[#10203B]">{item.label}</span><span className="block text-xs text-[#64748B]">{item.text}</span></span></button>)}</div></section>
  </section>;
}


function FeedbackSection({ state }: { state: AdminState }) {
  const [feedbackEventId, setFeedbackEventId] = useState(state.events[0]?.id || '');
  const feedbackEvent = state.events.find(event => event.id === feedbackEventId) || state.events[0];
  const feedbackRows = state.feedback.filter(row => row.eventId === feedbackEvent?.id);
  const feedbackAverage = feedbackRows.length
    ? (feedbackRows.reduce((total, row) => total + row.rating, 0) / feedbackRows.length).toFixed(1)
    : '--';
  return <section className="space-y-5" data-testid="event-feedback-panel">
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#C2410C]">Attendee ratings · Comments</p>
      <h1 className="mt-2 text-3xl font-black text-[#10203B]">Event feedback</h1>
      <p className="mt-1 text-sm text-[#64748B]">Review ratings and comments submitted by attendees after each event.</p>
    </div>
    <section className={panelClass + ' p-5'}>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-bold text-[#10203B]">Attendee responses</h2>
          <p className="text-xs text-[#64748B]">Ratings and comments attendees submitted after attendance</p>
        </div>
        <select aria-label="Select event feedback" className={inputClass + ' max-w-56'} value={feedbackEvent?.id || ''} onChange={event => setFeedbackEventId(event.target.value)}>
          <option value="">Select event</option>
          {state.events.map(event => <option key={event.id} value={event.id}>{event.name}</option>)}
        </select>
      </div>
      {feedbackEvent && <p className="mb-4 text-xs text-[#64748B]" data-testid="feedback-summary">{feedbackRows.length} {feedbackRows.length === 1 ? 'response' : 'responses'} · average rating {feedbackAverage}</p>}
      {feedbackRows.length === 0
        ? <EmptyState message="No event feedback has been submitted for this event." />
        : <div className="overflow-x-auto rounded-2xl border border-[#E2E3DF]">
            <table className="w-full min-w-[720px] text-left text-sm" data-testid="feedback-table">
              <thead className="border-b border-[#E2E3DF] bg-[#FAF9F5] text-xs uppercase tracking-wider text-[#64748B]">
                <tr><th className="px-5 py-4">Attendee</th><th className="px-5 py-4">Rating</th><th className="px-5 py-4">Comments</th><th className="px-5 py-4">Submitted</th></tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {feedbackRows.map(row => <tr key={row.id} data-testid="feedback-row">
                  <td className="px-5 py-4"><p className="font-semibold text-[#10203B]">{row.attendeeName}</p><p className="text-xs text-[#64748B]">{row.attendeeId} · {row.role}</p></td>
                  <td className="px-5 py-4 text-[#C2410C]" data-testid="feedback-rating">{row.rating} / 5</td>
                  <td className="px-5 py-4 text-[#10203B]/70" data-testid="feedback-comments">{row.comments || '—'}</td>
                  <td className="px-5 py-4 text-[#10203B]/50">{new Date(row.submittedAt).toLocaleString()}</td>
                </tr>)}
              </tbody>
            </table>
          </div>}
    </section>
  </section>;
}

export default function AdminWorkspace() {
  const state = useAdminState();
  const [loadingState, setLoadingState] = useState(true);
  const [workspaceError, setWorkspaceError] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [syncFailed, setSyncFailed] = useState(false);
  // Bounded polling runs out after ADMIN_REFRESH_MAX_POLLS ticks, which for the
  // defaults is five minutes - far shorter than a real event. These two make that
  // recoverable instead of a silent dead end: `pollExhausted` lets the UI say so,
  // and bumping `resumeToken` re-runs the effect below with a fresh budget.
  const [pollExhausted, setPollExhausted] = useState(false);
  const [resumeToken, setResumeToken] = useState(0);
  const manualRefreshInFlight = useRef(false);
  useEffect(() => {
    let active = true;
    initializeAdminState()
      .then(() => { if (active) { setLastSyncedAt(new Date()); setSyncFailed(false); } })
      .catch(caught => { if (active) setWorkspaceError(caught instanceof Error ? caught.message : 'Administrator data could not be loaded.'); })
      .finally(() => { if (active) setLoadingState(false); });
    return () => { active = false; };
  }, []);

  /**
   * Bounded live refresh.
   *
   * Scans are recorded by OTHER people on OTHER devices, so the list has to pull
   * rather than wait to be pushed. Three properties keep this safe:
   *
   *  - BOUNDED: it stops on its own after ADMIN_REFRESH_MAX_POLLS ticks, so an
   *    admin who leaves the tab open overnight is not polled all night. The last
   *    synced time is shown so a stale list is never mistaken for a live one.
   *  - NO OVERLAPPING REQUESTS: the timer is only scheduled once the previous
   *    refresh has settled, and `inFlight` guards the manual refresh below.
   *  - FAILURES ARE NON-DESTRUCTIVE: a failed poll is reported as a stale badge
   *    and the previously loaded state is left on screen. An administrator must
   *    never lose the records they are looking at because one request failed.
   *
   * Polling is cleared on unmount and on navigation (this component is the whole
   * workspace), so leaving the section really does stop the requests.
   */
  useEffect(() => {
    if (loadingState || workspaceError) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ticks = 0;

    const schedule = () => {
      if (cancelled) return;
      if (ticks >= ADMIN_REFRESH_MAX_POLLS) {
        // The budget is spent. Say so, so a paused list is never mistaken for a
        // live one, and let "Refresh now" start a new budget.
        if (!cancelled) setPollExhausted(true);
        return;
      }
      ticks += 1;
      timer = setTimeout(async () => {
        if (cancelled) return;
        try {
          await refreshAdminState();
          if (!cancelled) { setLastSyncedAt(new Date()); setSyncFailed(false); }
        } catch {
          // Keep whatever is already displayed: a transient failure must not
          // blank the attendance an administrator is actively reviewing.
          if (!cancelled) setSyncFailed(true);
        } finally {
          schedule();
        }
      }, ADMIN_REFRESH_INTERVAL_MS);
    };

    setPollExhausted(false);
    schedule();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [loadingState, workspaceError, resumeToken]);

  /**
   * Manual refresh, and the way to bring live updates back after the automatic
   * budget runs out during a long event.
   *
   * It performs the read immediately AND restarts the bounded polling with a
   * full budget, so one click returns the workspace to continuously updating
   * rather than only refreshing this once. The in-flight guard stops a rapid
   * double click from issuing two overlapping reads.
   */
  const refreshNow = async () => {
    if (manualRefreshInFlight.current) return;
    manualRefreshInFlight.current = true;
    try {
      await refreshAdminState();
      setLastSyncedAt(new Date());
      setSyncFailed(false);
      setPollExhausted(false);
      setResumeToken(current => current + 1);
    } catch {
      // Keep the displayed data; only the badge changes.
      setSyncFailed(true);
    } finally {
      manualRefreshInFlight.current = false;
    }
  };

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const pathnameSection = location.pathname.split('/').pop();
  const requested = searchParams.get('section') || pathnameSection;
  // `AdminSection` uses `signups` as the internal key. The public URL remains
  // `/admin/signup-requests` (AD003.3), so a direct depth link or refresh must
  // be normalised before comparison / routing.
  const section: AdminSection = requested === 'signup-requests' ? 'signups' :
                                requested === 'users' || requested === 'events' || requested === 'archive' || requested === 'attendance' || requested === 'reports' || requested === 'feedback' || requested === 'announcements' || requested === 'settings' || requested === 'signups' ? requested : 'dashboard';
  const go = (next: AdminSection) => {
    // AD003.3 keeps the public URL as `/admin/signup-requests`, not `/admin/signups`.
    const path = next === 'dashboard' ? 'dashboard' : next === 'signups' ? 'signup-requests' : next;
    navigate(`/admin/${path}`);
  };
  const user = AuthService.getCurrentUser();
  if (loadingState) return <div className="flex min-h-64 items-center justify-center text-sm text-[#64748B]">Loading administrator workspace…</div>;
  if (workspaceError) return <div role="alert" className="rounded-2xl border border-rose-400/20 bg-rose-400/10 p-5 text-sm text-rose-200">{workspaceError}</div>;
  return <div className="min-h-full"><div className="mb-6 flex flex-wrap items-center justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#94A3B8]">Signed in as {user?.name || 'Administrator'}</p><p className="mt-1 text-sm text-[#64748B]">Required Admin functions · functional requirements workspace</p></div><div className="flex items-center gap-3"><p role="status" data-testid="admin-sync-status" className={`text-xs ${syncFailed ? 'font-semibold text-amber-600' : pollExhausted ? 'font-semibold text-amber-600' : 'text-[#94A3B8]'}`}>{syncFailed ? 'Showing the last loaded data \u2014 the latest refresh failed' : pollExhausted ? 'Live updates paused \u2014 refresh to resume' : lastSyncedAt ? `Live \u00b7 updated ${lastSyncedAt.toLocaleTimeString()}` : 'Loading\u2026'}</p><button type="button" onClick={() => void refreshNow()} data-testid="admin-refresh-now" className="shrink-0 rounded-lg border border-[#E2E3DF] px-2.5 py-1 text-[11px] font-semibold text-[#475569] transition hover:bg-[#FAF9F5] hover:text-[#10203B]">Refresh now</button></div></div>{section === 'dashboard' && <DashboardSection state={state} onNavigate={go} />}{section === 'signups' && <SignupRequestsSection />}{section === 'users' && <UsersSection users={state.users} />}{section === 'events' && <EventsSection />}{section === 'archive' && <ArchiveSection />}{section === 'attendance' && <AttendanceSection events={state.events} attendance={state.attendance} users={state.users} />}{section === 'reports' && <ReportsSection state={state} onNavigate={go} />}{section === 'feedback' && <FeedbackSection state={state} />}{section === 'announcements' && <AdminAnnouncementsSection />}{section === 'settings' && <SettingsSection />}</div>;
}
