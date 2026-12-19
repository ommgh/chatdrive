import { DurableObject } from "cloudflare:workers";

// One instance per user (idFromName(userId)). Holds that user's open device WebSockets and
// pokes them when their data changes, so they pull. Uses the WebSocket Hibernation API: idle
// connections cost nothing, and "ping" is answered by the runtime without waking the object.
// Sends no row data; devices always pull over HTTP.
//
// The Worker authenticates the upgrade (GET /v1/sync/ws) before forwarding it here.
const PROTOCOL = "chatdrive";

export class UserSync extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered while hibernating; doesn't wake the object or bill duration.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    const headers = new Headers();
    const offered = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((p) => p.trim());
    // Echo only "chatdrive", never the token that follows it.
    if (offered.includes(PROTOCOL)) headers.set("Sec-WebSocket-Protocol", PROTOCOL);
    return new Response(null, { status: 101, webSocket: pair[0], headers });
  }

  /** RPC, called by the Worker after a push or a server-side job commits. */
  async poke(version: number): Promise<void> {
    const message = JSON.stringify({ type: "poke", version });
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(message);
      } catch {
        // Socket already closing; the device pulls when it reconnects.
      }
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // "ping" never gets here (auto-response). Anything else from a device is ignored.
    if (message === "ping") ws.send("pong");
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    // Complete the closing handshake. 1005/1006 are reserved and can't be sent; the socket may
    // also already be closed (the runtime can auto-reply to close frames), so ignore errors.
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      // already closed
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "error");
    } catch {
      // already closed
    }
  }
}
