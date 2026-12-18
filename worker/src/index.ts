import { GameRoom } from "./room-do";
import { validateRules, type GameRules } from "./rules";

export { GameRoom };

export interface Env {
  GAME_ROOMS: DurableObjectNamespace;
}

const ROOM_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

function generateRoomCode(length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let code = "";
  for (let i = 0; i < length; i++) {
    code += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return code;
}

function corsHeaders(): HeadersInit {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
  };
}

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(corsHeaders())) {
    headers.set(k, v);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);

    // POST /rooms -> create room and return host token
    if (request.method === "POST" && url.pathname === "/rooms") {
      let body: { rules?: GameRules };
      try {
        body = (await request.json()) as { rules?: GameRules };
      } catch {
        return withCors(Response.json({ message: "Invalid JSON" }, { status: 400 }));
      }
      if (!body.rules) {
        return withCors(Response.json({ message: "Missing rules" }, { status: 400 }));
      }
      const err = validateRules(body.rules);
      if (err) {
        return withCors(Response.json({ message: err }, { status: 400 }));
      }

      const roomCode = generateRoomCode(6);
      const hostToken = crypto.randomUUID().replace(/-/g, "");
      const id = env.GAME_ROOMS.idFromName(roomCode);
      const stub = env.GAME_ROOMS.get(id);

      const initRes = await stub.fetch("https://room/init", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          room_code: roomCode,
          rules: body.rules,
          host_token: hostToken,
        }),
      });
      if (!initRes.ok) {
        return withCors(initRes);
      }

      return withCors(
        Response.json(
          {
            room_code: roomCode,
            player_token: hostToken,
            role: "host",
            rules: body.rules,
          },
          { status: 201 }
        )
      );
    }

    // POST /rooms/:code/join -> join existing room and return guest token
    const joinMatch = url.pathname.match(/^\/rooms\/([A-Z0-9]{6})\/join$/i);
    if (request.method === "POST" && joinMatch) {
      const roomCode = joinMatch[1].toUpperCase();
      const id = env.GAME_ROOMS.idFromName(roomCode);
      const stub = env.GAME_ROOMS.get(id);
      const joinRes = await stub.fetch("https://room/join", { method: "POST" });
      return withCors(joinRes);
    }

    // GET /ws/:code -> upgrade to WebSocket inside Durable Object
    const wsMatch = url.pathname.match(/^\/ws\/([A-Z0-9]{6})$/i);
    if (wsMatch && request.headers.get("Upgrade") === "websocket") {
      const roomCode = wsMatch[1].toUpperCase();
      const id = env.GAME_ROOMS.idFromName(roomCode);
      const stub = env.GAME_ROOMS.get(id);
      return stub.fetch(request);
    }

    return withCors(Response.json({ message: "Not found" }, { status: 404 }));
  },
};
