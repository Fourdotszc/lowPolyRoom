import * as ort from 'onnxruntime-web/wasm';
import { Engine } from './engine/engine.js';
import { cleanScore } from './engine/score.js';

/**
 * Her voice: sings a score (the few hundred bytes the host sends with a line of hers: every note's length, pitch
 * and loudness points, see engine/score.js) with the same voice model as the synth she comes from
 * (github.com/Fourdotszc/Deepseek-Chan_Synth). Every page sings the same score, so everybody hears the same call.
 *
 * This module is only loaded once the viewer turned the sound on (fish/sound.js): it brings onnxruntime's wasm
 * (15 MB, 4 MB gzipped) and the voice model (public/voice/renderer.onnx, 3 MB) with it.
 *
 * engine/ and public/voice/ are copies from the synth's repository: `npm run sync-voice` (scripts/sync-voice.mjs).
 */
ort.env.wasm.numThreads = 1;   // threads need cross-origin isolation headers, which GitHub Pages can't send

const VOLUME = 0.7;

/** `audio`: an AudioContext that is already allowed to play (made in a click). */
export async function createVoice(audio) {
  // only the renderer: scores come from the host, this page never writes one
  const eng = await Engine.load(ort, `${import.meta.env.BASE_URL}voice/`, null, { perform: false });
  const out = audio.createGain();
  out.gain.value = VOLUME;
  out.connect(audio.destination);
  let playing = null, turn = 0;

  return {
    /**
     * Sings a score; a call still sounding is cut off. What came over the network is checked first (cleanScore:
     * known notes, values in range, a few seconds at most): anything else is not sung. Returns its seconds, or 0.
     */
    async sing(raw) {
      const score = cleanScore(raw, eng.meta);
      if (!score) return 0;
      const mine = ++turn;
      const wave = await eng.sing(score);
      if (mine !== turn || audio.state !== 'running') return 0;   // a newer call came while this one was made
      if (playing) { try { playing.stop(); } catch { /* already over */ } }
      const buffer = audio.createBuffer(1, wave.length, eng.meta.sr);
      buffer.copyToChannel(wave, 0);
      const src = audio.createBufferSource();
      src.buffer = buffer;
      src.connect(out);
      src.onended = () => { if (playing === src) playing = null; };
      src.start();
      playing = src;
      return buffer.duration;
    },
  };
}
