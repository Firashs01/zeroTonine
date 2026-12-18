import { invoke } from "@tauri-apps/api/core";
import type {
  ClientMessage,
  GameRules,
  RoomSessionCredentials,
  ServerMessage,
} from "./types";

// Configured via `client/.env` (gitignored); see `client/.env.example`.
// Falls back to the local wrangler dev server so no environment-specific
// URL is hardcoded in source.
const DEFAULT_API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env
    ?.VITE_API_BASE_URL ?? "http://127.0.0.1:8787";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

export async function validateNumberWithCore(
  input: string,
  rules: GameRules
): Promise<string | null> {
  if (isTauriRuntime()) {
    try {
      await invoke("validate_number_cmd", { input, rules });
      return null;
    } catch (err) {
      return String(err);
    }
  }

  if (input.length !== rules.digit_count) {
    return `Enter ${rules.digit_count} digits`;
  }
  if (!/^\d+$/.test(input)) {
    return "Digits 0-9 only";
  }
  if (!rules.allow_leading_zero && input[0] === "0") {
    return "Leading zero is disallowed";
  }
  if (!rules.allow_duplicates && new Set(input).size !== input.length) {
    return "Duplicate digits are disallowed";
  }
  return null;
}

export async function createRoom(
  rules: GameRules,
  apiBase = DEFAULT_API_BASE
): Promise<RoomSessionCredentials> {
  const res = await fetch(`${apiBase}/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rules }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message ?? `Failed to create room (${res.status})`);
  }
  return res.json();
}

export async function joinRoom(
  roomCode: string,
  apiBase = DEFAULT_API_BASE
): Promise<RoomSessionCredentials> {
  const normalized = roomCode.trim().toUpperCase();
  const res = await fetch(`${apiBase}/rooms/${encodeURIComponent(normalized)}/join`, {
    method: "POST",
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message ?? `Failed to join room (${res.status})`);
  }
  return res.json();
}

export class RoomSocketClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private closedIntentionally = false;

  constructor(
    private readonly roomCode: string,
    private readonly playerToken: string,
    private readonly onMessage: (msg: ServerMessage) => void,
    private readonly onStatusChange: (connected: boolean) => void,
    private readonly apiBase = DEFAULT_API_BASE
  ) {}

  connect(): void {
    this.closedIntentionally = false;
    this.openSocket();
  }

  private openSocket(): void {
    const wsBase = this.apiBase
      .replace(/^https:\/\//, "wss://")
      .replace(/^http:\/\//, "ws://");
    const url = `${wsBase}/ws/${encodeURIComponent(this.roomCode)}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.onStatusChange(true);
      this.send({
        type: "auth",
        room_code: this.roomCode,
        player_token: this.playerToken,
      });
      this.startHeartbeat();
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as ServerMessage;
        this.onMessage(msg);
      } catch {
        // Ignore malformed frames
      }
    };

    ws.onclose = () => {
      this.stopHeartbeat();
      this.onStatusChange(false);
      if (!this.closedIntentionally) {
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), 1500);
      }
    };
  }

  send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  close(): void {
    this.closedIntentionally = true;
    this.stopHeartbeat();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close(1000, "client_exit");
      this.ws = null;
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = window.setInterval(() => {
      this.send({ type: "ping" });
    }, 15000);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}
