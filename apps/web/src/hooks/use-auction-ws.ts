"use client";

import type { WsAuctionMessage, WsPresenceMessage } from "@lances/shared";
import { useEffect, useRef, useState } from "react";

interface UseAuctionWsOptions {
  sub: "all" | string[];
  onMessage: (msg: WsAuctionMessage) => void;
  onPresence?: (msg: WsPresenceMessage) => void;
  onReconnect?: () => void;
}

export function useAuctionWs({ sub, onMessage, onPresence, onReconnect }: UseAuctionWsOptions) {
  const [connected, setConnected] = useState(false);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const onMessageRef = useRef(onMessage);
  const onPresenceRef = useRef(onPresence);
  const onReconnectRef = useRef(onReconnect);
  onMessageRef.current = onMessage;
  onPresenceRef.current = onPresence;
  onReconnectRef.current = onReconnect;

  const subKey = sub === "all" ? "all" : sub.join(",");

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (subKey === "") return;

    let closed = false;
    let ws: WebSocket | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let hasConnectedOnce = false;

    const getWsUrl = () => {
      if (process.env.NEXT_PUBLIC_WS_URL) return process.env.NEXT_PUBLIC_WS_URL;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      if (window.location.port === "3000") {
        return `${protocol}//${window.location.hostname}:4000/ws`;
      }
      return `${protocol}//${window.location.host}/ws`;
    };

    const connect = () => {
      if (closed) return;
      ws = new WebSocket(getWsUrl());

      ws.onopen = () => {
        if (closed) return;
        setConnected(true);
        attempt = 0;
        const payload =
          subKey === "all" ? { sub: "all" } : { sub: subKey.split(",") };
        ws?.send(JSON.stringify(payload));

        if (hasConnectedOnce && onReconnectRef.current) {
          onReconnectRef.current();
        }
        hasConnectedOnce = true;

        pingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send("ping");
          }
        }, 20000);
      };

      ws.onmessage = (event) => {
        if (event.data === "pong") return;
        try {
          const msg = JSON.parse(String(event.data)) as WsAuctionMessage | WsPresenceMessage;
          if (msg.type === "auction") {
            if (msg.serverTime) {
              setClockOffsetMs(Date.parse(msg.serverTime) - Date.now());
            }
            onMessageRef.current(msg);
          } else if (msg.type === "presence") {
            onPresenceRef.current?.(msg);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        setConnected(false);
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (closed) return;
        const delay = Math.min(1000 * 2 ** attempt, 10000);
        attempt += 1;
        reconnectTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();

    return () => {
      closed = true;
      if (pingTimer) clearInterval(pingTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [subKey]);

  return { connected, clockOffsetMs };
}
