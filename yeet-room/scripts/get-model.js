// Downloads the MediaPipe hand model once so hand tracking also works offline.
// Run:  npm run get-model   (needs internet, only once)
const fs = require('fs');
const path = require('path');
const URL_ = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const out = path.join(__dirname, '..', 'public', 'vendor', 'hand_landmarker.task');
fs.mkdirSync(path.dirname(out), { recursive: true });
if (fs.existsSync(out) && fs.statSync(out).size > 1e6) { console.log('Model already present.'); process.exit(0); }
fetch(URL_).then(async (r) => {
  if (!r.ok) throw new Error('HTTP ' + r.status);
  fs.writeFileSync(out, Buffer.from(await r.arrayBuffer()));
  console.log('Saved', out);
}).catch((e) => { console.log('Could not download the hand model (' + e.message + '). The app will fetch it from Google at runtime instead.'); });
