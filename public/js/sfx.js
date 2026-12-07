// Soundboard-Effekte, komplett mit Web Audio synthetisiert (keine Dateien, kein Internet).
export function playSfx(ctx, name, volume = 0.8) {
  const out = ctx.createGain(); out.gain.value = volume; out.connect(ctx.destination);
  const t0 = ctx.currentTime + 0.02;
  const noise = (dur) => {
    const b = ctx.createBuffer(1, ctx.sampleRate * dur, ctx.sampleRate); const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const s = ctx.createBufferSource(); s.buffer = b; return s;
  };
  const tone = (type, f, at, dur, vol, glideTo) => {
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t0 + at);
    if (glideTo) o.frequency.linearRampToValueAtTime(glideTo, t0 + at + dur);
    g.gain.setValueAtTime(0, t0 + at); g.gain.linearRampToValueAtTime(vol, t0 + at + 0.02);
    g.gain.setValueAtTime(vol, t0 + at + dur * 0.7); g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
    o.connect(g).connect(out); o.start(t0 + at); o.stop(t0 + at + dur + 0.05);
    return o;
  };

  if (name === 'drumroll') {
    // Snare-Wirbel 3 s mit Crescendo + Becken am Ende
    const len = 3;
    for (let t = 0; t < len; t += 0.045) {
      const s = noise(0.05); const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8;
      const g = ctx.createGain(); const v = 0.15 + 0.6 * (t / len) + (Math.random() * 0.08);
      g.gain.setValueAtTime(v, t0 + t); g.gain.exponentialRampToValueAtTime(0.001, t0 + t + 0.05);
      s.connect(f).connect(g).connect(out); s.start(t0 + t);
    }
    const c = noise(1.6); const hf = ctx.createBiquadFilter(); hf.type = 'highpass'; hf.frequency.value = 5000;
    const cg = ctx.createGain(); cg.gain.setValueAtTime(0.9, t0 + len); cg.gain.exponentialRampToValueAtTime(0.001, t0 + len + 1.6);
    c.connect(hf).connect(cg).connect(out); c.start(t0 + len);
    tone('sine', 60, len, 0.5, 0.9, 40);
  }

  if (name === 'fanfare') {
    // Blechbläser-Fanfare + Applaus-Rauschen
    const notes = [[392, 0, .18], [392, .2, .12], [392, .34, .12], [523.25, .5, .5], [392, 1.05, .18], [523.25, 1.25, .18], [659.25, 1.45, .9]];
    for (const [f, at, d] of notes) { tone('sawtooth', f, at, d, 0.18); tone('square', f * 2, at, d, 0.04); }
    for (let i = 0; i < 260; i++) {
      const at = 1.6 + Math.random() * 3; const s = noise(0.03); const f = ctx.createBiquadFilter();
      f.type = 'bandpass'; f.frequency.value = 900 + Math.random() * 2500; f.Q.value = 1.5;
      const g = ctx.createGain(); const env = Math.min(1, (at - 1.6) * 2) * Math.max(0, 1 - (at - 3.6));
      g.gain.setValueAtTime(0.5 * env + 0.05, t0 + at); g.gain.exponentialRampToValueAtTime(0.001, t0 + at + 0.03);
      s.connect(f).connect(g).connect(out); s.start(t0 + at);
    }
  }

  if (name === 'gong') {
    // Durchsage-Gong (Ding-Dong) mit Obertönen
    for (const [f, at] of [[659.25, 0], [523.25, 0.75]]) {
      for (const [m, v] of [[1, .35], [2.01, .12], [3.02, .06]]) {
        const o = ctx.createOscillator(); const g = ctx.createGain(); o.type = 'sine'; o.frequency.value = f * m;
        g.gain.setValueAtTime(0, t0 + at); g.gain.linearRampToValueAtTime(v, t0 + at + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 2.4);
        o.connect(g).connect(out); o.start(t0 + at); o.stop(t0 + at + 2.5);
      }
    }
  }

  if (name === 'trombone') {
    // Sad Trombone: wah wah wah waaaah
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1200; f.connect(out);
    const seq = [[311, 0, .45], [293.7, .5, .45], [277.2, 1, .45], [261.6, 1.5, 1.4]];
    for (const [fr, at, d] of seq) {
      const o = ctx.createOscillator(); const g = ctx.createGain(); o.type = 'sawtooth';
      o.frequency.setValueAtTime(fr, t0 + at);
      if (d > 1) { const lfo = ctx.createOscillator(); const lg = ctx.createGain(); lfo.frequency.value = 6; lg.gain.value = 7; lfo.connect(lg).connect(o.frequency); lfo.start(t0 + at + 0.3); lfo.stop(t0 + at + d); }
      g.gain.setValueAtTime(0, t0 + at); g.gain.linearRampToValueAtTime(0.25, t0 + at + 0.05); g.gain.exponentialRampToValueAtTime(0.001, t0 + at + d);
      o.connect(g).connect(f); o.start(t0 + at); o.stop(t0 + at + d + 0.05);
    }
  }
}
