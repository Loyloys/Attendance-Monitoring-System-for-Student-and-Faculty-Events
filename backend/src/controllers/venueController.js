/**
 * GST004 saved venues.
 *
 * Administrator-only, mounted under the same `requireRole('admin')` guard as
 * every other admin route, so a student or a faculty member can never read,
 * create or delete one. The mutation endpoints are POST/PATCH/DELETE and so
 * still pass through the global CSRF layer like every other write.
 */
import * as service from '../services/venueService.js';
import { recordAudit } from '../services/auditService.js';

export async function list(request, response) {
  if (request.method === 'GET') return response.json(await service.listVenues());
  const venue = await service.createVenue(request.body);
  await recordAudit({ actor: request.user, action: 'venue_created', detail: `Created saved venue "${venue.name}".` });
  return response.status(201).json(venue);
}

export async function detail(request, response) {
  let venue;
  if (request.method === 'PATCH') {
    venue = await service.updateVenue(request.params.venueId, request.body);
    await recordAudit({ actor: request.user, action: 'venue_updated', detail: `Updated saved venue "${venue.name}".` });
  } else if (request.method === 'DELETE') {
    venue = await service.removeVenue(request.params.venueId, request.body?.revision);
    await recordAudit({ actor: request.user, action: 'venue_deleted', detail: `Deleted saved venue "${venue.name}".` });
  } else {
    venue = (await service.listVenues()).find((entry) => entry.id === request.params.venueId);
  }
  return response.json(venue);
}
