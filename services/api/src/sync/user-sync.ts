import { DurableObject } from "cloudflare:workers";

// One instance per user (idFromName(userId)). Holds that user's open device WebSockets and
// pokes them when their data changes, so they pull. Uses the WebSocket Hibernation API:
// idle connections cost nothing. Sends no row data; devices always pull over HTTP.
export class UserSync extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  /** Called by the Worker after a push or server-side job commits. */
  async poke(version: number): Promise<void> {
    const message = JSON.stringify({ type: "poke", version });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(message);
      } catch {
        // Socket already closing; the device pulls when it reconnects.
      }
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === "ping") ws.send("pong");
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    ws.close(code, "closing");
  }
}
