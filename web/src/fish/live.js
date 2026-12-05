import { RELAY } from '../config.js';

/**
 * The page's connection to the relay (relay/ in this repository, a Cloudflare Worker). Through it the host on the
 * owner's computer (host/room-host.mjs) tells every page what she does; the page sends its viewer's clicks back.
 * The page never talks to the host's computer itself, only to the relay.
 *
 * The relay's address: config.js RELAY; in the dev server also ?relay=ws://127.0.0.1:8787 (wrangler dev). None: no
 * connection, she lives on her own in this page.
 *
 * `onMessage(m)`: every message from the relay; `onDown()`: the connection is gone (it is retried, 1 s ... 30 s apart).
 */
export function relayUrl() {
  const q = import.meta.env.DEV && new URLSearchParams(location.search).get('relay');
  const base = q || RELAY;
  return base ? `${base.replace(/\/+$/, '')}/viewer` : null;
}

export function connectLive(url, { onMessage, onDown }) {
  let ws = null, retry = 1000, ping = null;
  function open() {
    ws = new WebSocket(url);
    ws.onopen = () => {
      retry = 1000;
      ping = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send('ping'); }, 25000);   // the relay answers without waking up
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string' || e.data === 'pong') return;
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      onMessage(m);
    };
    ws.onclose = () => {
      clearInterval(ping);
      onDown();
      setTimeout(open, retry);
      retry = Math.min(retry * 2, 30000);
    };
  }
  open();
  return {
    /** A click for the host; false if the relay isn't connected. */
    send(ev) {
      if (ws?.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(ev));
      return true;
    },
  };
}
