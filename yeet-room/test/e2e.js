// End-to-end test of the real server using real Socket.IO clients (one host + three "phones").
// It tests the server logic over real websockets. It does not test the browser UI or the camera.
process.env.PORT = process.env.PORT || '3917';
const assert = require('assert');
const { io: connect } = require('socket.io-client');
const { server, rooms } = require('../server.js');

const URL_ = `http://localhost:${process.env.PORT}`;
const client = () => connect(URL_, { transports: ['websocket'], forceNew: true });
const emit = (s, ev, ...args) => new Promise((res) => s.emit(ev, ...args, res));
const once = (s, ev, ms = 2000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout waiting for ' + ev)), ms); s.once(ev, (d) => { clearTimeout(t); res(d); }); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const ok = (m) => console.log(`  ok  ${++n}. ${m}`);

// a 1x1 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

(async () => {
  await new Promise((r) => server.listening ? r() : server.once('listening', r));

  // ---- Phase 1: room + QR + joining
  const host = client();
  await once(host, 'connect');
  const created = await emit(host, 'room:create', 'http://localhost:' + process.env.PORT);
  assert.ok(created.ok && /^[A-Z2-9]{4}$/.test(created.code), 'room code');
  assert.ok(created.qr.startsWith('data:image/png;base64,'), 'qr is a png data url');
  assert.ok(/\/join\?room=/.test(created.joinUrl) && !/localhost/.test(created.joinUrl) || process.env.ALLOW_LOCALHOST, 'join URL should not say localhost (phones cannot reach that) unless no LAN is available: ' + created.joinUrl);
  ok(`room ${created.code} created, QR generated, phones will open ${created.joinUrl}`);

  const code = created.code;
  const phones = [client(), client(), client()];
  await Promise.all(phones.map((p) => once(p, 'connect')));
  const hostSeen = [];
  host.on('participants', (p) => hostSeen.push(p));
  const joins = [];
  for (const p of phones) joins.push(await emit(p, 'room:join', { code }));
  assert.ok(joins.every((j) => j.ok && j.name && j.pid));
  assert.strictEqual(new Set(joins.map((j) => j.name)).size >= 2, true, 'names mostly unique');
  await wait(100);
  assert.strictEqual(hostSeen.at(-1).count, 3);
  ok('3 phones joined without accounts; host sees 3 participants: ' + joins.map((j) => j.name).join(', '));

  const bad = await emit(client(), 'room:join', { code: 'ZZZZ' });
  assert.strictEqual(bad.ok, false);
  ok('joining a wrong code is rejected with a friendly error');

  // ---- Phase 2: real-time content sharing
  const incoming = phones.map((p) => once(p, 'content:incoming'));
  const y = await emit(host, 'content:yeet', { kind: 'image', title: 'Slide 1', image: PNG });
  assert.ok(y.ok && y.delivered === 3);
  const got = await Promise.all(incoming);
  assert.ok(got.every((g) => g.id === y.id && g.image === PNG && g.title === 'Slide 1'));
  ok('image YEETed from host arrived on all 3 phones');

  assert.strictEqual((await emit(host, 'content:yeet', { kind: 'image', image: 'javascript:alert(1)' })).ok, false);
  assert.strictEqual((await emit(host, 'content:yeet', { kind: 'link', url: 'javascript:alert(1)' })).ok, false);
  await wait(350);
  const lk = await emit(host, 'content:yeet', { kind: 'link', url: 'example.com/notes', title: 'Notes' });
  assert.ok(lk.ok && lk.item.url === 'https://example.com/notes');
  ok('unsafe image/link payloads are rejected; plain domains are turned into https links');

  // ---- Phase 3: catching
  const stats = [];
  host.on('content:stats', (s) => stats.push(s));
  phones[0].emit('content:catch', { id: y.id });
  phones[1].emit('content:catch', { id: y.id });
  phones[2].emit('content:miss', { id: y.id });
  await wait(150);
  const last = stats.at(-1);
  assert.strictEqual(last.caught, 2);
  assert.strictEqual(last.missed, 1);
  ok('host sees 2 caught + 1 missed (a count only, never who missed)');
  assert.ok(!JSON.stringify(stats).includes(joins[2].name), 'missed participant name is not exposed');
  assert.ok(!JSON.stringify(stats).includes(joins[2].pid), 'missed participant id is not exposed');
  phones[2].emit('content:catch', { id: y.id }); // catches late: moves from missed to caught
  await wait(100);
  assert.strictEqual(stats.at(-1).caught, 3);
  assert.strictEqual(stats.at(-1).missed, 0);
  phones[0].emit('content:save', { id: y.id });
  phones[0].emit('content:react', { id: y.id, emoji: '🔥' });
  phones[1].emit('content:react', { id: y.id, emoji: '🔥' });
  phones[1].emit('content:react', { id: y.id, emoji: '💣' }); // not allowed
  await wait(150);
  assert.strictEqual(stats.at(-1).saved, 1);
  assert.strictEqual(stats.at(-1).reactions['🔥'], 2);
  assert.strictEqual(stats.at(-1).reactions['💣'], undefined);
  ok('saves and reactions are counted; unknown reactions are ignored');

  // ---- Phase 5: polls and throw-back
  const pollIncoming = once(phones[0], 'content:incoming');
  await wait(350);
  const poll = await emit(host, 'content:yeet', { kind: 'poll', poll: { question: 'Best snack?', options: ['Suya', 'Puff puff', 'Chin chin'] } });
  assert.ok(poll.ok);
  await pollIncoming;
  assert.strictEqual((await emit(phones[0], 'poll:vote', { id: poll.id, option: 0 })).ok, true);
  assert.strictEqual((await emit(phones[1], 'poll:vote', { id: poll.id, option: 0 })).ok, true);
  const v3 = await emit(phones[2], 'poll:vote', { id: poll.id, option: 1 });
  assert.deepStrictEqual(v3.votes, [2, 1, 0]);
  const v3b = await emit(phones[2], 'poll:vote', { id: poll.id, option: 2 }); // changes mind
  assert.deepStrictEqual(v3b.votes, [2, 0, 1]);
  assert.strictEqual((await emit(phones[2], 'poll:vote', { id: poll.id, option: 9 })).ok, false);
  ok('poll voting works: one vote each, can change vote, bad options rejected, live totals ' + JSON.stringify(v3b.votes));
  await wait(50);
  assert.deepStrictEqual(stats.filter((s) => s.id === poll.id).at(-1).votes, [2, 0, 1]);
  ok('host dashboard receives the same live poll totals');

  const subs = [];
  host.on('submission', (s) => subs.push(s));
  assert.ok((await emit(phones[0], 'submit', { kind: 'question', text: 'How does hand tracking work?', anonymous: true })).ok);
  await wait(900);
  assert.ok((await emit(phones[1], 'submit', { kind: 'photo', image: PNG, text: 'cool' })).ok);
  await wait(900);
  assert.ok((await emit(phones[2], 'submit', { kind: 'link', url: 'https://example.org' })).ok);
  await wait(900);
  assert.ok((await emit(phones[2], 'submit', { kind: 'feedback', text: 'Loved it' })).ok);
  await wait(150);
  assert.strictEqual(subs.length, 4);
  assert.strictEqual(subs[0].from, 'Anonymous');
  assert.ok(!JSON.stringify(subs[0]).includes(joins[0].pid), 'anonymous question carries no id');
  assert.strictEqual(subs[1].from, joins[1].name);
  ok('host inbox received question (anonymous), photo, link and feedback');
  assert.strictEqual((await emit(phones[0], 'submit', { kind: 'question', text: 'a' })).ok, true);
  const spam = await emit(phones[0], 'submit', { kind: 'question', text: 'b' });
  assert.strictEqual(spam.ok, false);
  ok('rapid-fire submissions are rate limited');
  assert.strictEqual((await emit(phones[1], 'submit', { kind: 'photo', image: 'data:text/html;base64,PHNjcmlwdD4=' })).ok, false);
  ok('non-image "photos" are rejected');

  // a participant cannot act as host
  assert.strictEqual((await emit(phones[0], 'content:yeet', { kind: 'note', text: 'hi' })).ok, false);
  assert.strictEqual((await emit(phones[0], 'room:end')).ok, false);
  ok('participants cannot YEET or end the room');

  // ---- reconnect: a phone refreshes and keeps its identity and history
  phones[0].disconnect();
  await wait(100);
  assert.strictEqual(hostSeen.at(-1).list.find((p) => p.id === joins[0].pid).connected, false);
  const back = client(); await once(back, 'connect');
  const rj = await emit(back, 'room:join', { code, pid: joins[0].pid });
  assert.strictEqual(rj.pid, joins[0].pid);
  assert.strictEqual(rj.name, joins[0].name);
  assert.strictEqual(rj.history.length, 3);
  assert.strictEqual(rj.history.find((h) => h.id === y.id).saved, true);
  assert.strictEqual(rj.history.find((h) => h.id === poll.id).myVote, 0);
  ok('refreshing a phone keeps its name, saved items and poll vote');

  // late joiner gets history
  const late = client(); await once(late, 'connect');
  const lj = await emit(late, 'room:join', { code });
  assert.strictEqual(lj.history.length, 3);
  ok('a late joiner can open everything shared before they arrived');

  // ---- host reconnect
  const hostKey = created.hostKey;
  host.disconnect();
  const offline = once(phones[1], 'host:status');
  assert.strictEqual((await offline).online, false);
  const host2 = client(); await once(host2, 'connect');
  const res = await emit(host2, 'room:resume', { code, hostKey, origin: 'http://localhost:' + process.env.PORT });
  assert.ok(res.ok && res.content.length === 3 && res.submissions.length >= 4 && res.participants.length === 4);
  const wrong = await emit(client(), 'room:resume', { code, hostKey: 'nope' });
  assert.strictEqual(wrong.ok, false);
  ok('host can refresh the dashboard and resume the same room; a wrong key cannot');

  // ---- end room
  const ended = [once(phones[1], 'room:ended'), once(late, 'room:ended')];
  const endRes = await emit(host2, 'room:end');
  assert.ok(endRes.ok && endRes.recap.items.length === 3 && endRes.recap.participants === 4);
  const e = await Promise.all(ended);
  assert.strictEqual(e[0].items.length, 3);
  assert.ok(!rooms.has(code));
  const after = await emit(client(), 'room:join', { code });
  assert.strictEqual(after.ok, false);
  ok('ending the room sends every phone a recap, deletes the room, and the code stops working');

  console.log(`\n${n} end-to-end checks passed`);
  process.exit(0);
})().catch((e) => { console.error('\nFAILED:', e); process.exit(1); });
