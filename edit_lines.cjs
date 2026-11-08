const fs = require('fs');
const path = 'c:/xampp/htdocs/University-Attendance-App/frontend/src/components/admin/UseMyLocation.tsx';
let lines = fs.readFileSync(path, 'utf-8').split('\n');
// Find and replace lines around line 182-186 (0-indexed: 181-185)
for (let i = 181; i <= 186; i++) {
  if (lines[i] && lines[i].includes("phase === 'locating'")) {
    lines[i] = "      {phase === 'locating' && currentFix && (";
  }
  if (lines[i] && lines[i].includes("use-my-location-loading\">")) {
    lines[i] = "        <p className=\"mt-2 flex items-center gap-2 text-xs font-medium text-sky-700\" role=\"status\" data-testid=\"use-my-location-loading-current\">";
  }
  if (lines[i] && lines[i].includes("Reading your device")) {
    lines[i] = "          <Loader2 size={14} className=\"animate-spin\" /> Reading your device&rsquo;s location ({currentFix.latitude.toFixed(4)}, {currentFix.longitude.toFixed(4)}) \\u00b1{Math.round(currentFix.accuracy)} m\\u2026";
  }
  if (lines[i] && lines[i].trim() === "      )}") {
    lines[i] = "      )}\n      {phase === 'locating' && !currentFix && (\n        <p className=\"mt-2 flex items-center gap-2 text-xs font-medium text-sky-700\" role=\"status\" data-testid=\"use-my-location-loading\">\n          <Loader2 size={14} className=\"animate-spin\" /> Waiting for your device\\u2026</p>\n      )}";
  }
}
fs.writeFileSync(path, lines.join('\n'), 'utf-8');
console.log('done');