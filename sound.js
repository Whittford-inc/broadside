/* =====================================================================
   Sound, all of it synthesized: guns, splashes, radar and the sea, with a
   generated reverb so the guns carry across the water.
   ===================================================================== */
import { prefs } from './prefs.js';

let ctx, bus, sea, noise, wet;
const curve = v => v * v; // loudness is heard in ratios, so the slider follows a square
// Browsers only allow sound after a tap or key press, and phones stop it when another app takes over: call this on every press.
export function wake(){
  if (ctx){ if (ctx.state !== 'running' && !document.hidden) ctx.resume().catch(() => {}); return; }
  try {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    const master = ctx.createDynamicsCompressor(); master.threshold.value = -14; master.ratio.value = 5; master.connect(ctx.destination);
    bus = ctx.createGain(); bus.connect(master); sea = ctx.createGain(); sea.connect(master); volumes();
    noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate); const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const ir = ctx.createBuffer(2, ctx.sampleRate * 3, ctx.sampleRate);
    for (let c = 0; c < 2; c++){ const b = ir.getChannelData(c); for (let i = 0; i < b.length; i++) b[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / b.length, 3.2); }
    const conv = ctx.createConvolver(); conv.buffer = ir; wet = ctx.createGain(); wet.gain.value = .5; wet.connect(conv).connect(bus);
    for (const [f, q, level, beat, depth] of [[430, .3, .15, .11, .07], [1500, .5, .022, .17, .014]]){ // the swell, and the hiss of the crests over it
      const src = ctx.createBufferSource(); src.buffer = noise; src.loop = true; const lp = ctx.createBiquadFilter(); lp.type = f < 1000 ? 'lowpass' : 'bandpass'; lp.frequency.value = f; lp.Q.value = q;
      const g = ctx.createGain(); g.gain.value = level; const lfo = ctx.createOscillator(); lfo.frequency.value = beat; const lg = ctx.createGain(); lg.gain.value = depth; lfo.connect(lg).connect(g.gain); src.connect(lp).connect(g).connect(sea); src.start(); lfo.start();
    }
  } catch (e) { ctx = null; }
}
export function volumes(){ if (bus){ bus.gain.value = curve(prefs.effects) * 1.5; sea.gain.value = curve(prefs.sea) * 1.6; } }
document.addEventListener('visibilitychange', () => { if (ctx) (document.hidden ? ctx.suspend() : ctx.resume()).catch(() => {}); });

const out = (g, dry) => { g.connect(bus); if (wet && !dry) g.connect(wet); };
function boom(vol, f0, dur, delay = 0){
  if (!ctx) return;
  const t = ctx.currentTime + delay, src = ctx.createBufferSource(); src.buffer = noise; src.loop = true;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(f0, t); lp.frequency.exponentialRampToValueAtTime(Math.max(40, f0 * .1), t + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0008, t + dur); src.connect(lp).connect(g); out(g); src.start(t); src.stop(t + dur + .05);
  const o = ctx.createOscillator(), og = ctx.createGain(); o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(28, t + dur * .7);
  og.gain.setValueAtTime(vol * .9, t); og.gain.exponentialRampToValueAtTime(.0008, t + dur * .8); o.connect(og); out(og); o.start(t); o.stop(t + dur);
}
function hiss(vol, freq, dur, delay = 0){
  if (!ctx) return;
  const t = ctx.currentTime + delay, src = ctx.createBufferSource(); src.buffer = noise; src.loop = true;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = .6;
  const g = ctx.createGain(); g.gain.setValueAtTime(.0008, t); g.gain.exponentialRampToValueAtTime(vol, t + .08); g.gain.exponentialRampToValueAtTime(.0008, t + dur); src.connect(bp).connect(g); out(g); src.start(t); src.stop(t + dur + .05);
}
function tone(f0, f1, dur, delay = 0, type = 'sine', vol = .07, dry = false){
  if (!ctx) return;
  const t = ctx.currentTime + delay, o = ctx.createOscillator(), g = ctx.createGain(); o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0008, t + dur); o.connect(g); out(g, dry); o.start(t); o.stop(t + dur);
}
function click(vol, f, dur = .03){ // a switch or a ratchet: a very short burst of noise
  if (!ctx) return;
  const t = ctx.currentTime, src = ctx.createBufferSource(); src.buffer = noise; const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = 1.4;
  const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0008, t + dur); src.connect(bp).connect(g); out(g, true); src.start(t, Math.random()); src.stop(t + dur + .01);
}
export const sfx = {
  // the controls
  tick(){ click(.10, 2600, .02); }, press(){ click(.32, 1100, .05); }, lock(){ click(.26, 1900, .03); tone(880, 860, .07, .01, 'triangle', .03, true); }, deny(){ tone(170, 140, .16, 0, 'square', .02, true); },
  lift(){ click(.2, 700, .06); }, place(){ click(.4, 420, .09); }, turn(){ click(.25, 900, .05); },
  // the battle
  gun(){ boom(.6, 1200, 1.1); }, gunFar(){ boom(.14, 260, 1.6); }, thud(){ boom(.1, 220, 2); }, rumble(){ boom(.4, 900, 1.2); },
  torpedo(){ hiss(.22, 500, 1.4); tone(160, 60, .9, 0, 'sine', .08); },
  planes(){ tone(92, 118, 3.4, 0, 'sawtooth', .06); tone(138, 176, 3.4, 0, 'sawtooth', .035); },
  splash(){ hiss(.32, 950, 1.3); boom(.14, 380, .6); }, hit(){ boom(.75, 1700, 1.4); tone(410, 180, .5, .02, 'sawtooth', .02); },
  sunk(){ boom(.9, 1900, 1.6); boom(.7, 900, 1.8, .5); boom(.55, 600, 2.2, 1.1); tone(70, 38, 3.2, .6, 'sawtooth', .09); },
  ping(){ tone(1480, 1460, .9, 0, 'sine', .09); tone(1480, 1460, .7, .32, 'sine', .035); }, blank(){ tone(240, 200, .25, 0, 'sine', .05); },
  scan(){ [0, .22, .44].forEach(d => tone(980, 1320, .18, d, 'sine', .06)); }, thunder(){ boom(.22, 180, 3.2); },
  repair(){ [0, .13, .26].forEach(d => tone(620 + d * 900, 640 + d * 900, .09, d, 'triangle', .035)); },
  yours(){ tone(784, 784, .5, 0, 'triangle', .05); tone(1176, 1176, .7, .16, 'triangle', .04); }, // a ship's bell, twice
  hurry(){ tone(1046, 1040, .08, 0, 'square', .015, true); },
  win(){ [392, 523, 659, 784].forEach((f, k) => tone(f, f, .5, k * .16, 'triangle', .06)); }, lose(){ [330, 262, 196, 131].forEach((f, k) => tone(f, f, .6, k * .22, 'sine', .06)); },
};
const canBuzz = 'vibrate' in navigator && matchMedia('(pointer:coarse)').matches;
export const buzzable = canBuzz;
export function buzz(p){ if (canBuzz && prefs.vibrate) try { navigator.vibrate(p); } catch (e) {} }
