import mongoose from 'mongoose';
import crypto from 'node:crypto';

/**
 * Append-only audit trail for successful user and administrator actions.
 */
const auditLogSchema = new mongoose.Schema({
  _id: { type: String, required: true, default: () => crypto.randomUUID() },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  actorName: { type: String, default: '', maxlength: 180 },
  actorRole: { type: String, default: '', maxlength: 30 },
  action: {
    type: String,
    enum: [
      'login_succeeded', 'profile_updated', 'event_registered', 'event_registration_cancelled',
      'attendance_checked_in', 'attendance_status_changed', 'account_created', 'account_updated',
      'role_changed', 'account_deactivated', 'account_reactivated', 'account_approved',
      'account_rejected', 'account_approval_reset', 'account_archived', 'account_restored',
      'account_deleted', 'event_created', 'event_updated', 'event_cancelled', 'event_archived',
      'event_restored',
      'announcement_created', 'settings_updated', 'evaluation_form_created',
      'evaluation_form_updated', 'evaluation_form_deleted', 'attendance_record_deleted',
      'event_certificates_issued', 'event_qr_rotated', 'event_feedback_submitted',
      'attendance_checked_out', 'user_signed_out', 'google_account_linked',
      'legacy_data_imported', 'report_exported',
      'venue_created', 'venue_updated', 'venue_deleted',
    ],
    required: true,
    index: true,
  },
  targetUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  targetAccountId: { type: String, default: '', maxlength: 150 },
  targetName: { type: String, default: '', maxlength: 180 },
  targetEventId: { type: String, default: '', index: true },
  eventName: { type: String, default: '', maxlength: 200 },
  detail: { type: String, default: '', maxlength: 500 },
  createdAt: { type: Date, default: Date.now, index: true },
}, { versionKey: false });

auditLogSchema.index({ createdAt: -1 });

export default mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);