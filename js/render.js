// 하루치 영상을 글자까지 새겨 MP4 하나로 만든다. 모든 작업은 이 기기 안에서 한다.

const RATE = 48000, CHANNELS = 2;
const FONT = '"Pretendard Variable", Pretendard, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';

export class RenderError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/* ---------- 글자 ---------- */

// 화면의 CSS(.caption)와 같은 규칙으로 줄을 나눈다: 단어 단위, 너무 긴 단어만 글자 단위
function wrap(ctx, text, max) {
  const lines = [];
  for (const row of text.split('\n')) {
    let line = '';
    for (const word of row.split(/(?<=\s)/)) {
      if (ctx.measureText((line + word).trimEnd()).width <= max) { line += word; continue; }
      if (line) lines.push(line.trimEnd());
      line = '';
      for (const ch of word) {
        if (line && ctx.measureText(line + ch).width > max) { lines.push(line); line = ''; }
        line += ch;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

// 글자 하나를 미리 그려 두고 프레임마다 붙인다
function drawCaption(t, w, h) {
  const px = t.size / 100 * Math.min(w, h), dark = t.color === '#1c1416';
  const font = `700 ${px}px ${FONT}`;
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  ctx.font = font;
  const padX = px * 0.36, padY = px * 0.12, lineH = px * 1.35;
  const lines = wrap(ctx, t.text, w * 0.94 - padX * 2);
  const boxW = Math.max(...lines.map(l => ctx.measureText(l).width)) + padX * 2;
  const boxH = lines.length * lineH + padY * 2;
  const edge = Math.ceil(px * 0.3); // 그림자가 잘리지 않게
  canvas.width = Math.ceil(boxW + edge * 2);
  canvas.height = Math.ceil(boxH + edge * 2);
  ctx.translate(edge, edge);
  if (t.box) {
    ctx.fillStyle = dark ? 'rgb(255 255 255 / .84)' : 'rgb(20 10 13 / .68)';
    ctx.beginPath();
    ctx.roundRect(0, 0, boxW, boxH, px * 0.16);
    ctx.fill();
  } else {
    ctx.shadowColor = dark ? 'rgb(255 255 255 / .9)' : 'rgb(0 0 0 / .75)';
    ctx.shadowBlur = px * (dark ? 0.14 : 0.16);
    ctx.shadowOffsetY = dark ? 0 : px * 0.04;
  }
  ctx.font = font;
  ctx.fillStyle = t.color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const m = ctx.measureText('가');
  const base = (lineH + m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2;
  lines.forEach((l, i) => ctx.fillText(l, boxW / 2, padY + i * lineH + base));
  return { canvas, x: t.x * w - boxW / 2 - edge, y: t.y * h - boxH / 2 - edge, from: t.from, to: t.to };
}

/* ---------- 소리 ---------- */

// 영상마다 다른 소리 형식을 48kHz 스테레오 한 줄로 이어 쓴다. 소리가 없는 구간은 무음으로 채운다.
class SoundTrack {
  constructor(source) { this.source = source; this.written = 0; this.fill = 0; this.reset(); }

  reset() {
    this.buffer = new AudioBuffer({ length: RATE, numberOfChannels: CHANNELS, sampleRate: RATE });
    this.out = [this.buffer.getChannelData(0), this.buffer.getChannelData(1)];
    this.fill = 0;
  }

  async push(l, r) {
    this.out[0][this.fill] = l;
    this.out[1][this.fill] = r;
    this.written++;
    if (++this.fill === RATE) await this.flush();
  }

  async flush() {
    if (!this.fill) return;
    let b = this.buffer;
    if (this.fill < RATE) {
      b = new AudioBuffer({ length: this.fill, numberOfChannels: CHANNELS, sampleRate: RATE });
      for (let c = 0; c < CHANNELS; c++) b.copyToChannel(this.out[c].subarray(0, this.fill), c);
    }
    this.reset();
    await this.source.add(b);
  }

  async silence(until) {
    while (this.written < until) {
      const n = Math.min(until - this.written, RATE - this.fill);
      this.fill += n;
      this.written += n;
      if (this.fill === RATE) await this.flush();
    }
  }

  // next: 바로 뒤 조각. 조각 경계에서 잡음이 나지 않도록 첫 값을 빌려 쓴다
  async append({ buffer, timestamp }, next, origin, limit) {
    const n = buffer.numberOfChannels, ratio = buffer.sampleRate / RATE;
    const ch = c => buffer.getChannelData(Math.min(c, n - 1));
    const L = ch(0), R = ch(1), C = n >= 5 ? ch(2) : null;
    const joined = next && Math.abs(next.timestamp - timestamp - buffer.duration) < 0.002;
    const after = c => joined ? next.buffer.getChannelData(Math.min(c, next.buffer.numberOfChannels - 1))[0] : null;
    const endL = after(0) ?? L.at(-1), endR = after(1) ?? R.at(-1);
    const first = Math.ceil(origin + timestamp * RATE - 1e-6);
    await this.silence(Math.min(first, limit));
    for (;;) {
      const pos = (this.written - origin - timestamp * RATE) * ratio;
      const i = Math.floor(pos + 1e-9);
      if (i >= L.length || this.written >= limit) return;
      const k = Math.max(0, pos - i), last = i + 1 >= L.length, mid = C ? C[i] * 0.7 : 0;
      const l = L[i] + ((last ? endL : L[i + 1]) - L[i]) * k + mid;
      const r = R[i] + ((last ? endR : R[i + 1]) - R[i]) * k + mid;
      // 1초에 한 번만 기다리므로 평소에는 바로 이어 쓴다
      if (this.fill === RATE - 1) await this.push(l, r);
      else { this.out[0][this.fill] = l; this.out[1][this.fill] = r; this.fill++; this.written++; }
    }
  }
}

/* ---------- 저장 위치 ---------- */

// 큰 파일도 메모리를 차지하지 않게 기기 저장소에 바로 쓴다. 지원하지 않는 기기는 메모리를 쓴다.
async function openTarget(mb) {
  if (globalThis.FileSystemFileHandle?.prototype.createWritable && navigator.storage?.getDirectory) {
    try {
      const dir = await navigator.storage.getDirectory();
      for await (const [name] of dir.entries()) { // 하루 지난 임시 파일을 비운다
        const made = Number(name.match(/^export-(\d+)\.mp4$/)?.[1]);
        if (made && Date.now() - made > 86400000) await dir.removeEntry(name).catch(() => {});
      }
      const name = `export-${Date.now()}.mp4`;
      const handle = await dir.getFileHandle(name, { create: true });
      const target = new mb.StreamTarget(await handle.createWritable(), { chunked: true, chunkSize: 4 * 1024 * 1024 });
      return { target, file: () => handle.getFile(), discard: () => dir.removeEntry(name).catch(() => {}) };
    } catch (err) { console.warn(err); }
  }
  const target = new mb.BufferTarget();
  return { target, file: async () => new Blob([target.buffer], { type: 'video/mp4' }), discard: async () => {} };
}

/* ---------- 합치기 ---------- */

const even = n => Math.max(2, Math.round(n / 2) * 2);

async function pickSize(mb, first, tallest) {
  const ratio = first.w / first.h;
  for (const cap of [1080, 720, 480]) {
    let short = Math.min(tallest, cap), long = short * Math.max(ratio, 1 / ratio);
    if (long > cap * 16 / 9 + 1) { short *= cap * 16 / 9 / long; long = cap * 16 / 9; }
    const [width, height] = (ratio >= 1 ? [long, short] : [short, long]).map(even);
    const bitrate = Math.round(Math.max(1.2e6, 7e6 * (width * height / 2073600) ** 0.75));
    if (await mb.canEncodeVideo('avc', { width, height, bitrate })) return { width, height, bitrate };
  }
  throw new RenderError('video');
}

// clips: [{ file, texts }] → { file, duration, skipped, discard }
export async function render(clips, { onProgress, signal }) {
  const mb = await import('./vendor/mediabunny.js').catch(() => { throw new RenderError('load'); });
  if (!globalThis.VideoEncoder || !globalThis.VideoDecoder) throw new RenderError('video');

  const parts = [];
  let skipped = 0, place = null, output = null;
  try {
    for (const c of clips) {
      signal.throwIfAborted();
      const input = new mb.Input({ source: new mb.BlobSource(c.file), formats: mb.ALL_FORMATS });
      try {
        const video = await input.getPrimaryVideoTrack();
        if (!video || !await video.canDecode()) throw new Error('video track');
        let audio = await input.getPrimaryAudioTrack();
        if (audio && !await audio.canDecode()) throw new RenderError('sound');
        parts.push({
          input, video, audio, texts: (c.texts ?? []).filter(t => t.text.trim()),
          w: await video.getDisplayWidth(), h: await video.getDisplayHeight(), duration: await input.computeDuration(),
        });
      } catch (err) {
        input.dispose();
        if (err.code === 'sound') throw err;
        console.warn(err);
        skipped++;
      }
    }
    if (!parts.length) throw new RenderError('none');

    const { width, height, bitrate } = await pickSize(mb, parts[0], Math.max(...parts.map(p => Math.min(p.w, p.h))));
    const words = parts.flatMap(p => p.texts.map(t => t.text)).join('');
    if (words) await document.fonts.load(`700 40px ${FONT}`, words);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    const pictures = new mb.CanvasSource(canvas, { codec: 'avc', bitrate, keyFrameInterval: 2 });

    place = await openTarget(mb);
    output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: false }), target: place.target });
    output.addVideoTrack(pictures);

    let sound = null;
    if (parts.some(p => p.audio)) {
      const wanted = { numberOfChannels: CHANNELS, sampleRate: RATE, bitrate: 160000 };
      if (!await mb.canEncodeAudio('aac', wanted)) {
        const extra = await import('./vendor/aac-encoder.js').catch(() => { throw new RenderError('sound'); });
        extra.registerAacEncoder();
      }
      const source = new mb.AudioBufferSource({ codec: 'aac', bitrate: wanted.bitrate });
      output.addAudioTrack(source);
      sound = new SoundTrack(source);
    }
    await output.start();

    const total = parts.reduce((n, p) => n + p.duration, 0);
    let offset = 0;
    for (const p of parts) {
      let failed = false;
      const halted = () => failed || signal.aborted;
      const k = Math.min(width / p.w, height / p.h), w = p.w * k, h = p.h * k, x = (width - w) / 2, y = (height - h) / 2;
      const captions = p.texts.map(t => drawCaption(t, w, h));

      const drawAll = async () => {
        let last = -1;
        for await (const sample of new mb.VideoSampleSink(p.video).samples()) {
          try {
            if (halted()) return;
            const at = last < 0 ? 0 : sample.timestamp; // 첫 장면은 빈틈없이 바로 시작
            if (at <= last || at >= p.duration) continue;
            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, width, height);
            sample.draw(ctx, x, y, w, h);
            ctx.save();
            ctx.beginPath();
            ctx.rect(x, y, w, h);
            ctx.clip();
            for (const t of captions) {
              if (at >= t.from - 0.05 && (t.to == null || at <= t.to)) ctx.drawImage(t.canvas, x + t.x, y + t.y);
            }
            ctx.restore();
            await pictures.add(offset + at, Math.min(sample.duration || 1 / 30, p.duration - at), { keyFrame: last < 0 });
            last = at;
            onProgress((offset + at) / total);
          } finally { sample.close(); }
        }
      };
      const soundAll = async () => {
        if (!sound) return;
        const origin = offset * RATE, limit = Math.round((offset + p.duration) * RATE);
        if (p.audio) {
          let held = null;
          for await (const piece of new mb.AudioBufferSink(p.audio).buffers()) {
            if (halted()) return;
            if (held) await sound.append(held, piece, origin, limit);
            held = piece;
          }
          if (held) await sound.append(held, null, origin, limit);
        }
        if (!halted()) await sound.silence(limit);
      };
      const results = await Promise.allSettled([drawAll, soundAll].map(f => f().catch(err => { failed = true; throw err; })));
      signal.throwIfAborted();
      const bad = results.find(r => r.status === 'rejected');
      if (bad) throw bad.reason;
      offset += p.duration;
    }
    await sound?.flush();
    await output.finalize();
    onProgress(1);
    return { file: await place.file(), duration: total, width, height, skipped, discard: place.discard };
  } catch (err) {
    if (output && output.state !== 'finalized') await output.cancel().catch(() => {});
    await place?.discard();
    throw err;
  } finally {
    for (const p of parts) p.input.dispose();
  }
}
