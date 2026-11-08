const fs = require('fs');
const path = 'c:/xampp/htdocs/University-Attendance-App/frontend/src/components/admin/UseMyLocation.tsx';
let c = fs.readFileSync(path, 'utf-8');
c = c.replace('\\\\u00b1', '\\u00b1');
c = c.replace('\\\\u2026', '\\u2026');
fs.writeFileSync(path, c, 'utf-8');
console.log('done');