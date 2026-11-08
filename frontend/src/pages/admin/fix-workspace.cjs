// @ts-nocheck
const fs = require('fs');
const p = 'c:/xampp/htdocs/University-Attendance-App/frontend/src/pages/admin/Workspace.tsx';
let c = fs.readFileSync(p, 'utf8').split('\n');
const replacement = [
  '{!event.archivedAt && event.status !== \'Cancelled\' && <Button variant=\'glass\' className=\'px-3 py-2 text-xs text-amber-200 hover:text-amber-100\' onClick={() => archive(event)}><Archive size={14} /> Archive</Button>}{event.archivedAt && <Button variant=\'glass\' className=\'px-3 py-2 text-xs text-emerald-200 hover:text-emerald-100\' onClick={() => restore(event)}><Archive size={14} /> Restore</Button>}}</div>{/* GST006: the QR panel is its own block so it never inherits the button row\'s flex layout. */}{event.method === \'QR Code\' && <EventQrPanel eventId={event.id} eventName={event.name} admin />}</article>)}</div>'
];
c.splice(1016, 2, replacement[0]);
fs.writeFileSync(p, c.join('\n'));
console.log('DONE');
