/* Broadside relay: a tiny dependency-free MQTT 3.1.1 client over WebSocket.
 * Two players who share a room code meet on a topic on free public brokers.
 * Every available broker is used at once and duplicates are dropped, so one
 * broker being down does not split the room. */

const BROKERS = [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://broker.emqx.io:8084/mqtt',
];
const PREFIX = 'broadside-live/v2/'; // the number changes with the rules, so old and new copies of the game never meet
const te = new TextEncoder(), td = new TextDecoder();

export function makeCode(){
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
  let s = ''; for (let i = 0; i < 4; i++) s += A[Math.floor(Math.random() * A.length)];
  return s;
}
export const cleanCode = s => String(s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

export const rid = () => Math.random().toString(36).slice(2, 12);
function cat(...parts){
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts){ out.set(p, o); o += p.length; }
  return out;
}
function remLen(n){ const o = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 128; o.push(b); } while (n); return new Uint8Array(o); }
function str(s){ const b = te.encode(s); return cat(new Uint8Array([b.length >> 8, b.length & 255]), b); }
const packet = (hdr, body) => cat(new Uint8Array([hdr]), remLen(body.length), body);

function mqtt(url, topic, onText, onState){
  let ws, open = false, dead = false, ping, retry, heard = 0, buf = new Uint8Array(0);
  function connect(){
    if (dead) return; clearTimeout(retry); buf = new Uint8Array(0); heard = Date.now();
    let me; try { me = ws = new WebSocket(url, ['mqtt']); } catch (e) { retry = setTimeout(connect, 4000); return; }
    me.binaryType = 'arraybuffer';
    me.onopen = () => me.send(packet(0x10, cat(str('MQTT'), new Uint8Array([4, 2, 0, 60]), str('bs_' + rid()))));
    me.onmessage = ev => { if (me !== ws) return; heard = Date.now(); buf = cat(buf, new Uint8Array(ev.data)); parse(); };
    me.onclose = () => { if (me === ws) lost(2500); };
    me.onerror = () => { try { me.close(); } catch (e) {} };
  }
  function lost(wait){ // drop this connection, whatever it thinks of itself, and make another
    const was = open, old = ws; ws = null; open = false; clearInterval(ping); clearTimeout(retry); try { old && old.close(); } catch (e) {}
    if (was) onState(); if (!dead) retry = setTimeout(connect, wait);
  }
  // A phone that changes network can be left holding a connection that looks open and is dead. Everything sent to the room
  // comes back to the sender too, so a few seconds of silence means exactly that.
  const watch = setInterval(() => { if (!ws) return; const quiet = Date.now() - heard; if (quiet > (open ? 7000 : 10000)) lost(200); }, 1500);
  const awake = () => { if (ws && Date.now() - heard > 3000) lost(50); else if (!ws && !dead) connect(); };
  addEventListener('online', awake); document.addEventListener('visibilitychange', () => { if (!document.hidden) awake(); });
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
    publish(text){ if (open && ws) try { ws.send(packet(0x30, cat(str(topic), te.encode(text)))); } catch (e) {} },
    close(){ dead = true; clearTimeout(retry); clearInterval(ping); clearInterval(watch); removeEventListener('online', awake); try { ws.send(new Uint8Array([0xe0, 0])); } catch (e) {} try { ws.close(); } catch (e) {} },
  };
}

// Same-browser transport, used for local testing with ?relay=local
function local(topic, onText, onState){
  const bc = new BroadcastChannel(topic);
  bc.onmessage = ev => onText(ev.data);
  setTimeout(onState, 0);
  return { isOpen: () => true, publish: t => bc.postMessage(t), close: () => bc.close() };
}

export function createRelay(code, onMessage, onState, id = rid()){
  const topic = PREFIX + code, seen = new Set();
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
  let n = Date.now(); // keeps counting up across a reload, so nobody takes a returning captain's messages for old ones
  return {
    id,
    connected: () => links.some(l => l.isOpen()),
    send(obj){ const text = JSON.stringify({ ...obj, _s: id, _n: ++n }); links.forEach(l => l.publish(text)); },
    close(){ links.forEach(l => l.close()); },
  };
}
