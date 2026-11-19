import mongoose from 'mongoose';
import crypto from 'node:crypto';

/**
 * A SAVED VENUE - a reusable template of the geofence an event checks in
 * against.
 *
 * WHY THIS EXISTS SEPARATELY FROM Event. An event's venue fields are its own
 * snapshot. New events reuse a saved venue's name only and set a fresh location;
 * an event never holds a live reference back to this document.
 *
 * `defaultRequiredAttendanceMinutes` is retained as template metadata. It is
 * not copied into new events or enforced server-side on existing events.
 */
const venueSchema = new mongoose.Schema({
  _id: { type: String, required: true, default: () => crypto.randomUUID() },
  name: { type: String, required: true, maxlength: 180 },
  // Free text the administrator controls. Used to state plainly that a saved
  // campus-area coordinate is approximate, so nobody mistakes it for a
  // surveyed gym or room position.
  note: { type: String, default: '', maxlength: 70_000 },
  latitude: { type: Number, min: -90, max: 90 },
  longitude: { type: Number, min: -180, max: 180 },
  radiusMeters: { type: Number, min: 1, max: 100_000 },
  // Retained as optional template metadata; new events do not inherit it.
  defaultRequiredAttendanceMinutes: { type: Number, default: null, min: 1, max: 24 * 60 },
  createdAt: { type: Date, default: Date.now },
  // Marks a record as belonging to the isolated test instance only, so a live
  // deployment can be told apart from it without inspecting the name.
  isolatedTestRecord: { type: Boolean, default: false, index: true },
}, { versionKey: 'revision', optimisticConcurrency: true });

venueSchema.index({ name: 1 });

export default mongoose.models.Venue || mongoose.model('Venue', venueSchema);
