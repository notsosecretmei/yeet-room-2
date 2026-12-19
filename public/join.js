// YEET Room: participant (phone) view
$('#logo').innerHTML = LOGO_SVG;
const socket = io();

const CATCH_MS = 8000; // how long a floating card stays catchable
const KIND_ICON = { image: '🖼', link: '🔗', note: '📝', question: '❓', poll: '📊' };

let session = null; // {code, pid, name}
let joined = false, ended = false;
let pane = 'joinPane';
let sheetOpen = null; // id of item shown in the sheet
const items = new Map(); // id -> item with local flags: caught, saved, missed, myVote, votes
const floating = []; // ids waiting to be caught (front = shown)
let front = null; // {id, el, raf, start}
let filter = 'all';

// ---------- panes ----------
function showPane(id) {
  pane = id;
  $$('.pane').forEach((p) => p.classList.toggle('on', p.id === id));
  $$('#navb button').forEach((b) => b.classList.toggle('on', b.dataset.p === id));
  if (id === 'catchPane') { clearCatchDot(); pump(); }
  if (id === 'roomPane') renderRoom();
}
$('#navb').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showPane(b.dataset.p); });

function catchDot(n) {
  let d = $('#catchDot');
  const btn = $('#navb button[data-p="catchPane"]');
  if (!d) { d = document.createElement('i'); d.id = 'catchDot'; d.className = 'dot'; btn.appendChild(d); }
  d.textContent = n; d.style.display = n ? 'grid' : 'none';
}
const clearCatchDot = () => catchDot(0);

// ---------- joining ----------
const params = new URLSearchParams(location.search);
const urlCode = (params.get('room') || '').toUpperCase();

function join(code) {
  code = code.trim().toUpperCase();
  if (code.length !== 4) { $('#joinErr').textContent = 'Room codes have 4 characters.'; return; }
  const savedPid = localStorage.getItem('yeet-pid-' + code) || undefined;
  socket.emit('room:join', { code, pid: savedPid }, (res) => {
    if (!res.ok) { $('#joinErr').textContent = res.error; showPane('joinPane'); $('#navb').classList.add('hidden'); return; }
    session = { code, pid: res.pid, name: res.name };
    localStorage.setItem('yeet-pid-' + code, res.pid);
    const firstJoin = !joined;
    joined = true;
    $('#who').style.display = ''; $('#who').textContent = res.name;
    $('#roomPill').style.display = ''; $('#roomPill').textContent = code;
    $('#navb').classList.remove('hidden');
    $('#banner').classList.toggle('hidden', res.hostOnline);
    $('#banner').textContent = 'Host is offline. Waiting for them to come back…';
    loadSaved();
    for (const h of res.history) {
      const old = items.get(h.id) || {};
      items.set(h.id, { ...old, ...h, saved: old.saved || h.saved, caught: old.caught || h.caught, myVote: h.myVote, votes: h.votes });
    }
    if (firstJoin) showPane('catchPane');
    else if (pane === 'joinPane') showPane('catchPane');
  });
}
$('#joinForm').addEventListener('submit', (e) => { e.preventDefault(); join($('#codeIn').value); });
if (urlCode) { $('#codeIn').value = urlCode; }
socket.on('connect', () => { if (session) join(session.code); else if (urlCode) join(urlCode); });

socket.on('host:status', ({ online }) => {
  $('#banner').classList.toggle('hidden', online);
  $('#banner').textContent = 'Host is offline. Waiting for them to come back…';
});

// ---------- saved items live on this phone ----------
function savedKey() { return 'yeet-saved-' + session.code; }
function loadSaved() {
  try {
    const s = JSON.parse(localStorage.getItem(savedKey()) || '{}');
    for (const [id, it] of Object.entries(s)) items.set(id, { ...(items.get(id) || it), saved: true });
  } catch { /* ignore */ }
}
function persistSaved() {
  const out = {};
  for (const it of items.values()) if (it.saved) out[it.id] = { id: it.id, kind: it.kind, title: it.title, text: it.text, url: it.url, image: it.image, poll: it.poll, at: it.at };
  try { localStorage.setItem(savedKey(), JSON.stringify(out)); } catch { toast('Phone storage is full. Could not keep that offline.'); }
}

// ---------- incoming content + catching ----------
socket.on('content:incoming', (c) => {
  items.set(c.id, { ...c, caught: false, saved: false, missed: false, myVote: null, votes: c.poll ? c.poll.options.map(() => 0) : null });
  floating.push(c.id);
  if (navigator.vibrate) navigator.vibrate(20);
  if (pane !== 'catchPane' || sheetOpen) {
    toast('Something was thrown! Go to Catch 🙌');
    catchDot(floating.length);
  }
  pump();
  if (pane === 'roomPane') renderRoom();
});

const canShow = () => joined && !ended && pane === 'catchPane' && !sheetOpen;

function pump() {
  const wait = $('#wait'), q = $('#queue'), hint = $('#hint');
  if (front) { updateQueue(); return; }
  if (!floating.length || !canShow()) {
    wait.classList.toggle('hidden', !!floating.length && canShow() ? true : false);
    q.classList.add('hidden'); hint.classList.add('hidden');
    return;
  }
  const id = floating.shift();
  const it = items.get(id);
  const el = document.createElement('div');
  el.className = 'fcard enter';
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.setAttribute('aria-label', 'Catch: ' + (it.title || it.text || it.kind) + '. Swipe up or press Enter.');
  const label = it.kind === 'poll' ? it.poll.question : it.title || it.text || it.url || '';
  el.innerHTML = `<div class="inner"><div class="pic" ${it.image ? `style="background-image:url(${it.image})"` : ''}>${it.image ? '' : KIND_ICON[it.kind]}</div><div class="ttl">${esc(label)}</div><div class="tm"><i></i></div></div>`;
  $('#catchPane').appendChild(el);
  wait.classList.add('hidden'); hint.classList.remove('hidden');
  front = { id, el, start: performance.now(), raf: 0, done: false };
  bindDrag(front);
  tick(front);
  updateQueue();
}
function updateQueue() {
  const q = $('#queue');
  q.classList.toggle('hidden', !floating.length);
  q.textContent = '+' + floating.length + ' more coming';
}
function tick(f) {
  const bar = $('.tm i', f.el);
  const step = () => {
    if (f.done) return;
    const left = 1 - (performance.now() - f.start) / CATCH_MS;
    if (bar) bar.style.transform = `scaleX(${Math.max(0, left)})`;
    if (left <= 0) return miss(f);
    f.raf = requestAnimationFrame(step);
  };
  f.raf = requestAnimationFrame(step);
}

function bindDrag(f) {
  const el = f.el;
  let sx = 0, sy = 0, t0 = 0, dragging = false;
  el.addEventListener('pointerdown', (e) => { dragging = true; sx = e.clientX; sy = e.clientY; t0 = performance.now(); el.setPointerCapture(e.pointerId); el.classList.remove('enter'); el.style.animation = 'none'; });
  el.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    el.style.transform = `translate(${dx * 0.6}px, ${dy}px) rotate(${dx / 25}deg)`;
  });
  const end = (e) => {
    if (!dragging) return; dragging = false;
    const dx = e.clientX - sx, dy = e.clientY - sy, dt = Math.max(1, performance.now() - t0);
    const vy = dy / dt; // px per ms, negative = up
    if (dy < -70 || (vy < -0.5 && dy < -25)) return catchIt(f);
    el.style.transition = 'transform .3s cubic-bezier(.3,1.4,.5,1)'; el.style.transform = '';
    setTimeout(() => { el.style.transition = ''; }, 320);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); catchIt(f); } });
}

function sparkles(el) {
  const r = el.getBoundingClientRect(), pr = $('#catchPane').getBoundingClientRect();
  for (let i = 0; i < 10; i++) {
    const s = document.createElement('span');
    s.className = 'sparkle'; s.textContent = ['✨', '💜', '⭐', '🎉'][i % 4];
    s.style.left = r.left - pr.left + r.width / 2 + 'px'; s.style.top = r.top - pr.top + r.height / 2 + 'px';
    s.style.setProperty('--dx', (Math.random() - 0.5) * 240 + 'px'); s.style.setProperty('--dy', -60 - Math.random() * 180 + 'px');
    $('#catchPane').appendChild(s); setTimeout(() => s.remove(), 950);
  }
}

function catchIt(f) {
  if (f.done) return; f.done = true; cancelAnimationFrame(f.raf);
  const it = items.get(f.id);
  it.caught = true; it.missed = false;
  socket.emit('content:catch', { id: f.id });
  if (navigator.vibrate) navigator.vibrate([30, 40, 30]);
  sparkles(f.el);
  f.el.style.transition = ''; f.el.classList.add('go');
  setTimeout(() => {
    f.el.remove(); front = null;
    openSheet(f.id);
  }, 420);
}

function miss(f) {
  if (f.done) return; f.done = true; cancelAnimationFrame(f.raf);
  const it = items.get(f.id);
  it.missed = true;
  socket.emit('content:miss', { id: f.id });
  f.el.remove(); front = null;
  tomato(); // only on this phone, nobody else sees it
  setTimeout(pump, 1200);
}

function tomato() {
  if (navigator.vibrate) navigator.vibrate([80, 30, 120]);
  const d = document.createElement('div');
  d.className = 'tomato';
  d.innerHTML = `<div class="t">🍅</div>
    <div class="splat"><svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet"><g fill="#d6303a">
      <circle cx="50" cy="48" r="26"/><circle cx="26" cy="36" r="11"/><circle cx="74" cy="30" r="9"/><circle cx="70" cy="68" r="13"/><circle cx="30" cy="70" r="8"/><circle cx="52" cy="82" r="7"/>
      <path d="M44 66c2 12 3 22 1 30 5-6 6-18 4-30zM62 60c1 8 3 16 6 22 1-8 0-16-2-22z"/></g>
      <g fill="#f4d35e"><ellipse cx="46" cy="42" rx="2.2" ry="1.2"/><ellipse cx="57" cy="52" rx="2.2" ry="1.2"/><ellipse cx="40" cy="56" rx="2.2" ry="1.2"/></g></svg></div>
    <div class="lbl">Missed it! 🍅 Only you saw that.</div>`;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 3800);
}

// ---------- the sheet (opened item) ----------
function openSheet(id) {
  const it = items.get(id); if (!it) return;
  sheetOpen = id;
  renderSheet();
  $('#sheetBg').classList.add('on'); $('#sheet').classList.add('on');
}
function closeSheet() {
  sheetOpen = null;
  $('#sheetBg').classList.remove('on'); $('#sheet').classList.remove('on');
  clearCatchDot(); pump();
}
$('#sheetBg').onclick = closeSheet;

function renderSheet() {
  const it = items.get(sheetOpen); if (!it) return;
  let body = '';
  if (it.kind === 'image') body += `<img class="full" src="${it.image}" alt="${esc(it.title || 'Shared image')}">${it.title ? `<h3 style="margin-bottom:8px">${esc(it.title)}</h3>` : ''}`;
  if (it.kind === 'link') body += `<div class="card soft" style="margin-bottom:12px"><span class="eyebrow">Link</span><h3 style="margin:6px 0 4px">${esc(it.title)}</h3><p class="muted" style="word-break:break-all;font-size:14px">${esc(it.url)}</p></div><a class="btn primary big" style="width:100%" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">Open link ↗</a>`;
  if (it.kind === 'note') body += `${it.title ? `<h3 style="margin-bottom:8px">${esc(it.title)}</h3>` : ''}<p style="white-space:pre-wrap">${esc(it.text)}</p>`;
  if (it.kind === 'question') body += `<span class="eyebrow">${esc(it.title || 'Question from the host')}</span><h3 style="margin:8px 0 14px">${esc(it.text)}</h3><textarea id="ans" maxlength="600" placeholder="Your answer…"></textarea><button class="btn dark" id="ansBtn" style="margin-top:10px;width:100%">Send my answer</button>`;
  if (it.kind === 'poll') {
    const total = (it.votes || []).reduce((a, b) => a + b, 0);
    body += `<span class="eyebrow">Poll</span><h3 style="margin:8px 0 14px">${esc(it.poll.question)}</h3>` + it.poll.options.map((o, i) => {
      const pct = total ? Math.round((it.votes[i] / total) * 100) : 0;
      return `<button class="opt ${it.myVote === i ? 'mine' : ''}" data-opt="${i}"><i class="f" style="width:${it.myVote != null ? pct : 0}%"></i><span>${esc(o)}<b>${it.myVote != null ? pct + '%' : ''}</b></span></button>`;
    }).join('') + `<p class="muted" style="font-size:13px">${it.myVote != null ? `${total} vote${total === 1 ? '' : 's'}. Tap another option to change your vote.` : 'Tap an option to vote.'}</p>`;
  }
  const dl = it.kind === 'image' ? `<a class="btn" style="flex:1" href="${it.image}" download="yeet-image.jpg">Download</a>` : '';
  $('#sheet').innerHTML = `<div class="grab"></div>${body}
    <div class="react">${['🔥', '😂', '❤️', '👏', '🤯'].map((e) => `<button data-r="${e}" aria-label="React ${e}">${e}</button>`).join('')}</div>
    <div style="display:flex;gap:8px"><button class="btn ${it.saved ? 'pink' : ''}" style="flex:1" id="saveBtn">${it.saved ? '💾 Saved' : '💾 Save'}</button>${dl}<button class="btn dark" style="flex:1" id="closeBtn">Close</button></div>`;
  $('#closeBtn').onclick = closeSheet;
  $('#saveBtn').onclick = () => {
    it.saved = !it.saved;
    if (it.saved) socket.emit('content:save', { id: it.id });
    persistSaved(); renderSheet(); toast(it.saved ? 'Saved on this phone' : 'Removed from saved');
  };
  $$('#sheet [data-r]').forEach((b) => (b.onclick = () => { socket.emit('content:react', { id: it.id, emoji: b.dataset.r }); if (navigator.vibrate) navigator.vibrate(10); }));
  $$('#sheet [data-opt]').forEach((b) => (b.onclick = () => {
    socket.emit('poll:vote', { id: it.id, option: Number(b.dataset.opt) }, (res) => { if (res.ok) { it.myVote = Number(b.dataset.opt); it.votes = res.votes; renderSheet(); } });
  }));
  const ab = $('#ansBtn');
  if (ab) ab.onclick = () => {
    const text = $('#ans').value.trim(); if (!text) return;
    socket.emit('submit', { kind: 'feedback', text: `Re: "${it.text.slice(0, 80)}": ${text}`, anonymous: false }, (res) => {
      if (res.ok) { toast('Answer thrown back 🚀'); $('#ans').value = ''; } else toast(res.error);
    });
  };
}
socket.on('poll:results', ({ id, votes }) => {
  const it = items.get(id); if (!it) return;
  it.votes = votes;
  if (sheetOpen === id) renderSheet();
});

// ---------- The Room tab ----------
$('#roomPane .tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  filter = b.dataset.f;
  $$('#roomPane .tabs button').forEach((x) => x.classList.toggle('on', x === b));
  renderRoom();
});
function renderRoom() {
  const list = [...items.values()].filter((i) => filter === 'all' || i.saved).sort((a, b) => b.at - a.at);
  const box = $('#roomList');
  if (!list.length) { box.innerHTML = `<p class="muted">${filter === 'saved' ? 'Nothing saved yet. Open an item and tap Save.' : 'Nothing thrown yet.'}</p>`; return; }
  box.innerHTML = list.map((i) => {
    const label = i.kind === 'poll' ? i.poll.question : i.title || i.text || i.url;
    const status = i.caught ? '✋ caught' : i.missed ? '🍅 missed, still yours to open' : 'tap to open';
    return `<button class="rcard" data-id="${i.id}"><div class="th" ${i.image ? `style="background-image:url(${i.image})"` : ''}>${i.image ? '' : KIND_ICON[i.kind]}</div><div><div class="tt">${esc(label)}</div><small>${status}${i.saved ? ' · 💾 saved' : ''}</small></div></button>`;
  }).join('');
}
$('#roomList').addEventListener('click', (e) => { const c = e.target.closest('.rcard'); if (c) openSheet(c.dataset.id); });

// ---------- Throw back ----------
let backKind = 'question', photoData = '';
const FIELDS = {
  question: () => `<label class="field">Your question</label><textarea id="bText" maxlength="600" placeholder="Ask anything…"></textarea>`,
  photo: () => `<label class="field">Choose or take a photo</label><input type="file" id="bFile" accept="image/*"><div id="bPrev" style="margin-top:10px"></div><label class="field" style="margin-top:10px">Caption (optional)</label><input type="text" id="bText" maxlength="200">`,
  link: () => `<label class="field">Link</label><input type="text" id="bUrl" placeholder="https://…" autocapitalize="off">`,
  feedback: () => `<label class="field">Your feedback</label><textarea id="bText" maxlength="600" placeholder="What's working? What isn't?"></textarea>`,
};
function renderBack() {
  photoData = '';
  $('#backFields').innerHTML = FIELDS[backKind]();
  const f = $('#bFile');
  if (f) f.onchange = async (e) => {
    try { photoData = await fileToDataUrl(e.target.files[0], 1100, 0.78); $('#bPrev').innerHTML = `<img src="${photoData}" style="max-height:150px;border-radius:12px">`; } catch (err) { toast(err.message); }
  };
}
$('#seg').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  backKind = b.dataset.k;
  $$('#seg button').forEach((x) => x.classList.toggle('on', x === b));
  renderBack();
});
$('#backForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const payload = { kind: backKind, text: ($('#bText')?.value || '').trim(), url: ($('#bUrl')?.value || '').trim(), image: photoData, anonymous: $('#anon').checked };
  $('#backBtn').disabled = true;
  socket.emit('submit', payload, (res) => {
    $('#backBtn').disabled = false;
    if (!res.ok) return toast(res.error);
    const form = $('#backFields'); form.classList.add('fly-out');
    if (navigator.vibrate) navigator.vibrate(25);
    setTimeout(() => { form.classList.remove('fly-out'); renderBack(); }, 600);
    toast('Thrown to the host 🚀');
  });
});
renderBack();

// ---------- the room closes ----------
socket.on('room:ended', ({ items: shared }) => {
  ended = true;
  if (front) { cancelAnimationFrame(front.raf); front.el.remove(); front = null; }
  closeSheet();
  $('#navb').classList.add('hidden'); $('#banner').classList.add('hidden');
  $('#endList').innerHTML = shared.length
    ? shared.map((s) => `<div class="rcard" style="display:block"><div class="tt">${KIND_ICON[s.kind]} ${esc(s.title || s.text || s.url || s.kind)}</div>${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" style="font-size:13px">${esc(s.url)}</a>` : ''}</div>`).join('')
    : '<p class="muted">Nothing was thrown this time.</p>';
  showPane('endPane');
});

if (!urlCode) showPane('joinPane');
