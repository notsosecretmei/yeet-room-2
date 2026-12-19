/**
 * YEET Room server
 * ----------------
 * Express serves the web pages; Socket.IO carries every real-time message.
 * Rooms live only in memory (they are temporary by design) and vanish when
 * the host ends the session.
 */
const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, ''); // set this when deployed

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 6e6 });

// ---------- static files ----------
app.use(express.static(path.join(__dirname, 'public')));
// MediaPipe's wasm files come from npm so the demo also works with weak wifi.
app.use('/vendor/mediapipe', express.static(path.join(__dirname, 'node_modules/@mediapipe/tasks-vision')));
app.get('/host', (_req, res) => res.sendFile(path.join(__dirname, 'public/host.html')));
app.get('/join', (_req, res) => res.sendFile(path.join(__dirname, 'public/join.html')));
app.get('/api/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

// ---------- helpers ----------
function lanAddress() {
  const nets = os.networkInterfaces();
  const found = [];
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) {
      if (n.family === 'IPv4' && !n.internal) found.push(n.address);
    }
  }
  // Prefer typical home / office wifi ranges
  return found.find((a) => a.startsWith('192.168.')) || found.find((a) => a.startsWith('10.')) || found[0] || null;
}

/** The URL phones should open. If the host page is on "localhost", phones can't
 *  reach that, so swap in the laptop's wifi address. */
function baseUrlFor(origin) {
  if (PUBLIC_URL) return PUBLIC_URL;
  try {
    const u = new URL(origin);
    if (['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) {
      const ip = lanAddress();
      if (ip) return `${u.protocol}//${ip}:${u.port || PORT}`;
    }
    return u.origin;
  } catch {
    const ip = lanAddress();
    return ip ? `http://${ip}:${PORT}` : `http://localhost:${PORT}`;
  }
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeCode() {
  for (let tries = 0; tries < 50; tries++) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
  throw new Error('no free room code');
}

const ADJ = ['Purple', 'Cosmic', 'Sneaky', 'Bouncy', 'Velvet', 'Turbo', 'Mellow', 'Zesty', 'Fuzzy', 'Electric', 'Lucky', 'Cheeky'];
const ANI = ['Otter', 'Falcon', 'Panda', 'Gecko', 'Lynx', 'Koala', 'Heron', 'Mantis', 'Quokka', 'Ibis', 'Narwhal', 'Fox'];
const randomName = () => `${ADJ[crypto.randomInt(ADJ.length)]} ${ANI[crypto.randomInt(ANI.length)]}`;

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const IMG_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
function cleanImage(v) {
  if (typeof v !== 'string' || v.length > 3.5e6 || !IMG_RE.test(v)) return '';
  return v;
}
function cleanUrl(v) {
  const s = str(v, 500);
  if (!s) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return ['http:', 'https:'].includes(u.protocol) ? u.href : '';
  } catch {
    return '';
  }
}
const newId = () => crypto.randomBytes(6).toString('hex');

// ---------- room store ----------
/** @type {Map<string, any>} */
const rooms = new Map();

function createRoom() {
  const code = makeCode();
  const room = {
    code,
    hostKey: crypto.randomBytes(16).toString('hex'),
    hostSocket: null,
    createdAt: Date.now(),
    lastActive: Date.now(),
    participants: new Map(), // pid -> {id,name,socketId,connected,caught,missed,saved,joinedAt}
    content: [], // yeeted items (newest last)
    submissions: [], // things participants threw back
  };
  rooms.set(code, room);
  return room;
}

function publicContent(c) {
  return { id: c.id, kind: c.kind, title: c.title, text: c.text, url: c.url, image: c.image, poll: c.poll ? { question: c.poll.question, options: c.poll.options } : null, at: c.at };
}
function statsFor(c) {
  return {
    id: c.id,
    caught: c.caughtBy.size,
    missed: c.missedBy.size,
    saved: c.savedBy.size,
    reactions: c.reactions,
    votes: c.poll ? c.poll.options.map((_, i) => [...c.votes.values()].filter((v) => v === i).length) : null,
  };
}
function participantList(room) {
  return [...room.participants.values()].map((p) => ({ id: p.id, name: p.name, connected: p.connected, caught: p.caught, saved: p.saved }));
}
function pushParticipants(room) {
  if (room.hostSocket) {
    const list = participantList(room);
    io.to(room.hostSocket).emit('participants', { count: list.filter((p) => p.connected).length, list });
  }
}
function toHost(room, ev, payload) {
  if (room.hostSocket) io.to(room.hostSocket).emit(ev, payload);
}
const roomChannel = (room) => `room:${room.code}`;

// tiny per-socket rate limiter
function limiter(socket, key, ms) {
  const now = Date.now();
  socket.data.last = socket.data.last || {};
  if (now - (socket.data.last[key] || 0) < ms) return false;
  socket.data.last[key] = now;
  return true;
}

// ---------- real-time ----------
io.on('connection', (socket) => {
  // ===== HOST =====
  socket.on('room:create', async (origin, cb) => {
    try {
      const room = createRoom();
      room.hostSocket = socket.id;
      socket.data = { role: 'host', code: room.code, last: {} };
      socket.join(roomChannel(room));
      const joinUrl = `${baseUrlFor(origin)}/join?room=${room.code}`;
      const qr = await QRCode.toDataURL(joinUrl, { margin: 1, width: 360, color: { dark: '#1A1411', light: '#FFFFFF' } });
      cb({ ok: true, code: room.code, hostKey: room.hostKey, joinUrl, qr });
    } catch (e) {
      cb({ ok: false, error: 'Could not create room' });
    }
  });

  socket.on('room:resume', async ({ code, hostKey, origin } = {}, cb) => {
    const room = rooms.get(str(code, 8));
    if (!room || room.hostKey !== hostKey) return cb({ ok: false, error: 'Room no longer exists' });
    room.hostSocket = socket.id;
    room.lastActive = Date.now();
    socket.data = { role: 'host', code: room.code, last: {} };
    socket.join(roomChannel(room));
    const joinUrl = `${baseUrlFor(origin)}/join?room=${room.code}`;
    const qr = await QRCode.toDataURL(joinUrl, { margin: 1, width: 360, color: { dark: '#1A1411', light: '#FFFFFF' } });
    io.to(roomChannel(room)).emit('host:status', { online: true });
    cb({
      ok: true, code: room.code, joinUrl, qr,
      participants: participantList(room),
      content: room.content.map((c) => ({ ...publicContent(c), stats: statsFor(c) })),
      submissions: room.submissions,
    });
  });

  socket.on('content:yeet', (data = {}, cb = () => {}) => {
    const room = rooms.get(socket.data?.code);
    if (!room || socket.data.role !== 'host') return cb({ ok: false, error: 'Not a host' });
    if (!limiter(socket, 'yeet', 300)) return cb({ ok: false, error: 'Slow down' });
    if (room.content.length >= 100) return cb({ ok: false, error: 'Room is full of content' });

    const kind = ['image', 'link', 'note', 'question', 'poll'].includes(data.kind) ? data.kind : null;
    if (!kind) return cb({ ok: false, error: 'Unknown content type' });

    const item = {
      id: newId(), kind, at: Date.now(),
      title: str(data.title, 120), text: str(data.text, 1000), url: '', image: '', poll: null,
      caughtBy: new Set(), missedBy: new Set(), savedBy: new Set(), reactions: {}, votes: new Map(),
    };
    if (kind === 'image') {
      item.image = cleanImage(data.image);
      if (!item.image) return cb({ ok: false, error: 'Image was not valid or was too large' });
    } else if (kind === 'link') {
      item.url = cleanUrl(data.url);
      if (!item.url) return cb({ ok: false, error: 'That does not look like a web link' });
      if (!item.title) item.title = new URL(item.url).hostname;
    } else if (kind === 'note' || kind === 'question') {
      if (!item.text) return cb({ ok: false, error: 'Write something first' });
    } else if (kind === 'poll') {
      const q = str(data.poll?.question, 160);
      const opts = (Array.isArray(data.poll?.options) ? data.poll.options : []).map((o) => str(o, 60)).filter(Boolean).slice(0, 6);
      if (!q || opts.length < 2) return cb({ ok: false, error: 'A poll needs a question and at least 2 options' });
      item.poll = { question: q, options: opts };
      item.title = q;
    }
    room.content.push(item);
    room.lastActive = Date.now();

    io.to(roomChannel(room)).except(socket.id).emit('content:incoming', publicContent(item));
    toHost(room, 'content:stats', statsFor(item));
    cb({ ok: true, id: item.id, delivered: [...room.participants.values()].filter((p) => p.connected).length, item: publicContent(item) });
  });

  socket.on('room:end', (cb = () => {}) => {
    const room = rooms.get(socket.data?.code);
    if (!room || socket.data.role !== 'host') return cb({ ok: false });
    const recap = {
      code: room.code,
      minutes: Math.max(1, Math.round((Date.now() - room.createdAt) / 60000)),
      participants: room.participants.size,
      items: room.content.map((c) => ({ ...publicContent(c), image: c.image ? '(image)' : '', stats: statsFor(c) })),
      submissions: room.submissions.map((s) => ({ ...s, image: s.image ? '(photo)' : '' })),
    };
    // Give every phone a final recap of what was shared, then close the room.
    io.to(roomChannel(room)).except(socket.id).emit('room:ended', {
      items: room.content.map((c) => ({ id: c.id, kind: c.kind, title: c.title, url: c.url, text: c.text })),
    });
    io.in(roomChannel(room)).socketsLeave(roomChannel(room));
    rooms.delete(room.code);
    cb({ ok: true, recap });
  });

  // ===== PARTICIPANT =====
  socket.on('room:join', ({ code, pid, name } = {}, cb) => {
    const room = rooms.get(str(code, 8).toUpperCase());
    if (!room) return cb({ ok: false, error: 'No room with that code. Check the screen and try again.' });
    let p = pid && room.participants.get(pid);
    if (!p) {
      if (room.participants.size >= 200) return cb({ ok: false, error: 'This room is full' });
      p = { id: newId(), name: str(name, 24) || randomName(), connected: true, caught: 0, missed: 0, saved: 0, joinedAt: Date.now() };
      room.participants.set(p.id, p);
    }
    p.socketId = socket.id;
    p.connected = true;
    socket.data = { role: 'participant', code: room.code, pid: p.id, last: {} };
    socket.join(roomChannel(room));
    room.lastActive = Date.now();
    pushParticipants(room);
    cb({
      ok: true, pid: p.id, name: p.name, hostOnline: !!room.hostSocket,
      // history so late joiners can open earlier items from "The Room"
      history: room.content.map((c) => ({
        ...publicContent(c),
        caught: c.caughtBy.has(p.id), saved: c.savedBy.has(p.id),
        myVote: c.votes.has(p.id) ? c.votes.get(p.id) : null,
        votes: statsFor(c).votes,
      })),
    });
  });

  function participantCtx() {
    const room = rooms.get(socket.data?.code);
    const p = room && socket.data.role === 'participant' ? room.participants.get(socket.data.pid) : null;
    return room && p ? { room, p } : null;
  }
  function itemCtx(id) {
    const ctx = participantCtx();
    const item = ctx && ctx.room.content.find((c) => c.id === id);
    return item ? { ...ctx, item } : null;
  }

  socket.on('content:catch', ({ id } = {}) => {
    const x = itemCtx(id); if (!x) return;
    if (!x.item.caughtBy.has(x.p.id)) { x.item.caughtBy.add(x.p.id); x.item.missedBy.delete(x.p.id); x.p.caught++; }
    toHost(x.room, 'content:stats', statsFor(x.item));
    pushParticipants(x.room);
  });
  // Missed catches are only counted as a number; the host never sees who missed.
  socket.on('content:miss', ({ id } = {}) => {
    const x = itemCtx(id); if (!x) return;
    if (!x.item.caughtBy.has(x.p.id)) x.item.missedBy.add(x.p.id);
    toHost(x.room, 'content:stats', statsFor(x.item));
  });
  socket.on('content:save', ({ id } = {}) => {
    const x = itemCtx(id); if (!x) return;
    if (!x.item.savedBy.has(x.p.id)) { x.item.savedBy.add(x.p.id); x.p.saved++; }
    toHost(x.room, 'content:stats', statsFor(x.item));
  });
  socket.on('content:react', ({ id, emoji } = {}) => {
    const x = itemCtx(id); if (!x) return;
    if (!['🔥', '😂', '❤️', '👏', '🤯'].includes(emoji)) return;
    if (!limiter(socket, 'react', 150)) return;
    x.item.reactions[emoji] = (x.item.reactions[emoji] || 0) + 1;
    toHost(x.room, 'content:stats', statsFor(x.item));
  });

  socket.on('poll:vote', ({ id, option } = {}, cb = () => {}) => {
    const x = itemCtx(id);
    if (!x || !x.item.poll) return cb({ ok: false });
    if (!Number.isInteger(option) || option < 0 || option >= x.item.poll.options.length) return cb({ ok: false });
    x.item.votes.set(x.p.id, option); // one vote each; changing your mind replaces it
    const s = statsFor(x.item);
    io.to(roomChannel(x.room)).emit('poll:results', { id: x.item.id, votes: s.votes });
    toHost(x.room, 'content:stats', s);
    cb({ ok: true, votes: s.votes });
  });

  // THROW BACK: questions, links, photos, feedback
  socket.on('submit', ({ kind, text, url, image, anonymous } = {}, cb = () => {}) => {
    const ctx = participantCtx();
    if (!ctx) return cb({ ok: false, error: 'Join a room first' });
    if (!limiter(socket, 'submit', 800)) return cb({ ok: false, error: 'Easy there, one at a time' });
    if (ctx.room.submissions.length >= 500) return cb({ ok: false, error: 'The host inbox is full' });
    const k = ['question', 'link', 'photo', 'feedback'].includes(kind) ? kind : null;
    if (!k) return cb({ ok: false, error: 'Unknown type' });
    const sub = { id: newId(), kind: k, text: str(text, 600), url: '', image: '', at: Date.now(), anonymous: !!anonymous, from: anonymous ? 'Anonymous' : ctx.p.name };
    if (k === 'link') { sub.url = cleanUrl(url || text); if (!sub.url) return cb({ ok: false, error: 'That does not look like a web link' }); }
    else if (k === 'photo') { sub.image = cleanImage(image); if (!sub.image) return cb({ ok: false, error: 'Photo was not valid or was too large' }); }
    else if (!sub.text) return cb({ ok: false, error: 'Write something first' });
    ctx.room.submissions.push(sub);
    toHost(ctx.room, 'submission', sub);
    cb({ ok: true });
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data?.code);
    if (!room) return;
    if (socket.data.role === 'host' && room.hostSocket === socket.id) {
      room.hostSocket = null;
      io.to(roomChannel(room)).emit('host:status', { online: false });
    } else if (socket.data.role === 'participant') {
      const p = room.participants.get(socket.data.pid);
      if (p && p.socketId === socket.id) { p.connected = false; pushParticipants(room); }
    }
  });
});

// Clean up abandoned rooms (host closed the laptop and never came back).
setInterval(() => {
  const cutoff = Date.now() - 4 * 3600 * 1000;
  for (const [code, room] of rooms) {
    if (!room.hostSocket && room.lastActive < cutoff) rooms.delete(code);
  }
}, 10 * 60 * 1000).unref();

server.listen(PORT, '0.0.0.0', () => {
  const ip = lanAddress();
  console.log('\n  YEET Room is running\n');
  console.log(`  Host (laptop):  http://localhost:${PORT}`);
  if (ip) console.log(`  Phones (wifi):  http://${ip}:${PORT}   (the QR code uses this automatically)`);
  console.log('');
});

module.exports = { app, server, io, rooms };
