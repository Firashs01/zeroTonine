import { scoreGuess, validateNumber, validateRules, type DigitHint, type GameRules } from "./rules";

/**
 * GameRoom — one SQLite-backed Durable Object per room_code.
 * WebSocket Hibernation: sockets are accepted via state.acceptWebSocket()
 * and handled in webSocketMessage/webSocketClose/webSocketError, so the DO
 * can hibernate (zero compute) between turns. Per-socket auth lives in the
 * attachment (serializeAttachment); room state lives in SQLite (storage.sql)
 * and survives hibernation/eviction. On finish: final broadcast + close all
 * sockets + deleteAlarm() + storage.sql drop / deleteAll() — nothing persists.
 */
type PlayerRole = "host" | "guest";
type RoomPhase = "waiting_for_guest" | "secret_setup" | "playing" | "finished";
type GameFinishReason = "guessed_exact" | "forfeit" | "disconnect_timeout" | "turn_timeout" | "room_expired";
interface PlayerSlot { role: PlayerRole; token: string; secret: string | null; connected: boolean; disconnectedAtMs: number | null; }
interface GuessRecord { round: number; by: PlayerRole; guess: string; exact: number; misplaced: number | null; digit_hints: DigitHint[] | null; }
interface RoomState {
  roomCode: string; rules: GameRules; phase: RoomPhase;
  host: PlayerSlot; guest: PlayerSlot | null;
  currentTurn: PlayerRole | null; turnDeadlineMs: number | null;
  history: GuessRecord[]; idleDeadlineMs: number;
}
type ClientMessage =
  | { type: "auth"; room_code: string; player_token: string }
  | { type: "lock_secret"; secret: string }
  | { type: "submit_guess"; guess: string }
  | { type: "forfeit" } | { type: "ping" };
interface Attachment { role: PlayerRole | null; }

const ROOM_TTL_MS = 30 * 60 * 1000;        // alarm set on creation; sliding on activity
const RECONNECT_GRACE_MS = 45 * 1000;

export class GameRoom implements DurableObject {
  private sql: SqlStorage;

  constructor(private readonly state: DurableObjectState) {
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS room_state (id INTEGER PRIMARY KEY CHECK (id=1), json TEXT NOT NULL)`);
  }

  // ---- SQLite persistence (single-row JSON; secrets/history only while live) ----
  private loadRoom(): RoomState | null {
    const r = this.sql.exec("SELECT json FROM room_state WHERE id = 1").toArray();
    return r.length ? (JSON.parse(r[0].json as string) as RoomState) : null;
  }
  private async saveRoom(room: RoomState): Promise<void> {
    this.sql.exec("INSERT INTO room_state(id, json) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json", JSON.stringify(room));
    await this.scheduleNextAlarm(room);
  }
  private async scheduleNextAlarm(room: RoomState): Promise<void> {
    const c = [room.idleDeadlineMs];
    if (room.turnDeadlineMs !== null) c.push(room.turnDeadlineMs);
    if (room.host.disconnectedAtMs !== null) c.push(room.host.disconnectedAtMs + RECONNECT_GRACE_MS);
    if (room.guest?.disconnectedAtMs != null) c.push(room.guest.disconnectedAtMs + RECONNECT_GRACE_MS);
    await this.state.storage.setAlarm(Math.min(...c));
  }

  // ---- Hibernation socket helpers ----
  private socketsFor(role: PlayerRole): WebSocket[] {
    return this.state.getWebSockets().filter(ws => ws.deserializeAttachment()?.role === role);
  }
  private sendTo(role: PlayerRole, payload: unknown) {
    const raw = JSON.stringify(payload);
    for (const ws of this.socketsFor(role)) if (ws.readyState === WebSocket.OPEN) ws.send(raw);
  }
  private broadcast(payload: unknown) {
    const raw = JSON.stringify(payload);
    for (const ws of this.state.getWebSockets()) if (ws.readyState === WebSocket.OPEN) ws.send(raw);
  }
  private slot(room: RoomState, role: PlayerRole): PlayerSlot | null { return role === "host" ? room.host : room.guest; }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/init") {
      if (this.loadRoom()) return Response.json({ message: "Room already exists" }, { status: 409 });
      const body = (await request.json()) as { room_code: string; rules: GameRules; host_token: string };
      const ruleErr = validateRules(body.rules);
      if (ruleErr) return Response.json({ message: ruleErr }, { status: 400 });
      const rulesWithDefault: GameRules = {
        ...body.rules,
        difficulty: body.rules.difficulty ?? "difficult",
      };
      const room: RoomState = {
        roomCode: body.room_code, rules: rulesWithDefault, phase: "waiting_for_guest",
        host: { role: "host", token: body.host_token, secret: null, connected: false, disconnectedAtMs: null },
        guest: null, currentTurn: null, turnDeadlineMs: null, history: [],
        idleDeadlineMs: Date.now() + ROOM_TTL_MS, // 30-min cleanup alarm armed on creation
      };
      await this.saveRoom(room);
      return Response.json({ ok: true });
    }

    if (request.method === "POST" && url.pathname === "/join") {
      const room = this.loadRoom();
      if (!room) return Response.json({ message: "Room not found or already closed" }, { status: 404 });
      if (room.guest) return Response.json({ message: "Room is full" }, { status: 409 });
      const guestToken = crypto.randomUUID().replace(/-/g, "");
      room.guest = { role: "guest", token: guestToken, secret: null, connected: false, disconnectedAtMs: null };
      room.phase = "secret_setup"; room.idleDeadlineMs = Date.now() + ROOM_TTL_MS;
      await this.saveRoom(room);
      this.sendTo("host", { type: "player_joined", role: "guest", connected: false });
      return Response.json({ room_code: room.roomCode, player_token: guestToken, role: "guest", rules: room.rules });
    }

    if (request.headers.get("Upgrade") === "websocket") {
      if (!this.loadRoom()) return new Response("Room not found", { status: 404 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.state.acceptWebSocket(server);              // hibernation-capable accept
      server.serializeAttachment({ role: null } satisfies Attachment);
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response("Not found", { status: 404 });
  }

  // ---- Hibernation handlers (invoked on wake; no listeners held in memory) ----
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    let msg: ClientMessage;
    try { msg = JSON.parse(String(message)) as ClientMessage; }
    catch { ws.send(JSON.stringify({ type: "error", code: "bad_payload", message: "Invalid message payload" })); return; }
    if (msg.type === "ping") { ws.send(JSON.stringify({ type: "pong" })); return; }
    if (msg.type === "auth") { await this.handleAuth(ws, msg.room_code, msg.player_token); return; }
    const role = (ws.deserializeAttachment() as Attachment | null)?.role;
    if (!role) { ws.send(JSON.stringify({ type: "error", code: "unauthenticated", message: "Authenticate first" })); return; }
    await this.handleAuthenticatedMessage(role, ws, msg);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const role = (ws.deserializeAttachment() as Attachment | null)?.role;
    ws.serializeAttachment({ role: null } satisfies Attachment);
    if (role) await this.handleDisconnect(role);
  }
  async webSocketError(ws: WebSocket): Promise<void> { await this.webSocketClose(ws); }

  private async handleAuth(ws: WebSocket, roomCode: string, token: string): Promise<void> {
    const room = this.loadRoom();
    if (!room || room.roomCode !== roomCode) { ws.send(JSON.stringify({ type: "error", code: "not_found", message: "Room not found" })); ws.close(1008, "room_not_found"); return; }
    let role: PlayerRole | null = null;
    if (room.host.token === token) role = "host"; else if (room.guest?.token === token) role = "guest";
    if (!role) { ws.send(JSON.stringify({ type: "error", code: "unauthorized", message: "Invalid player token" })); ws.close(1008, "unauthorized"); return; }
    for (const prev of this.socketsFor(role)) if (prev !== ws) { try { prev.close(1000, "replaced_by_reconnect"); } catch {} }
    ws.serializeAttachment({ role } satisfies Attachment);
    const s = this.slot(room, role)!;
    s.connected = true; s.disconnectedAtMs = null; room.idleDeadlineMs = Date.now() + ROOM_TTL_MS;
    await this.saveRoom(room);
    this.sendSnapshot(role, ws, room);
    this.sendTo(role === "host" ? "guest" : "host", { type: "player_connection", role, connected: true });
  }

  private sendSnapshot(role: PlayerRole, ws: WebSocket, room: RoomState): void {
    const players: { role: PlayerRole; connected: boolean; secret_locked: boolean }[] = [{ role: "host", connected: room.host.connected, secret_locked: room.host.secret !== null }];
    if (room.guest) players.push({ role: "guest" as const, connected: room.guest.connected, secret_locked: room.guest.secret !== null });
    ws.send(JSON.stringify({
      type: "room_snapshot", room_code: room.roomCode, you_are: role, phase: room.phase, rules: room.rules,
      players, current_turn: room.currentTurn, turn_deadline_ms: room.turnDeadlineMs, history: room.history,
      your_secret_locked: this.slot(room, role)!.secret !== null, // opponent secret never included
    }));
  }

  private err(ws: WebSocket, code: string, message: string) { ws.send(JSON.stringify({ type: "error", code, message })); }

  private async handleAuthenticatedMessage(role: PlayerRole, ws: WebSocket, msg: Exclude<ClientMessage, { type: "auth" | "ping" }>): Promise<void> {
    const room = this.loadRoom(); if (!room) return;
    if (msg.type === "forfeit") { await this.finishAndWipe(room, "forfeit", role === "host" ? "guest" : "host"); return; }

    if (msg.type === "lock_secret") {
      if (room.phase !== "secret_setup" && room.phase !== "waiting_for_guest") return this.err(ws, "bad_phase", "Secrets already locked");
      const e = validateNumber(msg.secret, room.rules); if (e) return this.err(ws, "invalid_secret", e);
      const s = this.slot(room, role); if (!s) return;
      s.secret = msg.secret; room.idleDeadlineMs = Date.now() + ROOM_TTL_MS;
      this.broadcast({ type: "secret_locked", role });
      if (room.host.secret !== null && room.guest?.secret !== null) {
        room.phase = "playing"; room.currentTurn = "host";
        room.turnDeadlineMs = room.rules.turn_timer_secs ? Date.now() + room.rules.turn_timer_secs * 1000 : null;
        await this.saveRoom(room);
        this.broadcast({ type: "game_started", current_turn: room.currentTurn, turn_deadline_ms: room.turnDeadlineMs });
      } else await this.saveRoom(room);
      return;
    }

    if (msg.type === "submit_guess") {
      if (room.phase !== "playing") return this.err(ws, "not_playing", "Match is not active");
      if (room.currentTurn !== role) return this.err(ws, "not_your_turn", "Wait for your turn");
      const e = validateNumber(msg.guess, room.rules); if (e) return this.err(ws, "invalid_guess", e);
      const opponent = this.slot(room, role === "host" ? "guest" : "host");
      if (!opponent?.secret) return;
      const fb = scoreGuess(opponent.secret, msg.guess, room.rules);
      const round = room.history.length + 1;
      const nextTurn: PlayerRole = role === "host" ? "guest" : "host";
      const nextDeadline = room.rules.turn_timer_secs ? Date.now() + room.rules.turn_timer_secs * 1000 : null;
      room.history.push({ round, by: role, guess: msg.guess, exact: fb.exact, misplaced: fb.misplaced, digit_hints: fb.digit_hints });
      room.currentTurn = nextTurn; room.turnDeadlineMs = nextDeadline; room.idleDeadlineMs = Date.now() + ROOM_TTL_MS;
      this.broadcast({ type: "guess_result", round, by: role, guess: msg.guess, exact: fb.exact, misplaced: fb.misplaced, digit_hints: fb.digit_hints, next_turn: nextTurn, turn_deadline_ms: nextDeadline });
      if (fb.exact === room.rules.digit_count) await this.finishAndWipe(room, "guessed_exact", role);
      else await this.saveRoom(room);
    }
  }

  private async handleDisconnect(role: PlayerRole): Promise<void> {
    const room = this.loadRoom(); if (!room || room.phase === "finished") return;
    const s = this.slot(room, role); if (!s) return;
    s.connected = false; s.disconnectedAtMs = Date.now();
    await this.saveRoom(room);
    this.sendTo(role === "host" ? "guest" : "host", { type: "player_connection", role, connected: false });
  }

  async alarm(): Promise<void> {
    const room = this.loadRoom(); if (!room) return;
    const now = Date.now();
    if (room.phase === "playing" && room.turnDeadlineMs !== null && now >= room.turnDeadlineMs)
      return void (await this.finishAndWipe(room, "turn_timeout", room.currentTurn === "host" ? "guest" : "host"));
    for (const role of ["host", "guest"] as PlayerRole[]) {
      const s = this.slot(room, role);
      if ((room.phase === "secret_setup" || room.phase === "playing") && s?.disconnectedAtMs !== null && s?.disconnectedAtMs !== undefined && now >= s.disconnectedAtMs + RECONNECT_GRACE_MS)
        return void (await this.finishAndWipe(room, "disconnect_timeout", role === "host" ? (room.guest ? "guest" : null) : "host"));
    }
    if (now >= room.idleDeadlineMs) return void (await this.finishAndWipe(room, "room_expired", null));
    await this.scheduleNextAlarm(room);
  }

  private async finishAndWipe(room: RoomState, reason: GameFinishReason, winner: PlayerRole | null): Promise<void> {
    this.broadcast({ type: "game_finished", reason, winner, secrets_revealed: { host: room.host.secret, guest: room.guest?.secret ?? null }, wiped: true });
    for (const ws of this.state.getWebSockets()) { try { ws.close(1000, "game_finished"); } catch {} }
    await this.state.storage.deleteAlarm();
    this.sql.exec("DROP TABLE IF EXISTS room_state");
    await this.state.storage.deleteAll();   // SQLite rows + any KV keys: nothing remains
    this.sql.exec(`CREATE TABLE IF NOT EXISTS room_state (id INTEGER PRIMARY KEY CHECK (id=1), json TEXT NOT NULL)`);
  }
}
