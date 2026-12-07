// The sound of Work's alerts, Chat's and its terminals' alike: a soft two-note chime (Web Audio; no
// file). Asking for approval: rising.
let audio;
export function chime(rising) {
  try {
    audio ||= new AudioContext();
    const now = audio.currentTime;
    (rising ? [660, 880] : [880, 660]).forEach((f, i) => {
      const o = audio.createOscillator(); const g = audio.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const t = now + i * 0.14;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.12, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.5);
    });
  } catch {}
}
