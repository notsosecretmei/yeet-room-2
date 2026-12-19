// YEET Room: host dashboard
import { HandLandmarker, FilesetResolver } from '/vendor/mediapipe/vision_bundle.mjs';

$('#logo').innerHTML = LOGO_SVG;
const socket = io();

const REMOTE_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const LOCAL_MODEL = '/vendor/hand_landmarker.task'; // optional offline copy (npm run get-model)

// ---------- state ----------
let room = null; // {code, hostKey, joinUrl, qr}
let tray = []; // items prepared by the host: {tid, kind, title, text, url, image, poll, thrown}
let selected = null; // tid of the armed item
const live = new Map(); // server content id -> {item, stats}
const subs = []; // submissions from the audience
let people = [];
let unread = 0;
let tid = 0;

const KIND_ICON = { image: '🖼', link: '🔗', note: '📝', question: '❓', poll: '📊' };
const SUB_LABEL = { question: 'Question', link: 'Link', photo: 'Photo', feedback: 'Feedback' };

// ---------- room lifecycle ----------
function enterRoom(r) {
  room = { ...room, ...r };
  sessionStorage.setItem('yeet-host', JSON.stringify({ code: room.code, hostKey: room.hostKey }));
  $('#start').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#navRoom').classList.remove('hidden');
  $('#endBtn').classList.remove('hidden');
  $('#navCode').textContent = 'Room ' + room.code;
  $('#code').textContent = room.code;
  $('#codeBig').textContent = room.code;
  $('#qr').src = room.qr;
  $('#qrBig').src = room.qr;
  $('#joinUrl').textContent = room.joinUrl.replace(/^https?:\/\//, '');
}

$('#createBtn').onclick = () => {
  $('#createBtn').disabled = true;
  socket.emit('room:create', location.origin, (res) => {
    $('#createBtn').disabled = false;
    if (!res.ok) { $('#startErr').textContent = res.error || 'Could not create a room'; return; }
    room = { hostKey: res.hostKey };
    enterRoom(res);
    people = [];
    renderPeople();
  });
};

function tryResume() {
  const saved = JSON.parse(sessionStorage.getItem('yeet-host') || 'null');
  if (!saved) return;
  socket.emit('room:resume', { ...saved, origin: location.origin }, (res) => {
    if (!res.ok) { sessionStorage.removeItem('yeet-host'); return; }
    room = { hostKey: saved.hostKey };
    enterRoom(res);
    people = res.participants;
    renderPeople();
    live.clear();
    res.content.forEach((c) => live.set(c.id, { item: c, stats: c.stats }));
    subs.length = 0; subs.push(...res.submissions);
    renderInbox(); renderLive();
  });
}
socket.on('connect', () => { if (room) tryResume(); });
tryResume();

socket.on('participants', ({ count, list }) => {
  people = list;
  $('#count').textContent = count;
  renderPeople();
});
function renderPeople() {
  const online = people.filter((p) => p.connected).length;
  $('#count').textContent = online;
  const box = $('#people');
  if (!people.length) { box.innerHTML = '<span class="muted" style="font-size:14px">Waiting for the first person to scan…</span>'; return; }
  box.innerHTML = people.map((p) => `<span class="chip ${p.connected ? '' : 'off'}"><i></i>${esc(p.name)}${p.caught ? ` · ${p.caught}✋` : ''}</span>`).join('');
}

$('#copyBtn').onclick = async () => {
  try { await navigator.clipboard.writeText(room.joinUrl); toast('Link copied'); } catch { toast(room.joinUrl, 5000); }
};
$('#bigQr').onclick = () => $('#qrDlg').showModal();

// ---------- tray ----------
function renderTray() {
  const el = $('#tray');
  if (!tray.length) {
    el.innerHTML = `<div class="empty" style="grid-column:1/-1"><svg class="lineart" viewBox="0 0 80 80"><rect class="p" x="12" y="26" width="56" height="38" rx="8"/><rect x="12" y="26" width="56" height="38" rx="8"/><path d="M28 26l12-14 12 14"/><path class="a" d="M40 12v22"/></svg>Your tray is empty. Add an image, link, note, question or poll above.</div>`;
  } else {
    el.innerHTML = tray.map((t) => {
      const thumb = t.image ? `style="background-image:url(${t.image})"` : '';
      const label = t.kind === 'poll' ? t.poll.question : t.title || t.text || t.url;
      return `<div class="tcard ${t.tid === selected ? 'sel' : ''}" data-tid="${t.tid}" tabindex="0" role="button" aria-pressed="${t.tid === selected}">
        ${t.thrown ? `<span class="pill n">thrown ×${t.thrown}</span>` : ''}
        <div class="thumb" ${thumb}>${t.image ? '' : KIND_ICON[t.kind]}</div>
        <div class="t">${esc(label)}</div>
        <button class="x" data-del="${t.tid}" aria-label="Remove">✕</button>
      </div>`;
    }).join('');
  }
  const s = tray.find((t) => t.tid === selected);
  $('#selName').innerHTML = s ? `Armed: <b>${esc(KIND_ICON[s.kind] + ' ' + (s.kind === 'poll' ? s.poll.question : s.title || s.text || s.url))}</b>` : 'Add something, then pick it.';
  $('#yeetBtn').disabled = !s;
  const g = $('#ghost');
  g.innerHTML = s ? ghostHtml(s) : '';
}
function ghostHtml(t) {
  const label = esc(t.kind === 'poll' ? t.poll.question : t.title || t.text || t.url);
  return `<div class="tcard sel" style="min-height:0;cursor:default"><div class="thumb" ${t.image ? `style="background-image:url(${t.image})"` : ''}>${t.image ? '' : KIND_ICON[t.kind]}</div><div class="t">${label}</div></div>`;
}
$('#tray').addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]');
  if (del) { tray = tray.filter((t) => String(t.tid) !== del.dataset.del); if (!tray.find((t) => t.tid === selected)) selected = null; return renderTray(); }
  const card = e.target.closest('.tcard');
  if (card) { selected = Number(card.dataset.tid); renderTray(); }
});
$('#tray').addEventListener('keydown', (e) => {
  if ((e.key === 'Enter') && e.target.classList.contains('tcard')) { selected = Number(e.target.dataset.tid); renderTray(); }
});

// ---------- add content dialog ----------
const dlg = $('#dlg');
let addKind = null;
const FORMS = {
  image: () => `<label class="field">Choose a picture</label><input type="file" id="fImage" accept="image/*" required><div id="fPrev" style="margin-top:10px"></div><label class="field" style="margin-top:12px">Caption (optional)</label><input type="text" id="fTitle" maxlength="120" placeholder="e.g. Slide 4: the big idea">`,
  link: () => `<label class="field">Link</label><input type="text" id="fUrl" required placeholder="https://…"><label class="field" style="margin-top:12px">Title (optional)</label><input type="text" id="fTitle" maxlength="120" placeholder="e.g. Workshop notes">`,
  note: () => `<label class="field">Title (optional)</label><input type="text" id="fTitle" maxlength="120"><label class="field" style="margin-top:12px">Note</label><textarea id="fText" required maxlength="1000" placeholder="Anything you want everyone to have"></textarea>`,
  question: () => `<label class="field">Question for the room</label><textarea id="fText" required maxlength="1000" placeholder="e.g. What's one thing you'd build with this?"></textarea>`,
  poll: () => `<label class="field">Poll question</label><input type="text" id="fQ" required maxlength="160" placeholder="Which topic should we cover next?"><label class="field" style="margin-top:12px">Options (2 to 6)</label><div id="opts" style="display:grid;gap:8px">${[1, 2].map(optRow).join('')}</div><button type="button" class="btn sm" id="addOpt" style="margin-top:8px">+ Add option</button>`,
};
function optRow() { return `<div class="opt-row"><input type="text" class="fOpt" maxlength="60" placeholder="Option"></div>`; }
const TITLES = { image: 'Add an image', link: 'Add a link', note: 'Add a note', question: 'Add a question', poll: 'Add a poll' };

$$('[data-add]').forEach((b) => (b.onclick = () => {
  addKind = b.dataset.add;
  $('#dlgTitle').textContent = TITLES[addKind];
  $('#dlgBody').innerHTML = FORMS[addKind]();
  if (addKind === 'image') $('#fImage').onchange = async (e) => {
    try { const url = await fileToDataUrl(e.target.files[0]); $('#fPrev').innerHTML = `<img src="${url}" style="max-height:160px;border-radius:12px">`; $('#fPrev').dataset.url = url; }
    catch (err) { toast(err.message); }
  };
  if (addKind === 'poll') $('#addOpt').onclick = () => { if ($$('.fOpt').length < 6) $('#opts').insertAdjacentHTML('beforeend', optRow()); };
  dlg.showModal();
}));
$('#dlgClose').onclick = $('#dlgCancel').onclick = () => dlg.close();
// Return focus to the page (not the button that opened the dialog) so Space means YEET, not "open the dialog again".
dlg.addEventListener('close', () => document.activeElement && document.activeElement.blur());
$('#addForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = (id) => ($('#' + id)?.value || '').trim();
  const item = { tid: ++tid, kind: addKind, title: v('fTitle'), text: v('fText'), url: '', image: '', poll: null, thrown: 0 };
  if (addKind === 'image') { item.image = $('#fPrev').dataset.url || ''; if (!item.image) return toast('Pick an image first'); }
  if (addKind === 'link') { item.url = v('fUrl'); if (!item.url) return; }
  if (addKind === 'poll') {
    const options = $$('.fOpt').map((i) => i.value.trim()).filter(Boolean);
    if (!v('fQ') || options.length < 2) return toast('A poll needs a question and at least 2 options');
    item.poll = { question: v('fQ'), options };
  }
  tray.push(item);
  selected = item.tid; // newest item is armed automatically
  dlg.close();
  renderTray();
});

// ---------- YEET (shared by the button and the gesture) ----------
function yeet(source) {
  const t = tray.find((x) => x.tid === selected);
  if (!t) return toast('Pick an item in your tray first');
  const payload = { kind: t.kind, title: t.title, text: t.text, url: t.url, image: t.image, poll: t.poll };
  socket.emit('content:yeet', payload, (res) => {
    if (!res.ok) return toast(res.error || 'Could not send');
    t.thrown++;
    live.set(res.id, { item: res.item, stats: { id: res.id, caught: 0, missed: 0, saved: 0, reactions: {}, votes: res.item.poll ? res.item.poll.options.map(() => 0) : null } });
    renderTray(); renderLive();
    toast(res.delivered ? `YEETed to ${res.delivered} phone${res.delivered === 1 ? '' : 's'} 🚀` : 'YEETed, but nobody is in the room yet');
  });
}
$('#yeetBtn').onclick = () => { flyGhost(); yeet('button'); };
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !['INPUT', 'TEXTAREA', 'BUTTON'].includes(document.activeElement.tagName) && !dlg.open && room && selected) { e.preventDefault(); flyGhost(); yeet('key'); }
});

// ---------- live stats + inbox ----------
socket.on('content:stats', (s) => {
  const e = live.get(s.id);
  if (e) e.stats = s; else live.set(s.id, { item: { id: s.id, kind: 'note', title: '(item)' }, stats: s });
  renderLive();
});
socket.on('submission', (s) => {
  subs.push(s);
  if (activeTab !== 'inbox') { unread++; updateBadge(); }
  renderInbox();
  toast(`New ${SUB_LABEL[s.kind].toLowerCase()} from ${s.from}`);
});
function updateBadge() { const b = $('#inboxBadge'); b.textContent = unread; b.classList.toggle('hidden', !unread); }

let activeTab = 'inbox';
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  activeTab = b.dataset.tab;
  $$('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
  $('#inboxFeed').classList.toggle('hidden', activeTab !== 'inbox');
  $('#liveFeed').classList.toggle('hidden', activeTab !== 'live');
  if (activeTab === 'inbox') { unread = 0; updateBadge(); }
});

function ago(t) { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? 'just now' : Math.round(s / 60) + ' min ago'; }
function renderInbox() {
  const feed = $('#inboxFeed');
  if (!subs.length) { feed.innerHTML = '<div class="empty">Questions, photos, links and feedback from the audience land here.</div>'; return; }
  feed.innerHTML = [...subs].reverse().map((s) => `
    <div class="sub ${s.kind === 'question' ? 'q' : ''} ${s.done ? 'done' : ''}" data-id="${s.id}">
      <div class="meta"><span class="pill">${SUB_LABEL[s.kind]}</span><span>${esc(s.from)}</span><span>· ${ago(s.at)}</span></div>
      ${s.text ? `<div>${esc(s.text)}</div>` : ''}
      ${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.url)}</a>` : ''}
      ${s.image ? `<img src="${s.image}" alt="Photo from ${esc(s.from)}">` : ''}
      <div class="row"><button class="btn sm" data-done="${s.id}">${s.done ? 'Undo' : '✓ Done'}</button>${s.kind === 'question' && !s.done ? `<button class="btn sm" data-yeetq="${s.id}">YEET it back to the room</button>` : ''}</div>
    </div>`).join('');
}
$('#inboxFeed').addEventListener('click', (e) => {
  const d = e.target.closest('[data-done]');
  if (d) { const s = subs.find((x) => x.id === d.dataset.done); if (s) { s.done = !s.done; renderInbox(); } return; }
  const q = e.target.closest('[data-yeetq]');
  if (q) {
    // Re-throw an audience question to everyone (shown as a question card, keeps the asker anonymous)
    const s = subs.find((x) => x.id === q.dataset.yeetq);
    socket.emit('content:yeet', { kind: 'question', text: s.text, title: 'From the audience' }, (res) => {
      if (!res.ok) return toast(res.error);
      live.set(res.id, { item: res.item, stats: { id: res.id, caught: 0, missed: 0, saved: 0, reactions: {}, votes: null } });
      renderLive(); toast('Question thrown to the room 🚀');
    });
  }
});
setInterval(() => { if (activeTab === 'inbox' && subs.length) renderInbox(); }, 30000);

function renderLive() {
  const feed = $('#liveFeed');
  if (!live.size) { feed.innerHTML = '<div class="empty">Things you\'ve thrown show up here with catches, saves and poll results.</div>'; return; }
  feed.innerHTML = [...live.values()].reverse().map(({ item, stats }) => {
    const label = item.kind === 'poll' ? item.poll?.question : item.title || item.text || item.url || '(item)';
    const react = Object.entries(stats.reactions || {}).map(([k, v]) => `<span class="pill">${k} ${v}</span>`).join('');
    let poll = '';
    if (item.kind === 'poll' && item.poll && stats.votes) {
      const total = stats.votes.reduce((a, b) => a + b, 0);
      poll = item.poll.options.map((o, i) => `<div class="bar"><div style="display:flex;justify-content:space-between"><span>${esc(o)}</span><b>${stats.votes[i]}${total ? ` · ${Math.round((stats.votes[i] / total) * 100)}%` : ''}</b></div><div class="track"><div class="fill" style="width:${total ? (stats.votes[i] / total) * 100 : 0}%"></div></div></div>`).join('');
    }
    return `<div class="live"><div class="h">${item.image ? `<img src="${item.image}" alt="">` : `<span style="font-size:24px">${KIND_ICON[item.kind] || '•'}</span>`}<span>${esc(label)}</span></div>
      <div class="stats"><span class="pill">✋ ${stats.caught} caught</span><span class="pill">🍅 ${stats.missed} missed</span><span class="pill">💾 ${stats.saved} saved</span>${react}</div>${poll}</div>`;
  }).join('');
}

// ---------- end room + recap ----------
$('#endBtn').onclick = () => {
  if (!confirm('End this room? Phones will get a recap and the room will be deleted.')) return;
  socket.emit('room:end', (res) => {
    if (!res.ok) return toast('Could not end the room');
    sessionStorage.removeItem('yeet-host');
    stopCamera();
    showRecap(res.recap);
  });
};
function showRecap(r) {
  const catches = r.items.reduce((a, i) => a + i.stats.caught, 0);
  $('#app').classList.add('hidden'); $('#navRoom').classList.add('hidden'); $('#endBtn').classList.add('hidden');
  $('#recap').classList.remove('hidden');
  $('#recapBody').innerHTML = `
    <span class="eyebrow">Session recap · room ${esc(r.code)}</span>
    <h1 style="font-size:clamp(40px,6vw,64px);margin:12px 0 24px">That was a <span class="em">YEET</span>.</h1>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:26px">
      ${[['⏱', r.minutes + ' min'], ['📱', r.participants + ' phones'], ['🚀', r.items.length + ' thrown'], ['✋', catches + ' catches']].map(([i, t]) => `<div class="card soft" style="text-align:center;padding:16px"><div style="font-size:22px">${i}</div><b>${t}</b></div>`).join('')}
    </div>
    <h3 style="margin-bottom:10px">What you shared</h3>
    <div style="display:grid;gap:10px;margin-bottom:26px">${r.items.map((i) => `<div class="live"><div class="h"><span style="font-size:22px">${KIND_ICON[i.kind]}</span><span>${esc(i.kind === 'poll' ? i.poll.question : i.title || i.text || i.url)}</span></div><div class="stats"><span class="pill">✋ ${i.stats.caught}</span><span class="pill">🍅 ${i.stats.missed}</span><span class="pill">💾 ${i.stats.saved}</span></div>${i.poll ? i.poll.options.map((o, n) => `<div class="muted" style="font-size:13px;margin-top:4px">${esc(o)}: <b>${i.stats.votes[n]}</b></div>`).join('') : ''}</div>`).join('') || '<p class="muted">Nothing was thrown this time.</p>'}</div>
    <h3 style="margin-bottom:10px">Thrown back at you (${r.submissions.length})</h3>
    <div style="display:grid;gap:10px;margin-bottom:30px">${r.submissions.map((s) => `<div class="sub"><div class="meta"><span class="pill">${SUB_LABEL[s.kind]}</span><span>${esc(s.from)}</span></div>${esc(s.text || s.url || s.image)}</div>`).join('') || '<p class="muted">No questions or responses.</p>'}</div>
    <div style="display:flex;gap:10px"><button class="btn dark" id="dlRecap">Download recap</button><a class="btn" href="/host" onclick="sessionStorage.removeItem('yeet-host')">Start a new room</a></div>`;
  $('#dlRecap').onclick = () => {
    const md = [`# YEET Room recap (${r.code})`, `${r.minutes} min · ${r.participants} phones · ${r.items.length} items thrown`, '', '## Shared',
      ...r.items.map((i) => `- ${KIND_ICON[i.kind]} ${i.kind === 'poll' ? i.poll.question + ' → ' + i.poll.options.map((o, n) => `${o}: ${i.stats.votes[n]}`).join(', ') : i.title || i.text || i.url} (caught ${i.stats.caught}, missed ${i.stats.missed}, saved ${i.stats.saved})`),
      '', '## Thrown back', ...r.submissions.map((s) => `- [${s.kind}] ${s.from}: ${s.text || s.url || s.image}`)].join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' })); a.download = `yeet-recap-${r.code}.md`; a.click();
  };
}

// =====================================================================
// HAND TRACKING (camera stays on this laptop)
// =====================================================================
const video = $('#cam'), ov = $('#ov'), ctx = ov.getContext('2d'), ghost = $('#ghost'), stage = $('#stage');
const engine = new GestureEngine();
let landmarker = null, stream = null, running = false, lastVideoTime = -1;
let holding = false;

$('#camBtn').onclick = $('#camBtn2').onclick = () => (running ? stopCamera() : startCamera());
$('#sens').oninput = (e) => { engine.o.sensitivity = Number(e.target.value); $('#sensV').textContent = Number(e.target.value).toFixed(1); };

function setState(text, hot) { const g = $('#gState'); g.textContent = text; g.classList.toggle('hot', !!hot); }

async function startCamera() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    $('#camMsg').textContent = 'The camera needs a secure page. Open http://localhost:' + location.port + ' on this laptop (not the wifi address), then try again.';
    return;
  }
  $('#camBtn').disabled = $('#camBtn2').disabled = true;
  $('#camMsg').textContent = 'Loading the hand-tracking model…';
  try {
    if (!landmarker) landmarker = await createLandmarker();
    $('#camMsg').textContent = 'Waiting for camera permission…';
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: 960, height: 600, facingMode: 'user' }, audio: false });
    video.srcObject = stream;
    await video.play();
    resizeOverlay();
    $('#camOff').classList.add('hidden'); $('#hud').classList.remove('hidden'); $('#debug').classList.remove('hidden'); $('#attrib').classList.remove('hidden');
    $('#camBtn').textContent = 'Turn off camera';
    engine.reset(); running = true; lastVideoTime = -1;
    setState('Show your hand');
    requestAnimationFrame(loop);
  } catch (err) {
    console.error(err);
    const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
    $('#camMsg').textContent = denied ? 'Camera permission was blocked. Allow the camera for this site in your browser, then try again. The YEET button still works.' : 'Hand tracking could not start (' + (err.message || err) + '). If you are offline, run "npm run get-model" once while online. The YEET button still works.';
    stopCamera();
  } finally {
    $('#camBtn').disabled = $('#camBtn2').disabled = false;
  }
}

async function createLandmarker() {
  const fileset = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
  let modelPath = REMOTE_MODEL;
  try { const r = await fetch(LOCAL_MODEL, { method: 'HEAD' }); if (r.ok) modelPath = LOCAL_MODEL; } catch { /* use remote */ }
  const make = (delegate) => HandLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: modelPath, delegate }, runningMode: 'VIDEO', numHands: 1, minHandDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
  try { return await make('GPU'); } catch (e) { console.warn('GPU delegate failed, using CPU', e); return make('CPU'); }
}

function stopCamera() {
  running = false; holding = false;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null; video.srcObject = null;
  ctx.clearRect(0, 0, ov.width, ov.height);
  ghost.classList.remove('on');
  $('#camOff').classList.remove('hidden'); $('#hud').classList.add('hidden'); $('#debug').classList.add('hidden'); $('#attrib').classList.add('hidden');
  $('#camBtn').textContent = 'Turn on hand tracking';
}

function resizeOverlay() {
  const r = stage.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  ov.width = r.width * dpr; ov.height = r.height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resizeOverlay);

// The video is drawn with object-fit: cover, so landmark coordinates must be mapped the same way.
function toStage(p) {
  const r = stage.getBoundingClientRect();
  const vw = video.videoWidth || 960, vh = video.videoHeight || 600;
  const scale = Math.max(r.width / vw, r.height / vh);
  const ox = (r.width - vw * scale) / 2, oy = (r.height - vh * scale) / 2;
  return { x: r.width - (ox + p.x * vw * scale) - 0, y: oy + p.y * vh * scale, w: r.width, h: r.height }; // x is mirrored to match the mirrored video
}

function loop() {
  if (!running) return;
  if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    let lm = null;
    try { lm = landmarker.detectForVideo(video, performance.now()).landmarks?.[0] || null; } catch (e) { console.warn(e); }
    handleGesture(engine.update(lm, performance.now(), (video.videoWidth || 16) / (video.videoHeight || 9)), lm);
    drawHand(lm);
    const d = engine.debug;
    $('#dRatio').textContent = d.ratio == null ? '–' : d.ratio.toFixed(2);
    $('#dSpeed').textContent = d.speed.toFixed(1);
  }
  requestAnimationFrame(loop);
}

function drawHand(lm) {
  const r = stage.getBoundingClientRect();
  ctx.clearRect(0, 0, r.width, r.height);
  if (!lm) return;
  const pts = lm.map(toStage);
  ctx.fillStyle = 'rgba(232,213,181,.85)';
  for (const p of pts) { ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, 6.3); ctx.fill(); }
  const a = pts[4], b = pts[8];
  ctx.strokeStyle = holding ? '#E8D5B5' : 'rgba(255,255,255,.7)'; ctx.lineWidth = holding ? 4 : 2;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  ctx.fillStyle = holding ? '#C9A97C' : '#fff';
  for (const p of [a, b]) { ctx.beginPath(); ctx.arc(p.x, p.y, holding ? 9 : 6, 0, 6.3); ctx.fill(); }
}

function placeGhost(p) { ghost.style.left = p.x + 'px'; ghost.style.top = p.y + 'px'; }
function flyGhost() { // used by both the gesture and the button, so the throw always feels the same
  if (!selected) return;
  ghost.classList.remove('fall', 'fly');
  if (!ghost.classList.contains('on') || !holding) { ghost.style.left = '50%'; ghost.style.top = '80%'; }
  ghost.classList.add('on');
  void ghost.offsetWidth;
  ghost.classList.add('fly');
  setTimeout(() => { ghost.classList.remove('on', 'fly'); }, 600);
}

function handleGesture(events, lm) {
  for (const ev of events) {
    if (ev.type === 'hand') setState(ev.present ? 'Hand found. Pinch to grab.' : 'Show your hand');
    if (ev.type === 'grab') {
      if (!selected) { setState('Pick an item in your tray first'); continue; }
      holding = true; ghost.classList.remove('fly', 'fall'); ghost.classList.add('on'); placeGhost(toStage(ev)); setState('Holding it. Flick to YEET!', true);
    }
    if (ev.type === 'move' && holding) placeGhost(toStage(ev));
    if (ev.type === 'throw' && holding) {
      holding = false; setState('YEET! 🚀', true); flyGhost(); yeet('gesture');
      setTimeout(() => setState('Hand found. Pinch to grab.'), 900);
    }
    if (ev.type === 'drop' && holding) {
      holding = false; ghost.classList.remove('fly'); ghost.classList.add('fall'); setTimeout(() => ghost.classList.remove('on', 'fall'), 450);
      setState('Not a throw. Flick faster (or raise sensitivity).');
    }
    if (ev.type === 'cancel') { holding = false; ghost.classList.remove('on'); setState('Lost your hand. Show it again.'); }
  }
  if (!events.length && engine.state === 'none' && running && !holding) { /* keep last message */ }
}

renderTray(); renderInbox(); renderLive();
