const fs = require('fs');
const path = 'c:/xampp/htdocs/University-Attendance-App/frontend/src/components/admin/UseMyLocation.tsx';
let c = fs.readFileSync(path, 'utf-8');
// Add currentFix state
c = c.replace(
  "const [phase, setPhase] = useState<Phase>('idle');\n  const [fix, setFix] = useState<DetectedLocation | null>(null);\n  const [message, setMessage] = useState('');",
  "const [phase, setPhase] = useState<Phase>('idle');\n  const [fix, setFix] = useState<DetectedLocation | null>(null);\n  const [message, setMessage] = useState('');\n  const [currentFix, setCurrentFix] = useState<LocationFix | null>(null);"
);
// Update captureLocation call to use onUpdate
c = c.replace(
  "const reading = await captureLocation();",
  "const reading = await captureLocation({\n      onUpdate: setCurrentFix,\n    });"
);
// Update locating render section
c = c.replace(
  "      {phase === 'locating' && (\n        <p className=\"mt-2 flex items-center gap-2 text-xs font-medium text-sky-700\" role=\"status\" data-testid=\"use-my-location-loading\">\n          <Loader2 size={14} className=\"animate-spin\" /> Waiting for your device\\u2026</p>\n      )}",
  "      {phase === 'locating' && currentFix && (\n        <p className=\"mt-2 flex items-center gap-2 text-xs font-medium text-sky-700\" role=\"status\" data-testid=\"use-my-location-loading-current\">\n          <Loader2 size={14} className=\"animate-spin\" /> Reading your device\\u2019s location ({currentFix.latitude.toFixed(4)}, {currentFix.longitude.toFixed(4)}) \\u00b1{Math.round(currentFix.accuracy)} m\\u2026</p>\n      )}\n      {phase === 'locating' && !currentFix && (\n        <p className=\"mt-2 flex items-center gap-2 text-xs font-medium text-sky-700\" role=\"status\" data-testid=\"use-my-location-loading\">\n          <Loader2 size={14} className=\"animate-spin\" /> Waiting for your device\\u2026</p>\n      )}"
);
fs.writeFileSync(path, c, 'utf-8');
console.log('done');