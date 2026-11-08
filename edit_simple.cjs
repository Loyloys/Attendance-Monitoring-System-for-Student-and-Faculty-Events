const fs = require('fs');
const path = 'c:/xampp/htdocs/University-Attendance-App/frontend/src/components/admin/UseMyLocation.tsx';
let c = fs.readFileSync(path, 'utf-8');
const old = "Waiting for your device";
const nw = "Reading your device&rsquo;s location";
c = c.split(old).join(nw);
fs.writeFileSync(path, c, 'utf-8');
console.log('done');