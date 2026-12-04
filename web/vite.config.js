import { defineConfig } from 'vite';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * What public/fish keeps for the scripts but the viewer never loads (left out of the build, ~230 MB):
 * - the new character's grid atlases (new_*.webp, new_*_hi.webp): the viewer plays the packed KTX2 ones
 *   (scripts/fish_ktx2.py); her normal maps it reads are the packed ones (*_n_pack.webp);
 * - the normal maps those are packed from (*_n_ai.webp, new_idle_n.webp) and the clip review page.
 * The old characters (?fish=old, ?fish=h3) only have grid atlases: those stay.
 */
const UNUSED = [/^new_.*\.webp$/, /_n_ai\.webp$/, /^review\.html$/];
const KEEP = [/_n_pack\.webp$/];

function leaveOutUnused() {
  let outDir = 'dist';
  return {
    name: 'leave-out-unused-fish-files',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    closeBundle() {
      const dir = join(outDir, 'fish');
      let n = 0, bytes = 0;
      for (const name of readdirSync(dir)) {
        if (!UNUSED.some((r) => r.test(name)) || KEEP.some((r) => r.test(name))) continue;
        bytes += statSync(join(dir, name)).size;
        rmSync(join(dir, name));
        n++;
      }
      console.log(`[build] left out ${n} unused fish files (${(bytes / 2 ** 20).toFixed(0)} MB)`);
    },
  };
}

export default defineConfig({
  base: './',
  server: { port: 5173, strictPort: true, host: '127.0.0.1' },
  build: { chunkSizeWarningLimit: 1200 },
  plugins: [leaveOutUnused()],
});
