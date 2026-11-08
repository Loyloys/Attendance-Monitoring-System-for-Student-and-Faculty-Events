const fs = require('fs');
const path = 'c:/xampp/htdocs/University-Attendance-App/frontend/src/components/admin/UseMyLocation.tsx';
let c = fs.readFileSync(path, 'utf-8');
// Replace the locating block with conditional currentFix display
const old = "      {phase === 'locating' && (\n        <p className=\"mt-2 flex items-center gap-2 text-xs font-medium text-sky-700\" role=\"status\" data-testid=\"use-my-location-loading\">\n          <Loader2 size={14} className=\"animate-spin\" /> Reading your device\\u2019s location\\u2026</p>\n      )}";
const nw = "      {phase === 'locating' && currentFix && (\n        <p className=\"mt-2 flex items-center gap-2 text-xs font-medium text-sky-700\" role=\"status\" data-testid=\"use-my-location-loading-current\">\n          <Loader2 size={14} className=\"animate-spin\" /> Reading your device\\u2019s location ({currentFix.latitude.toFixed(4)}, {currentFix.longitude.toFixed(4)}) \\u00b1{Math.round(currentFix.accuracy)} m\\u2026</p>\n      )}\n      {phase === 'locating' && !currentFix && (\n        <p className=\"mt-2 flex items-center gap-2 text-xs font-medium text-sky-700\" role=\"status\" data-testid=\"use-my-location-loading\">\n          <Loader2 size={14} className=\"animate-spin\" /> Waiting for your device\\u2026</p>\n      )}";
c = c.replace(old, nw);
fs.writeFileSync(path, c, 'utf-8');
console.log('done');