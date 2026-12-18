import assert from "node:assert/strict";

const BASE = process.env.API_BASE ?? "http://127.0.0.1:8787";
const WS_BASE = BASE.replace(/^http/, "ws");

class WsQueue {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.messages = [];
    this.waiters = [];
    this.closed = new Promise((resolve) => {
      this.ws.addEventListener("close", (ev) => resolve(ev));
    });
    this.open = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (err) => reject(err));
    });
    this.ws.addEventListener("message", (ev) => {
      const parsed = JSON.parse(String(ev.data));
      if (this.waiters.length > 0) {
        const { predicate, resolve } = this.waiters[0];
        if (predicate(parsed)) {
          this.waiters.shift();
          resolve(parsed);
          return;
        }
      }
      this.messages.push(parsed);
    });
  }

  send(obj) {
    this.ws.send(JSON.stringify(obj));
  }

  nextWhere(predicate, timeoutMs = 5000) {
    const idx = this.messages.findIndex(predicate);
    if (idx !== -1) {
      return Promise.resolve(this.messages.splice(idx, 1)[0]);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for WS message`));
      }, timeoutMs);
      this.waiters.push({
        predicate,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });
  }

  close() {
    this.ws.close(1000, "test_done");
  }
}

async function main() {
  const rules = {
    digit_count: 4,
    allow_duplicates: false,
    allow_leading_zero: false,
    feedback_style: "exact_and_misplaced",
    turn_timer_secs: 60,
  };

  // 1. Host creates room
  const createRes = await fetch(`${BASE}/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rules }),
  });
  assert.equal(createRes.status, 201);
  const hostCreds = await createRes.json();
  assert.equal(hostCreds.room_code.length, 6);
  assert.equal(hostCreds.role, "host");
  console.log("1. Room created:", hostCreds.room_code);

  // 2. Host connects WS
  const hostWs = new WsQueue(`${WS_BASE}/ws/${hostCreds.room_code}`);
  await hostWs.open;
  hostWs.send({
    type: "auth",
    room_code: hostCreds.room_code,
    player_token: hostCreds.player_token,
  });
  const hostSnap1 = await hostWs.nextWhere((m) => m.type === "room_snapshot");
  assert.equal(hostSnap1.phase, "waiting_for_guest");

  // 3. Guest joins room
  const joinRes = await fetch(`${BASE}/rooms/${hostCreds.room_code}/join`, {
    method: "POST",
  });
  assert.equal(joinRes.status, 200);
  const guestCreds = await joinRes.json();
  assert.equal(guestCreds.role, "guest");
  await hostWs.nextWhere((m) => m.type === "player_joined" && m.role === "guest");
  console.log("2. Guest joined room");

  // 4. Guest connects WS
  let guestWs = new WsQueue(`${WS_BASE}/ws/${hostCreds.room_code}`);
  await guestWs.open;
  guestWs.send({
    type: "auth",
    room_code: hostCreds.room_code,
    player_token: guestCreds.player_token,
  });
  const guestSnap1 = await guestWs.nextWhere((m) => m.type === "room_snapshot");
  assert.equal(guestSnap1.phase, "secret_setup");

  // 5. Lock secrets (verify secrets are not leaked)
  hostWs.send({ type: "lock_secret", secret: "4271" });
  const lockH = await guestWs.nextWhere((m) => m.type === "secret_locked" && m.role === "host");
  assert.equal("secret" in lockH, false);

  guestWs.send({ type: "lock_secret", secret: "8395" });
  const startedH = await hostWs.nextWhere((m) => m.type === "game_started");
  const startedG = await guestWs.nextWhere((m) => m.type === "game_started");
  assert.equal(startedH.current_turn, "host");
  assert.equal(startedG.current_turn, "host");
  console.log("3. Both secrets locked & game started");

  // 6. Reconnect grace test for Guest
  guestWs.close();
  await hostWs.nextWhere((m) => m.type === "player_connection" && m.role === "guest" && m.connected === false);
  guestWs = new WsQueue(`${WS_BASE}/ws/${hostCreds.room_code}`);
  await guestWs.open;
  guestWs.send({
    type: "auth",
    room_code: hostCreds.room_code,
    player_token: guestCreds.player_token,
  });
  const guestReSnap = await guestWs.nextWhere((m) => m.type === "room_snapshot");
  assert.equal(guestReSnap.phase, "playing");
  assert.equal(guestReSnap.your_secret_locked, true);
  await hostWs.nextWhere((m) => m.type === "player_connection" && m.role === "guest" && m.connected === true);
  console.log("4. Guest reconnected seamlessly within grace window");

  // 7. Round-by-round guesses
  hostWs.send({ type: "submit_guess", guess: "8359" });
  const g1 = await hostWs.nextWhere((m) => m.type === "guess_result" && m.round === 1);
  assert.equal(g1.exact, 2);
  assert.equal(g1.misplaced, 2);
  assert.equal(g1.next_turn, "guest");
  await guestWs.nextWhere((m) => m.type === "guess_result" && m.round === 1);

  // Out-of-turn check
  hostWs.send({ type: "submit_guess", guess: "1234" });
  const turnErr = await hostWs.nextWhere((m) => m.type === "error");
  assert.equal(turnErr.code, "not_your_turn");

  guestWs.send({ type: "submit_guess", guess: "4721" });
  const g2 = await guestWs.nextWhere((m) => m.type === "guess_result" && m.round === 2);
  assert.equal(g2.exact, 2);
  assert.equal(g2.misplaced, 2);
  assert.equal(g2.next_turn, "host");
  await hostWs.nextWhere((m) => m.type === "guess_result" && m.round === 2);

  // Winning guess by host
  hostWs.send({ type: "submit_guess", guess: "8395" });
  const g3 = await hostWs.nextWhere((m) => m.type === "guess_result" && m.round === 3);
  assert.equal(g3.exact, 4);
  assert.equal(g3.misplaced, 0);

  const finH = await hostWs.nextWhere((m) => m.type === "game_finished");
  const finG = await guestWs.nextWhere((m) => m.type === "game_finished");
  assert.equal(finH.reason, "guessed_exact");
  assert.equal(finH.winner, "host");
  assert.equal(finH.wiped, true);
  assert.equal(finG.wiped, true);
  assert.deepEqual(finH.secrets_revealed, { host: "4271", guest: "8395" });
  console.log("5. Match finished & secrets revealed:", finH.secrets_revealed);

  // 8. Verify complete room data deletion immediately after finish
  const postJoin = await fetch(`${BASE}/rooms/${hostCreds.room_code}/join`, {
    method: "POST",
  });
  assert.equal(postJoin.status, 404);
  console.log("6. Verified post-finish room data deletion (POST /join -> 404)");

  // 9. Verify Easy and Medium per-digit color hints (including duplicate digits)
  await verifyDifficultyHints("easy", "1123", "1211", ["exact", "misplaced", "misplaced", "absent"]);
  await verifyDifficultyHints("medium", "1123", "1211", ["exact", "absent", "absent", "absent"]);
  console.log("7. Verified Easy (Facile) and Medium per-digit hints");
}

async function verifyDifficultyHints(difficulty, secret, guess, expectedHints) {
  const rules = {
    digit_count: 4,
    allow_duplicates: true,
    allow_leading_zero: true,
    feedback_style: "exact_and_misplaced",
    turn_timer_secs: null,
    difficulty,
  };
  const cRes = await fetch(`${BASE}/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rules }),
  });
  assert.equal(cRes.status, 201);
  const h = await cRes.json();

  const jRes = await fetch(`${BASE}/rooms/${h.room_code}/join`, { method: "POST" });
  assert.equal(jRes.status, 200);
  const g = await jRes.json();

  const hWs = new WsQueue(`${WS_BASE}/ws/${h.room_code}`);
  const gWs = new WsQueue(`${WS_BASE}/ws/${h.room_code}`);
  await Promise.all([hWs.open, gWs.open]);
  hWs.send({ type: "auth", room_code: h.room_code, player_token: h.player_token });
  gWs.send({ type: "auth", room_code: g.room_code, player_token: g.player_token });
  await hWs.nextWhere((m) => m.type === "room_snapshot");
  await gWs.nextWhere((m) => m.type === "room_snapshot");

  hWs.send({ type: "lock_secret", secret: "9876" });
  gWs.send({ type: "lock_secret", secret });
  await hWs.nextWhere((m) => m.type === "game_started");

  hWs.send({ type: "submit_guess", guess });
  const res = await hWs.nextWhere((m) => m.type === "guess_result");
  assert.deepEqual(res.digit_hints, expectedHints);

  hWs.send({ type: "forfeit" });
  await hWs.nextWhere((m) => m.type === "game_finished");
  hWs.close();
  gWs.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
