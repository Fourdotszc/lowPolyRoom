// Copies her voice from the synth's repository (github.com/Fourdotszc/Deepseek-Chan_Synth) into this one:
// the engine that sings a score (app/src/engine -> src/voice/engine) and the voice model (app/public/models ->
// public/voice; only the renderer: scores are written by the host, the page never needs the performance model).
// Run it after the synth's engine or model changed:  npm run sync-voice -- /path/to/Deepseek-Chan_Synth
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = resolve(fileURLToPath(new URL('..', import.meta.url)));
const synth = resolve(process.argv[2] || join(web, '..', '..', 'Deepseek-Chan_Synth'));
if (!existsSync(join(synth, 'app', 'src', 'engine', 'score.js'))) {
  console.error(`no synth repository at ${synth} (give its path: npm run sync-voice -- /path/to/Deepseek-Chan_Synth)`);
  process.exit(1);
}
const copy = (from, to, names) => {
  mkdirSync(join(web, to), { recursive: true });
  for (const n of names) { copyFileSync(join(synth, from, n), join(web, to, n)); console.log(`${to}/${n}`); }
};
copy('app/src/engine', 'src/voice/engine', ['curve.js', 'dsp.js', 'engine.js', 'score.js']);
copy('app/public/models', 'public/voice', ['renderer.onnx', 'meta.json']);
