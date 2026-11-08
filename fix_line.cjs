const fs = require('fs');
const path = 'c:/xampp/htdocs/University-Attendance-App/frontend/src/components/admin/UseMyLocation.tsx';
let lines = fs.readFileSync(path, 'utf-8').split('\n');
// Line 184 (0-indexed: 183) - replace with simpler version
lines[183] = "          <Loader2 size={14} className=\"animate-spin\" /> Reading your device&rsquo;s location ({currentFix.latitude.toFixed(4)}, {currentFix.longitude.toFixed(4)}) \\u00b1{Math.round(currentFix.accuracy)} m\\u2026";
fs.writeFileSync(path, lines.join('\n'), 'utf-8');
console.log('done');