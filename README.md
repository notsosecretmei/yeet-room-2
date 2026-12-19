# YEET Room

Don't just send it. YEET it. Pinch the air on a laptop, throw a slide, and it lands on every phone in the room.

## Run it (Windows, Mac or Linux)

1. Install Node.js 20 or newer from nodejs.org.
2. In this folder run:
   ```
   npm install
   npm start
   ```
3. On the laptop open **http://localhost:3000** (use `localhost`, not the wifi address, or the browser will block the camera).
4. Click **Create room**. A QR code appears.
5. Phones must be on the **same wifi** as the laptop. Scan the QR code. No app, no account.

First run on Windows: allow Node.js through the firewall when asked (tick *Private networks*).
If the venue wifi blocks devices from talking to each other, turn on a phone hotspot and connect the laptop and the other phones to it.

`npm install` also tries to download the hand-tracking model once so it works offline. If that fails it is fetched from Google when you turn on the camera, so the laptop needs internet the first time. You can retry any time with `npm run get-model`.

## Demo flow (2 minutes)

1. Create a room, let 3+ phones join (they appear on the dashboard).
2. Add an image, a link and a poll to the tray.
3. Click **Turn on hand tracking**. Select an item, **pinch** thumb and index finger, then **flick** your hand and release. It flies to every phone.
4. On a phone, swipe the floating card up to catch it. Let one expire to see the tomato (only that phone sees it).
5. Phones: vote in the poll, throw back a question (try anonymous). Host: watch Live results and the inbox.
6. **End room** shows a recap and phones get a closing screen.

No gesture working? **YEET it** button (or Space) does the same thing.

## Tuning the throw

Under the camera there are live readouts: `pinch` (below ~0.30 = pinching) and `speed` (how fast your palm moves, in hand-sizes per second; ~3 or more counts as a throw). Use the **throw sensitivity** slider if throws are missed or triggered too easily. Defaults live at the top of `public/gesture.js`.

## How it works

| Part | What | File |
|---|---|---|
| Server | Express serves pages, Socket.IO carries every real-time message, rooms live in memory | `server.js` |
| Hand landmarks | Google **MediaPipe Hand Landmarker** finds 21 points on the hand in the browser | `public/host.js` |
| Gesture logic | **Our own** code turns landmarks into pinch / grab / throw / drop | `public/gesture.js` |
| Host | Dashboard: QR, tray, camera, inbox, live results, recap | `public/host.*` |
| Phones | Join, swipe to catch, tomato, save, react, vote, throw back | `public/join.*` |

MediaPipe is a Google product, not Meta. This prototype uses no Meta model.

### Real-time messages

- Host to server: `room:create`, `room:resume`, `content:yeet`, `room:end`
- Server to phones: `content:incoming`, `poll:results`, `host:status`, `room:ended`
- Phones to server: `room:join`, `content:catch`, `content:miss`, `content:save`, `content:react`, `poll:vote`, `submit`
- Server to host: `participants`, `content:stats`, `submission`

### Data (in memory, deliberately no database yet)

```
Room        code, hostKey, createdAt, participants[], content[], submissions[]
Participant id, name (random), connected, caught, saved
Content     id, kind(image|link|note|question|poll), title/text/url/image/poll, caughtBy, missedBy, savedBy, reactions, votes
Submission  id, kind(question|photo|link|feedback), text/url/image, from ("Anonymous" if chosen), at
```
Rooms are temporary by design: they vanish on End room (or after 4 hours with no host). A database such as Supabase would only be needed for saved history across sessions.

## Privacy

- Camera video is processed in the host's browser and never sent anywhere.
- Participants get a random name; no accounts, phone numbers or emails.
- The host sees how many people missed an item, never who.
- Anonymous questions carry no name or id.

## Tests

```
npm test
```
- `test/gesture.test.js`: pinch / throw rules using **synthetic** hand landmarks (does not test MediaPipe or a real camera).
- `test/e2e.js`: real Socket.IO clients (1 host, 3 phones) against the real server.

## Deploying (e.g. Render)

Build command `npm install`, start command `npm start`, set env `PUBLIC_URL` to your https address. Rooms are held in memory, so use a single instance and expect them to reset when a free instance sleeps.
