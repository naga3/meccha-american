// 紹介動画を作る。ゲームを 1 コマずつ進めて画面を書き出し、音は同じ時間でオフラインに書き出して、ffmpeg でつなぐ
// node promo/record.mjs [tate|yoko]  → promo/out/meccha-american-<tate|yoko>.mp4
import { chromium } from '/home/naga3/src/etc/enso/node_modules/playwright/index.mjs';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const kind = process.argv[2] || 'tate';
const vp = kind === 'tate' ? { width: 540, height: 960 } : { width: 960, height: 540 };
const FPS = 30, DUR = 37;
const out = path.join(here, 'out'), frames = path.join(out, `frames-${kind}`);
rmSync(frames, { recursive: true, force: true }); mkdirSync(frames, { recursive: true });

const b = await chromium.launch({ executablePath: process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell' });
const p = await b.newPage({ viewport: vp, deviceScaleFactor: 2 });
p.on('pageerror', e => console.log('ERR', e.message));
await p.addInitScript(() => {
  localStorage.clear();
  window.__raf = null;
  window.requestAnimationFrame = cb => { window.__raf = cb; return 1; };
});
await p.goto('file://' + path.join(here, '..', 'index.html'));

// 音: 時間を動画の時間に合わせた AudioContext の代わり
await p.evaluate(dur => {
  const off = new OfflineAudioContext(2, 48000 * dur, 48000);
  window.__off = off; window.__vt = 0;
  AC = {
    get currentTime() { return window.__vt; }, state: 'running', resume() {}, sampleRate: off.sampleRate, destination: off.destination,
    createOscillator: () => off.createOscillator(), createGain: () => off.createGain(),
    createBiquadFilter: () => off.createBiquadFilter(), createBufferSource: () => off.createBufferSource(),
    createBuffer: (...a) => off.createBuffer(...a),
  };
  master = off.createGain(); master.gain.value = 0.32; master.connect(off.destination);
  noiseBuf = off.createBuffer(1, off.sampleRate, off.sampleRate);
  const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
}, DUR);

// 遊び方の筋書き。ページの中で毎コマ動かす
await p.evaluate(() => {
  const plan = { started: false, correct: 0, missAt: 12, wait: 0, over: false };
  window.__plan = plan;
  window.__think = () => {
    const tsec = window.__vt;
    if (!plan.started && tsec > 2.2) { plan.started = true; tapAt(L.w / 2, L.h / 2); startGame(); }
    if (S === 'play' && R && R.picked === -1) {
      if (!plan.wait) plan.wait = R.t0 + R.wait + (level < 4 ? 650 : level < 9 ? 420 : 520) + Math.random() * 250 + (level >= plan.missAt ? 500 : 0);
      if (T >= plan.wait) {
        plan.wait = 0;
        const i = level >= plan.missAt ? 1 - R.light : R.light;
        const [x, y] = cupPos(i); tapAt(x, y); choose(i);
      }
    }
  };
  window.tapAt = (x, y) => {
    rings.push({ x, y, r: 6, vr: 500, w: 10, col: '255,255,255', life: 0.35, t: 0 });
    P({ x, y, type: 'glow', size: 90, life: 0.25, col: '255,255,255', add: true, drag: 0 });
  };
});

const N = FPS * DUR;
for (let f = 0; f < N; f++) {
  const data = await p.evaluate(f => {
    const now = f * 1000 / 30;
    window.__vt = now / 1000;
    window.__think();
    const cb = window.__raf; window.__raf = null; cb(now);
    return document.getElementById('c').toDataURL('image/jpeg', 0.93).split(',')[1];
  }, f);
  writeFileSync(path.join(frames, String(f).padStart(5, '0') + '.jpg'), Buffer.from(data, 'base64'));
  if (f % 150 === 0) console.log(`${kind}: ${Math.round(f / N * 100)}%`);
}

const wav = await p.evaluate(async () => {
  const buf = await window.__off.startRendering();
  const n = buf.length, ch = 2, dv = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); dv.setUint32(4, 36 + n * ch * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true); dv.setUint32(24, buf.sampleRate, true);
  dv.setUint32(28, buf.sampleRate * ch * 2, true); dv.setUint16(32, ch * 2, true); dv.setUint16(34, 16, true);
  ws(36, 'data'); dv.setUint32(40, n * ch * 2, true);
  const a = buf.getChannelData(0), c = buf.getChannelData(1);
  for (let i = 0; i < n; i++) for (const [k, s] of [[0, a[i]], [1, c[i]]]) dv.setInt16(44 + (i * ch + k) * 2, Math.max(-1, Math.min(1, s)) * 32767, true);
  let bin = ''; const u = new Uint8Array(dv.buffer);
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(bin);
});
const wavPath = path.join(out, `audio-${kind}.wav`);
writeFileSync(wavPath, Buffer.from(wav, 'base64'));
console.log('level reached:', await p.evaluate(() => level), 'state:', await p.evaluate(() => S));
await b.close();

const mp4 = path.join(out, `meccha-american-${kind}.mp4`);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(frames, '%05d.jpg'), '-i', wavPath,
  '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k',
  '-af', 'loudnorm=I=-15:TP=-1.5,afade=t=out:st=' + (DUR - 1) + ':d=1', '-vf', 'fade=t=out:st=' + (DUR - 0.6) + ':d=0.6', '-shortest', mp4]);
console.log('done', mp4);
