const fs = require('fs');
const path = 'c:/xampp/htdocs/University-Attendance-App/frontend/src/components/admin/UseMyLocation.tsx';
let c = fs.readFileSync(path, 'utf16le');
c = c.replace(/\\\\u00b1/g, '\\u00b1');
c = c.replace(/\\\\u2026/g, '\\u2026');
fs.writeFileSync(path, c, 'utf16le');
console.log('done');