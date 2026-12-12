/**
 * The sound switch (the "声音" button): off until the viewer turns it on. Browsers only let a page make sound after
 * a click, and her voice (voice/voice.js: onnxruntime + the voice model, ~7 MB over the wire) is only downloaded then.
 *
 * `play(score)`: sings a score the host sent (voice/engine/score.js), if the sound is on and the page is in front.
 * The choice is remembered (localStorage): next visit the sound comes back with the first click anywhere.
 */
const KEY = 'fish-sound';

// what she says when the sound is turned on, so the viewer hears that it works (a score written by the synth)
const HELLO = {
  units: [
    { ph: 'o', n: 18, f0: [-3.53, -1.91, -1.36, -2.85], ld: [-23.6, -14, -22.8] },
    { ph: 'j', n: 13, f0: [-4.11, -1.62, 0.11, 2.04], ld: [-37.7, -30.2, -17.7] },
    { ph: 'in', n: 10, f0: [2.89, 3.21, 3.16, 2.62], ld: [-17.5, -18.5, -23.1] },
    { ph: 'j', n: 15, f0: [1.82, 2.85, 4, 4.62], ld: [-32.4, -18.3, -14.1] },
    { ph: 'in', n: 16, f0: [4.65, 3.79, 2.76, 3.09], ld: [-16.6, -22.4, -34.8] },
  ],
  seed: 1,
};

export function createSound(button) {
  let on = false, audio = null, voice = null, loading = null;
  const remembered = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
  const remember = (v) => { try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* private mode */ } };
  function show(text) {
    if (!button) return;
    button.textContent = text || (on ? '🔊 声音' : '🔇 声音');
    button.classList.toggle('on', on);
  }

  /** Has to be called from a click (or a key): that is when the browser lets the page start its sound. */
  async function turnOn({ hello = true } = {}) {
    if (on || loading) return;
    try {
      audio ||= new (window.AudioContext || window.webkitAudioContext)();
      const resumed = audio.resume();            // started inside the click, before anything is awaited
      show('🔊 加载中…');
      loading = Promise.all([resumed, voice || import('../voice/voice.js').then((m) => m.createVoice(audio))]);
      [, voice] = await loading;
      on = true;
      remember(true);
      if (hello) voice.sing(HELLO);
    } catch (error) {
      console.warn('[sound] her voice could not be loaded', error);
      voice = null;
    } finally {
      loading = null;
      show();
    }
  }
  function turnOff() {
    on = false;
    remember(false);
    audio?.suspend();
    show();
  }

  button?.addEventListener('click', () => (on ? turnOff() : turnOn()));
  // it was on last time: back on with the first click or key anywhere (without the hello)
  if (remembered()) {
    const first = () => {
      window.removeEventListener('pointerdown', first, true);
      window.removeEventListener('keydown', first, true);
      if (!on && remembered()) turnOn({ hello: false });
    };
    window.addEventListener('pointerdown', first, true);
    window.addEventListener('keydown', first, true);
  }
  show();

  return {
    get on() { return on; },
    turnOn, turnOff,
    /**
     * A score from the host. Not sung while the sound is off or the page is in a background tab.
     * Resolves to the seconds that are sung (0: nothing).
     */
    async play(score) {
      if (!on || !voice || document.hidden) return 0;
      try { return await voice.sing(score); } catch (error) { console.warn('[sound]', error); return 0; }
    },
  };
}
