import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const [videoIn, proofPath, videoOut] = process.argv.slice(2);
if (!videoIn || !proofPath || !videoOut) {
  console.error('Usage: node scripts/mix-walkthrough-sfx.mjs <in.mp4> <proof.json> <out.mp4>');
  process.exit(1);
}

const tmpDir = '/tmp/pulse402-sfx';
execFileSync('mkdir', ['-p', tmpDir]);

const cue = (name, filter, dur) => {
  const out = join(tmpDir, `${name}.wav`);
  execFileSync('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', filter,
    '-t', String(dur),
    '-ar', '48000', '-ac', '2',
    out,
  ]);
  return out;
};

// Procedural one-shots (no external audio assets required)
const swosh = cue('swosh', 'anoisesrc=color=pink:amplitude=0.35,bandpass=f=900:w=1.4,afade=t=in:d=0.04,afade=t=out:st=0.09:d=0.14', 0.24);
const click = cue('click', 'sine=f=540:beep_factor=0.35,asetrate=48000*1.6,aresample=48000,afade=t=out:d=0.045', 0.05);
const alert402 = cue('alert402', 'sine=f=740,afade=t=in:d=0.01,afade=t=out:st=0.08:d=0.09', 0.18);
const chime = cue('chime', 'sine=f=880,afade=t=in:d=0.015,afade=t=out:st=0.12:d=0.26', 0.4);

const proof = existsSync(proofPath) ? JSON.parse(readFileSync(proofPath, 'utf8')) : { beats: [] };
const beats = Array.isArray(proof.beats) ? proof.beats : [];

const events = beats.map((b) => {
  const tMs = Math.max(0, Number(b.ms) || 0);
  const name = String(b.name || '').toLowerCase();
  if (name.includes('premise') || name.includes('close') || name.includes('gateway')) return { tMs, file: swosh, gain: 0.75 };
  if (name.includes('402')) return { tMs, file: alert402, gain: 0.55 };
  if (name.includes('retry') || name.includes('explorer')) return { tMs, file: chime, gain: 0.65 };
  return { tMs, file: click, gain: 0.7 };
});

// Add a couple of extra click/swosh accents around the live burst window
const burstMs = beats.find((b) => String(b.name || '').toLowerCase().includes('pay on aevum'))?.ms;
if (typeof burstMs === 'number') {
  events.push({ tMs: burstMs + 900, file: click, gain: 0.65 });
  events.push({ tMs: burstMs + 3800, file: chime, gain: 0.7 });
}

const inputs = ['-i', videoIn];
const filters = [];
const mixInputs = [];

events.forEach((ev, idx) => {
  const inputIdx = idx + 1;
  inputs.push('-i', ev.file);
  const label = `s${idx}`;
  filters.push(`[${inputIdx}:a]volume=${ev.gain},adelay=${ev.tMs}|${ev.tMs}[${label}]`);
  mixInputs.push(`[${label}]`);
});

const bgmPath = join(process.cwd(), 'assets', 'bgm.mp3');
let mapAudio = '[sfx]';
if (existsSync(bgmPath)) {
  const bgmIdx = inputs.length / 2;
  inputs.push('-stream_loop', '-1', '-i', bgmPath);
  filters.push(`[${bgmIdx}:a]volume=0.12[bgm]`);
  filters.push(`${mixInputs.join('')}amix=inputs=${mixInputs.length},volume=${Math.max(1, 18)}[sfx]`);
  filters.push('[sfx][bgm]amix=inputs=2[aout]');
  mapAudio = '[aout]';
} else if (mixInputs.length > 0) {
  filters.push(`${mixInputs.join('')}amix=inputs=${mixInputs.length}[sfx]`);
} else {
  const silIdx = inputs.length / 2;
  inputs.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
  mapAudio = `${silIdx}:a`;
}

execFileSync('ffmpeg', [
  '-v', 'error', '-y',
  ...inputs,
  ...(filters.length ? ['-filter_complex', filters.join(';')] : []),
  '-map', '0:v:0',
  '-map', mapAudio,
  '-c:v', 'copy',
  '-af', 'alimiter=limit=0.89', '-c:a', 'aac', '-b:a', '192k',
  '-shortest',
  '-movflags', '+faststart',
  videoOut,
]);
console.log(`Mixed ${events.length} SFX cues into ${videoOut}`);
