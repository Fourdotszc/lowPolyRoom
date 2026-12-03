// Runs Binomial's basisu encoder (its official WASI build) with Node's WASI, so nothing has to be installed:
//   node scripts/basisu_wasi.mjs <work dir> <basisu arguments...>      (file names in the arguments: inside <work dir>)
// The .wasm comes from github.com/BinomialLLC/basis_universal (bin/basisu_st.wasm, Apache-2.0); where it is:
// BASISU_WASM, default D:/tools/basisu/basisu_st.wasm. Used by scripts/fish_ktx2.py.
import { readFile } from 'node:fs/promises';
import { WASI } from 'node:wasi';

const [work, ...args] = process.argv.slice(2);
const wasi = new WASI({ version: 'preview1', args: ['basisu', ...args], preopens: { '.': work }, returnOnExit: true });
const wasm = process.env.BASISU_WASM || 'D:/tools/basisu/basisu_st.wasm';
const instance = await WebAssembly.instantiate(await WebAssembly.compile(await readFile(wasm)), wasi.getImportObject());
process.exitCode = wasi.start(instance);
