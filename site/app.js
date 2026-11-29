// Voice Clip demo: pick a looping clip, keep it as is or record a voice over
// its silent version, merge in the browser without re-encoding the video,
// then save or share. The save limit is kept on the device here; the real
// build checks it on the server (Upstash Redis) before each save.
'use strict';

const CLIPS = 6;
const MAX_SECONDS = 15;
const SAVE_LIMIT = 2;
const $ = (id) => document.getElementById(id);
const TEST_TONE = new URLSearchParams(location.search).has('testtone');
const state = { clip: 1, recorder: null, stream: null, chunks: [], timer: null, startedAt: 0, result: null };

// ---------- small helpers ----------
const logLines = [];
function log(...parts) {
  logLines.push(parts.join(' '));
  $('log').textContent = logLines.slice(-40).join('\n');
}
function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('on', s.id === id));
  if (id !== 's-record') stopMic();
  window.scrollTo(0, 0);
}
function savesLeft() {
  try { return Math.max(0, SAVE_LIMIT - Number(localStorage.getItem('saves') || 0)); } catch { return SAVE_LIMIT; }
}
function useSave(delta) {
  try { localStorage.setItem('saves', String(SAVE_LIMIT - savesLeft() + delta)); } catch { /* private mode */ }
  paintSaves();
}
function paintSaves() {
  const n = savesLeft();
  const text = n > 0 ? `${n} of ${SAVE_LIMIT} saves left` : 'You have used both saves. You can still watch your clips.';
  $('saves1').textContent = text;
  $('saves2').textContent = text;
  $('b-asis').disabled = n === 0;
  $('b-save').disabled = n === 0;
}
const clipUrl = (n, silent) => `clips/clip${n}${silent ? '-silent' : ''}.mp4`;

window.addEventListener('error', (e) => log('page error:', e.message));
window.addEventListener('unhandledrejection', (e) => log('page error:', e.reason && (e.reason.message || e.reason)));
document.addEventListener('pointerdown', (e) => TEST_TONE && log('pointerdown on', e.target.className || e.target.id || e.target.tagName), true);

// ---------- in-app browsers (Instagram, TikTok, Facebook...) ----------
if (/Instagram|FBAN|FBAV|TikTok|musical_ly|Bytedance|Line\/|Snapchat/i.test(navigator.userAgent)) $('inapp').hidden = false;

// ---------- 1. picker ----------
for (let n = 1; n <= CLIPS; n++) {
  const b = document.createElement('button');
  b.className = 'tile';
  b.setAttribute('aria-label', `Character ${n}`);
  // Poster first, so the grid is never six empty boxes on a slow network.
  b.innerHTML = `<img src="clips/clip${n}.jpg" alt="">`;
  b.onclick = () => pick(n);
  $('grid').appendChild(b);
}
function pick(n) {
  state.clip = n;
  document.querySelectorAll('.tile').forEach((t, i) => t.classList.toggle('sel', i + 1 === n));
  const v = $('v-choose');
  v.poster = `clips/clip${n}.jpg`;
  v.src = clipUrl(n, true);
  v.play().catch(() => {});
  paintSaves();
  show('s-choose');
}
document.querySelectorAll('[data-back]').forEach((b) => (b.onclick = () => show(b.dataset.back)));

// ---------- 2a. save as is ----------
$('b-asis').onclick = async () => {
  const blob = await (await fetch(clipUrl(state.clip, false))).blob();
  state.result = { blob, name: `character-${state.clip}.mp4` };
  await save();
};

// ---------- 3. record ----------
$('b-rec').onclick = () => {
  const v = $('v-rec');
  v.poster = `clips/clip${state.clip}.jpg`;
  v.src = clipUrl(state.clip, true);
  $('rec-bar').style.width = '0';
  $('mic-note').hidden = true;
  $('b-start').hidden = false;
  $('b-stop').hidden = true;
  show('s-record');
};
$('b-again').onclick = () => $('b-rec').onclick();

// "?testtone" records a generated tone instead of the microphone, so the
// whole flow can be tested on machines without a mic (simulators, CI).
async function voiceStream() {
  if (!TEST_TONE) {
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  }
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  // Without a real finger tap (automated tests) iOS keeps the context
  // waiting, so don't hang on it.
  await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1000))]);
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const dest = ctx.createMediaStreamDestination();
  osc.frequency.value = 330;
  gain.gain.value = 0.3;
  osc.connect(gain).connect(dest);
  osc.start();
  dest.stream.getTracks()[0].addEventListener('ended', () => ctx.close());
  state.toneCtx = ctx;
  return dest.stream;
}

function pickMime() {
  // Safari records AAC in MP4; recent Chrome can too. WebM is the fallback.
  const types = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
  return types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
}

$('b-start').onclick = async () => {
  try {
    state.stream = await voiceStream();
  } catch (e) {
    $('mic-note').hidden = false;
    $('mic-note').innerHTML = e.name === 'NotAllowedError'
      ? 'The microphone is blocked. On iPhone go to <b>Settings › Safari › Microphone</b>, or tap <b>aA</b> in the address bar › Website Settings › Microphone › Allow. You can still use <b>Save as is</b>.'
      : `The microphone could not start (${e.name}). You can still use <b>Save as is</b>.`;
    log('mic error', e.name, e.message);
    return;
  }
  const mimeType = pickMime();
  state.recorder = new MediaRecorder(state.stream, mimeType ? { mimeType, audioBitsPerSecond: 128000 } : undefined);
  state.chunks = [];
  state.recorder.ondataavailable = (e) => e.data.size && state.chunks.push(e.data);
  state.recorder.onstop = finishRecording;
  const v = $('v-rec');
  v.currentTime = 0;
  v.play().catch(() => {});
  state.recorder.start(250);
  state.startedAt = performance.now();
  $('rec-stage').classList.add('recording');
  $('b-start').hidden = true;
  $('b-stop').hidden = false;
  state.timer = setInterval(() => {
    const s = (performance.now() - state.startedAt) / 1000;
    $('rec-time').textContent = `${Math.min(s, MAX_SECONDS).toFixed(1)}s`;
    $('rec-bar').style.width = `${Math.min(100, (s / MAX_SECONDS) * 100)}%`;
    if (s >= MAX_SECONDS) stopRecording(); // stops on its own at 15 s
  }, 100);
  log('recording as', state.recorder.mimeType || '(browser default)');
};
$('b-stop').onclick = () => stopRecording();

function stopRecording() {
  clearInterval(state.timer);
  $('rec-stage').classList.remove('recording');
  if (state.recorder && state.recorder.state !== 'inactive') state.recorder.stop();
  $('v-rec').pause();
}
function stopMic() {
  if (state.recorder && state.recorder.state !== 'inactive') {
    state.recorder.onstop = null;
    state.recorder.stop();
  }
  clearInterval(state.timer);
  $('rec-stage').classList.remove('recording');
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
}

async function finishRecording() {
  const type = state.recorder.mimeType || state.chunks[0]?.type || '';
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
  state.toneCtx?.close();
  state.toneCtx = null;
  const voice = new Blob(state.chunks, { type });
  window.__lastVoice = voice;
  if (voice.size === 0) {
    log('empty recording');
    $('mic-note').hidden = false;
    $('mic-note').textContent = 'No sound was recorded. Please check that the microphone is allowed and try again.';
    $('b-start').hidden = false;
    $('b-stop').hidden = true;
    return;
  }
  log(`voice file ${voice.size} bytes in ${state.chunks.length} parts (${type})`);
  show('s-work');
  try {
    const t0 = performance.now();
    const video = await (await fetch(clipUrl(state.clip, true))).arrayBuffer();
    const blob = await mergeVoice(video, await voice.arrayBuffer(), type);
    log(`merged in ${Math.round(performance.now() - t0)} ms, ${(blob.size / 1024).toFixed(0)} KB`);
    state.result = { blob, name: `my-character-${state.clip}.mp4` };
    const out = $('v-out');
    if (out.src) URL.revokeObjectURL(out.src);
    out.src = URL.createObjectURL(blob);
    $('save-note').hidden = true;
    paintSaves();
    show('s-preview');
    out.play().catch(() => {});
    window.__lastResult = blob;
    const file = new File([blob], 'test.mp4', { type: 'video/mp4' });
    log('can share this file:', !!(navigator.canShare && navigator.canShare({ files: [file] })));
  } catch (e) {
    log('merge failed:', e && e.message, e && e.stack);
    alert('Sorry, the clip could not be made on this phone. Please try again.');
    show('s-choose');
  }
}

// ---------- merging, no video re-encode ----------
function demux(buffer) {
  const file = MP4Box.createFile();
  const tracks = {};
  let error = null;
  file.onError = (e) => (error = e);
  file.onReady = (info) => {
    for (const t of info.tracks) {
      const trak = file.getTrackById(t.id);
      tracks[t.id] = { info: t, timescale: t.timescale, entry: trak.mdia.minf.stbl.stsd.entries[0], samples: [] };
      file.setExtractionOptions(t.id, null, { nbSamples: 1e6 });
    }
    file.start();
  };
  file.onSamples = (id, _user, samples) => tracks[id].samples.push(...samples);
  buffer.fileStart = 0;
  file.appendBuffer(buffer);
  file.flush();
  if (error) throw new Error(error);
  return Object.values(tracks);
}
function boxBody(box) {
  const ds = new DataStream(undefined, 0, DataStream.BIG_ENDIAN);
  box.write(ds);
  return new Uint8Array(ds.buffer, 8); // without the box header
}
const hex = (n) => n.toString(16).padStart(2, '0');

// Recorded audio as encoded chunks plus its decoder config. MP4 recordings
// (Safari, recent Chrome) are copied as they are; WebM ones are re-encoded
// once to AAC, or Opus where AAC is not available. Only the small voice
// track is ever encoded.
async function voiceTrack(buffer, type) {
  if (/mp4/.test(type)) {
    const a = demux(buffer).find((t) => t.info.type === 'audio' || t.info.audio);
    if (!a) throw new Error('no audio track in the recording');
    const isAac = /^mp4a/.test(a.entry.type);
    const description = isAac ? a.entry.esds.esd.descs[0].descs[0].data : undefined;
    return {
      codec: isAac ? 'aac' : 'opus',
      sampleRate: a.info.audio.sample_rate,
      channels: a.info.audio.channel_count,
      chunks: a.samples.map((s) => ({ data: s.data, ts: s.dts / a.timescale, dur: s.duration / a.timescale })),
      meta: { decoderConfig: { codec: isAac ? 'mp4a.40.2' : 'opus', sampleRate: a.info.audio.sample_rate,
        numberOfChannels: a.info.audio.channel_count, description } },
    };
  }
  if (!window.AudioEncoder) throw new Error('this browser cannot convert ' + type);
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const pcm = await ctx.decodeAudioData(buffer.slice(0));
  ctx.close();
  const sampleRate = pcm.sampleRate;
  let codec = 'mp4a.40.2';
  const cfg = (c) => ({ codec: c, sampleRate, numberOfChannels: 1, bitrate: 96000 });
  if (!(await AudioEncoder.isConfigSupported(cfg(codec))).supported) codec = 'opus';
  const out = { codec: codec === 'opus' ? 'opus' : 'aac', sampleRate: codec === 'opus' ? 48000 : sampleRate, channels: 1, chunks: [], meta: null };
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      out.chunks.push({ data, ts: chunk.timestamp / 1e6, dur: (chunk.duration || 0) / 1e6 });
      if (meta?.decoderConfig && !out.meta) out.meta = { decoderConfig: meta.decoderConfig };
    },
    error: (e) => log('encoder', e),
  });
  enc.configure(cfg(codec));
  const mono = pcm.getChannelData(0);
  for (let i = 0; i < mono.length; i += 1024) {
    const frame = mono.subarray(i, i + 1024);
    enc.encode(new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: frame.length, numberOfChannels: 1,
      timestamp: Math.round((i / sampleRate) * 1e6), data: frame }));
  }
  await enc.flush();
  enc.close();
  if (codec === 'opus') out.sampleRate = out.meta?.decoderConfig?.sampleRate || 48000;
  return out;
}

async function mergeVoice(videoBuffer, voiceBuffer, voiceType) {
  const v = demux(videoBuffer).find((t) => t.info.type === 'video' || t.info.video);
  const a = await voiceTrack(voiceBuffer, voiceType);
  const voiceLength = Math.min(MAX_SECONDS, a.chunks.reduce((s, c) => s + c.dur, 0));
  const avcC = v.entry.avcC;
  const muxer = new Mp4Muxer.Muxer({
    target: new Mp4Muxer.ArrayBufferTarget(),
    video: { codec: 'avc', width: v.info.video.width, height: v.info.video.height },
    audio: { codec: a.codec, numberOfChannels: a.channels, sampleRate: a.sampleRate },
    fastStart: 'in-memory', // regular MP4 with the index first: plays and saves to Photos everywhere
    firstTimestampBehavior: 'offset',
  });
  const videoMeta = { decoderConfig: {
    codec: `avc1.${hex(avcC.AVCProfileIndication)}${hex(avcC.profile_compatibility)}${hex(avcC.AVCLevelIndication)}`,
    codedWidth: v.info.video.width, codedHeight: v.info.video.height, description: boxBody(avcC) } };
  // Loop the clip by repeating its compressed frames on the timeline until
  // the voice ends. Each loop starts on the clip's first frame, a keyframe.
  const ts = v.timescale;
  const clipLength = v.samples.reduce((s, x) => s + x.duration, 0) / ts;
  let frames = 0;
  outer: for (let loop = 0; ; loop++) {
    for (const s of v.samples) {
      const t = loop * clipLength + s.dts / ts;
      if (frames > 0 && t >= voiceLength) break outer;
      muxer.addVideoChunkRaw(s.data, s.is_sync ? 'key' : 'delta', Math.round(t * 1e6), Math.round((s.duration / ts) * 1e6),
        frames === 0 ? videoMeta : undefined, Math.round(((s.cts - s.dts) / ts) * 1e6));
      frames++;
    }
  }
  let first = true;
  for (const c of a.chunks) {
    if (c.ts - a.chunks[0].ts >= MAX_SECONDS) break;
    muxer.addAudioChunkRaw(c.data, 'key', Math.round(c.ts * 1e6), Math.round(c.dur * 1e6), first ? a.meta : undefined);
    first = false;
  }
  muxer.finalize();
  log(`voice ${voiceLength.toFixed(2)} s (${a.codec}, ${a.sampleRate} Hz), clip ${clipLength.toFixed(2)} s, ${frames} frames copied`);
  return new Blob([muxer.target.buffer], { type: 'video/mp4' });
}

// ---------- 5. save or share ----------
$('b-save').onclick = () => save();
async function save() {
  if (savesLeft() === 0) return paintSaves();
  const { blob, name } = state.result;
  const file = new File([blob], name, { type: 'video/mp4' });
  useSave(+1); // the real build reserves the save on the server first
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      // iPhone: the share sheet has "Save Video", which goes to Photos.
      await navigator.share({ files: [file] });
      done(true);
    } catch (e) {
      if (e.name === 'AbortError') {
        useSave(-1); // cancelled: the save is given back
        log('share cancelled, save given back');
      } else {
        log('share failed', e.name, e.message);
        download(file);
      }
    }
  } else {
    download(file);
  }
}
function download(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  done(false);
}
function done(shared) {
  $('done-sub').textContent = shared
    ? 'Check your camera roll, or see it in the app you shared it to.'
    : 'Your video was downloaded to this device.';
  show('s-done');
}

$('b-reset').onclick = () => { try { localStorage.removeItem('saves'); } catch {} paintSaves(); log('save counter reset'); };
paintSaves();
log(`MediaRecorder ${window.MediaRecorder ? 'yes' : 'no'}, records as ${pickMime() || 'default'}, ` +
    `share files ${!!navigator.canShare}, AudioEncoder ${!!window.AudioEncoder}`);
