/* Broadside relay: a tiny dependency-free MQTT 3.1.1 client over WebSocket.
 * Two players who share a room code meet on a topic on free public brokers.
 * Every available broker is used at once and duplicates are dropped, so one
 * broker being down does not split the room. */

const BROKERS = [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://broker.emqx.io:8084/mqtt',
];
const PREFIX = 'broadside-live/v1/';
const te = new TextEncoder(), td = new TextDecoder();

export function makeCode(){
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
  let s = ''; for (let i = 0; i < 4; i++) s += A[Math.floor(Math.random() * A.length)];
  return s;
}
export const cleanCode = s => String(s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

const rid = () => Math.random().toString(36).slice(2, 12);
function cat(...parts){
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts){ out.set(p, o); o += p.length; }
  return out;
}
function remLen(n){ const o = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 128; o.push(b); } while (n); return new Uint8Array(o); }
function str(s){ const b = te.encode(s); return cat(new Uint8Array([b.length >> 8, b.length & 255]), b); }
const packet = (hdr, body) => cat(new Uint8Array([hdr]), remLen(body.length), body);

function mqtt(url, topic, onText, onState){
  let ws, open = false, dead = false, ping, retry, buf = new Uint8Array(0);
  function connect(){
    if (dead) return;
    try { ws = new WebSocket(url, ['mqtt']); } catch (e) { retry = setTimeout(connect, 4000); return; }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(packet(0x10, cat(str('MQTT'), new Uint8Array([4, 2, 0, 60]), str('bs_' + rid()))));
    ws.onmessage = ev => { buf = cat(buf, new Uint8Array(ev.data)); parse(); };
    ws.onclose = () => { const was = open; open = false; clearInterval(ping); if (was) onState(); if (!dead) retry = setTimeout(connect, 2500); };
    ws.onerror = () => { try { ws.close(); } catch (e) {} };
  }
  function parse(){
    for (;;){
      if (buf.length < 2) return;
      let len = 0, mult = 1, p = 1, b;
      do { if (p >= buf.length) return; b = buf[p++]; len += (b & 127) * mult; mult *= 128; } while (b & 128);
      if (buf.length < p + len) return;
      const type = buf[0] >> 4, body = buf.subarray(p, p + len);
      buf = buf.slice(p + len);
      if (type === 2){ // CONNACK
        if (body[1] === 0) ws.send(packet(0x82, cat(new Uint8Array([0, 1]), str(topic), new Uint8Array([0]))));
        else ws.close();
      } else if (type === 9){ // SUBACK
        open = true; onState();
        ping = setInterval(() => { try { ws.send(new Uint8Array([0xc0, 0])); } catch (e) {} }, 25000);
      } else if (type === 3){ // PUBLISH, QoS 0
        const tl = (body[0] << 8) | body[1];
        try { onText(td.decode(body.subarray(2 + tl))); } catch (e) {}
      }
    }
  }
  connect();
  return {
    isOpen: () => open,
    publish(text){ if (open) try { ws.send(packet(0x30, cat(str(topic), te.encode(text)))); } catch (e) {} },
    close(){ dead = true; clearTimeout(retry); clearInterval(ping); try { ws.send(new Uint8Array([0xe0, 0])); } catch (e) {} try { ws.close(); } catch (e) {} },
  };
}

// Same-browser transport, used for local testing with ?relay=local
function local(topic, onText, onState){
  const bc = new BroadcastChannel(topic);
  bc.onmessage = ev => onText(ev.data);
  setTimeout(onState, 0);
  return { isOpen: () => true, publish: t => bc.postMessage(t), close: () => bc.close() };
}

export function createRelay(code, onMessage, onState){
  const id = rid(), topic = PREFIX + code, seen = new Set();
  const q = new URLSearchParams(location.search);
  const devHost = ['localhost', '127.0.0.1', ''].includes(location.hostname);
  let urls = BROKERS;
  if (devHost && /^wss?:\/\//.test(q.get('broker') || '')) urls = [q.get('broker')];
  const handle = text => {
    let m; try { m = JSON.parse(text); } catch (e) { return; }
    if (!m || typeof m !== 'object' || m._s === id || typeof m._s !== 'string') return;
    const key = m._s + ':' + m._n;
    if (seen.has(key)) return;
    seen.add(key); if (seen.size > 4000) seen.clear();
    onMessage(m);
  };
  const state = () => onState && onState(links.some(l => l.isOpen()));
  const links = q.get('relay') === 'local' ? [local(topic, handle, state)] : urls.map(u => mqtt(u, topic, handle, state));
  let n = 0;
  return {
    id,
    connected: () => links.some(l => l.isOpen()),
    send(obj){ const text = JSON.stringify({ ...obj, _s: id, _n: ++n }); links.forEach(l => l.publish(text)); },
    close(){ links.forEach(l => l.close()); },
  };
}
