import type { IncomingMessage, Server as HttpServer } from "node:http";
import { isIP } from "node:net";
import type { AuctionDto, BidDto, WsAuctionMessage, WsPresenceMessage } from "@lances/shared";
import { WebSocket, WebSocketServer } from "ws";
import { config } from "../config.js";

interface ClientSubscription {
  ws: WebSocket;
  ip: string;
  alive: boolean;
  subAll: boolean;
  auctionIds: Set<string>;
  msgWindowStart: number;
  msgCount: number;
}

/** Mensagens do cliente são só "ping" e {"sub": ...}: 4 KiB sobra. */
const MAX_PAYLOAD_BYTES = 4 * 1024;
const MAX_SUBSCRIPTIONS = 50;
const MAX_CONNECTIONS = 10_000;
const MAX_CONNECTIONS_PER_IP = 30;
const HEARTBEAT_MS = 30_000;
/**
 * Cada troca de inscrição avisa todos que olham as mesmas disputas: sem limite, um cliente
 * poderia multiplicar o tráfego do servidor. O site manda um ping a cada 25s e troca de
 * disputa poucas vezes; 20 mensagens em 10s já é muito acima do uso normal.
 */
const MSG_WINDOW_MS = 10_000;
const MAX_MSGS_PER_WINDOW = 20;
const AUTO_ACCOUNT_TTL_MS = 10 * 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isLoopback(ip: string): boolean {
  return ip === "::1" || ip.startsWith("127.") || ip.startsWith("::ffff:127.");
}

/**
 * IP para o limite de conexões. Só lê X-Forwarded-For quando a conexão vem de um
 * proxy local (Next/Caddy na mesma máquina) e TRUST_PROXY está ligado; anda da
 * direita para a esquerda pulando os proxies locais (mesmo critério do Express).
 */
function resolveIp(req: IncomingMessage): string {
  const socketIp = req.socket.remoteAddress || "unknown";
  if (config.trustProxy === false || !isLoopback(socketIp)) return socketIp;
  const xff = req.headers["x-forwarded-for"];
  const chain = (Array.isArray(xff) ? xff.join(",") : xff || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => isIP(s) !== 0);
  for (let i = chain.length - 1; i >= 0; i--) {
    if (!isLoopback(chain[i])) return chain[i];
  }
  return socketIp;
}

class WsHub {
  private wss: WebSocketServer | null = null;
  private clients = new Set<ClientSubscription>();
  private perIp = new Map<string, number>();
  private activeAccounts = new Map<string, Map<string, number>>();
  private heartbeat: NodeJS.Timeout | null = null;

  attach(server: HttpServer) {
    this.wss = new WebSocketServer({
      server,
      path: "/ws",
      maxPayload: MAX_PAYLOAD_BYTES,
      // Em produção só aceita conexões abertas pelo próprio site (bloqueia scripts e
      // páginas de terceiros que tentam ler as disputas em massa pelo WebSocket).
      verifyClient: ({ origin }: { origin?: string }) =>
        !config.isProduction || (typeof origin === "string" && config.allowedOrigins.includes(origin)),
    });

    this.wss.on("connection", (ws, req) => {
      const ip = resolveIp(req);
      const ipCount = this.perIp.get(ip) || 0;
      if (this.clients.size >= MAX_CONNECTIONS || ipCount >= MAX_CONNECTIONS_PER_IP) {
        ws.close(1013, "Muitas conexões");
        return;
      }
      this.perIp.set(ip, ipCount + 1);

      const client: ClientSubscription = {
        ws,
        ip,
        alive: true,
        subAll: false,
        auctionIds: new Set(),
        msgWindowStart: Date.now(),
        msgCount: 0,
      };
      this.clients.add(client);

      ws.on("pong", () => {
        client.alive = true;
      });

      ws.on("message", (raw, isBinary) => {
        client.alive = true;
        const now = Date.now();
        if (now - client.msgWindowStart > MSG_WINDOW_MS) {
          client.msgWindowStart = now;
          client.msgCount = 0;
        }
        client.msgCount += 1;
        if (client.msgCount > MAX_MSGS_PER_WINDOW) {
          ws.close(1008, "Muitas mensagens");
          return;
        }
        if (isBinary) return;
        const text = raw.toString().trim();
        if (text === "ping") {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send("pong");
          }
          return;
        }
        try {
          const msg = JSON.parse(text) as { sub?: unknown };
          const wasSubAll = client.subAll;
          const prevIds = new Set(client.auctionIds);

          if (msg.sub === "all") {
            client.subAll = true;
            client.auctionIds.clear();
          } else if (Array.isArray(msg.sub)) {
            client.subAll = false;
            client.auctionIds = new Set(
              msg.sub
                .filter((id): id is string => typeof id === "string" && UUID_RE.test(id))
                .slice(0, MAX_SUBSCRIPTIONS)
            );
          } else {
            return;
          }

          if (wasSubAll !== client.subAll) {
            const rooms = this.getSubscribedRoomIds();
            for (const id of prevIds) rooms.add(id);
            for (const id of client.auctionIds) rooms.add(id);
            for (const id of rooms) this.broadcastRoomPresence(id);
          } else if (!client.subAll) {
            const changed = new Set<string>();
            for (const id of prevIds) {
              if (!client.auctionIds.has(id)) changed.add(id);
            }
            for (const id of client.auctionIds) {
              if (!prevIds.has(id)) changed.add(id);
            }
            for (const id of changed) this.broadcastRoomPresence(id);
          }
        } catch {
          // ignore malformed messages
        }
      });

      const cleanup = () => {
        if (!this.clients.delete(client)) return;
        const left = (this.perIp.get(ip) || 1) - 1;
        if (left <= 0) this.perIp.delete(ip);
        else this.perIp.set(ip, left);

        const rooms = client.subAll ? this.getSubscribedRoomIds() : client.auctionIds;
        for (const id of rooms) this.broadcastRoomPresence(id);
      };
      ws.on("close", cleanup);
      ws.on("error", cleanup);
    });

    // Derruba conexões mortas (sem resposta ao ping) para não acumular memória.
    this.heartbeat = setInterval(() => {
      for (const client of this.clients) {
        if (!client.alive) {
          client.ws.terminate();
          continue;
        }
        client.alive = false;
        try {
          client.ws.ping();
        } catch {
          client.ws.terminate();
        }
      }
    }, HEARTBEAT_MS);
    this.wss.on("close", () => {
      if (this.heartbeat) clearInterval(this.heartbeat);
    });

    console.log("[ws] WebSocket hub listening on /ws");
  }

  recordActiveAccount(auctionId: string, accountKey: string): void {
    const now = Date.now();
    let room = this.activeAccounts.get(auctionId);
    if (!room) {
      room = new Map();
      this.activeAccounts.set(auctionId, room);
    }
    for (const [k, ts] of room) {
      if (now - ts > AUTO_ACCOUNT_TTL_MS) room.delete(k);
    }
    room.set(accountKey, now);
  }

  clearActiveAccounts(auctionId: string): void {
    this.activeAccounts.delete(auctionId);
  }

  private countActiveAccounts(auctionId: string): number {
    const room = this.activeAccounts.get(auctionId);
    if (!room) return 0;
    const now = Date.now();
    for (const [k, ts] of room) {
      if (now - ts > AUTO_ACCOUNT_TTL_MS) room.delete(k);
    }
    if (room.size === 0) {
      this.activeAccounts.delete(auctionId);
      return 0;
    }
    return room.size;
  }

  getAuctionSocketCount(auctionId: string): number {
    let count = 0;
    for (const client of this.clients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.subAll || client.auctionIds.has(auctionId)) {
        count += 1;
      }
    }
    return count;
  }

  getAuctionViewerCount(auctionId: string): number {
    return this.getAuctionSocketCount(auctionId) + this.countActiveAccounts(auctionId);
  }

  private getSubscribedRoomIds(): Set<string> {
    const rooms = new Set<string>();
    for (const client of this.clients) {
      if (client.ws.readyState !== WebSocket.OPEN || client.subAll) continue;
      for (const id of client.auctionIds) rooms.add(id);
    }
    return rooms;
  }

  private broadcastRoomPresence(auctionId: string) {
    const payload: WsPresenceMessage = {
      type: "presence",
      auctionId,
      viewersCount: this.getAuctionViewerCount(auctionId),
    };
    const serialized = JSON.stringify(payload);
    for (const client of this.clients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.auctionIds.has(auctionId)) {
        client.ws.send(serialized);
      }
    }
  }

  broadcastAuctionUpdate(auction: AuctionDto, bid?: BidDto) {
    const payload: WsAuctionMessage = {
      type: "auction",
      serverTime: new Date().toISOString(),
      auction,
      viewersCount: this.getAuctionViewerCount(auction.id),
      ...(bid ? { bid } : {}),
    };
    const serialized = JSON.stringify(payload);

    for (const client of this.clients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.subAll || client.auctionIds.has(auction.id)) {
        client.ws.send(serialized);
      }
    }
  }

  getPresenceStats(): { online: number; onAuction: number } {
    let online = 0;
    let onAuction = 0;
    for (const client of this.clients) {
      if (client.ws.readyState === WebSocket.OPEN) {
        online += 1;
        if (!client.subAll && client.auctionIds.size > 0) {
          onAuction += 1;
        }
      }
    }
    return { online, onAuction };
  }
}

export const wsHub = new WsHub();
