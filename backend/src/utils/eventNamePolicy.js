import { ConflictError } from './errors.js';

function normalizeEventName(name) {
  return String(name ?? '').trim().toLowerCase();
}

export function assertEventNameAvailable(name, events, { now = new Date(), excludeId = null } = {}) {
  const normalizedName = normalizeEventName(name);
  const conflict = events.find((event) => {
    const endsAt = new Date(event.endsAt).getTime();
    return String(event._id) !== String(excludeId ?? '')
      && event.status === 'published'
      && !event.archivedAt
      && Number.isFinite(endsAt)
      && endsAt > now.getTime()
      && normalizeEventName(event.name) === normalizedName;
  });
  if (conflict) {
    throw new ConflictError(`An upcoming or ongoing event named "${String(conflict.name).trim()}" already exists.`);
  }
}
