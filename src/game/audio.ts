import { EngineSoundType } from './types';

export class CrashAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineOsc1: OscillatorNode | null = null;
  private engineOsc2: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  private hornOsc1: OscillatorNode | null = null;
  private hornOsc2: OscillatorNode | null = null;
  private hornGain: GainNode | null = null;

  private skidGain: GainNode | null = null;
  private skidFilter: BiquadFilterNode | null = null;
  private scrapeGain: GainNode | null = null;
  private scrapeFilter: BiquadFilterNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private unlocked = false;

  public unlock() {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      this.ctx = new AudioCtx();
    } catch {
      return;
    }
    this.unlocked = true;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 0.42;
    this.masterGain.connect(this.ctx.destination);

    // Reusable 2s white noise buffer
    const len = this.ctx.sampleRate * 2;
    this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    // Engine loop
    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 180;
    this.engineFilter.Q.value = 3.2;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0.0;

    this.engineOsc1 = this.ctx.createOscillator();
    this.engineOsc1.type = 'sawtooth';
    this.engineOsc1.frequency.value = 55;

    this.engineOsc2 = this.ctx.createOscillator();
    this.engineOsc2.type = 'triangle';
    this.engineOsc2.frequency.value = 110;

    const osc2Gain = this.ctx.createGain();
    osc2Gain.gain.value = 0.38;

    this.engineOsc1.connect(this.engineFilter);
    this.engineOsc2.connect(osc2Gain);
    osc2Gain.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);
    this.engineOsc1.start();
    this.engineOsc2.start();

    // Dual-tone Horn (car horn / heavy diesel air horn)
    this.hornGain = this.ctx.createGain();
    this.hornGain.gain.value = 0;
    const hornFilter = this.ctx.createBiquadFilter();
    hornFilter.type = 'lowpass';
    hornFilter.frequency.value = 1400;
    this.hornOsc1 = this.ctx.createOscillator();
    this.hornOsc2 = this.ctx.createOscillator();
    this.hornOsc1.type = 'sawtooth';
    this.hornOsc2.type = 'sawtooth';
    this.hornOsc1.frequency.value = 415;
    this.hornOsc2.frequency.value = 523;
    this.hornOsc1.connect(hornFilter);
    this.hornOsc2.connect(hornFilter);
    hornFilter.connect(this.hornGain);
    this.hornGain.connect(this.masterGain);
    this.hornOsc1.start();
    this.hornOsc2.start();

    // Tire screech loop
    const skidSrc = this.ctx.createBufferSource();
    skidSrc.buffer = this.noiseBuffer;
    skidSrc.loop = true;
    this.skidFilter = this.ctx.createBiquadFilter();
    this.skidFilter.type = 'bandpass';
    this.skidFilter.frequency.value = 1400;
    this.skidFilter.Q.value = 8.5;
    this.skidGain = this.ctx.createGain();
    this.skidGain.gain.value = 0;
    skidSrc.connect(this.skidFilter);
    this.skidFilter.connect(this.skidGain);
    this.skidGain.connect(this.masterGain);
    skidSrc.start();

    // Metal scrape loop
    const scrapeSrc = this.ctx.createBufferSource();
    scrapeSrc.buffer = this.noiseBuffer;
    scrapeSrc.loop = true;
    this.scrapeFilter = this.ctx.createBiquadFilter();
    this.scrapeFilter.type = 'bandpass';
    this.scrapeFilter.frequency.value = 2600;
    this.scrapeFilter.Q.value = 5.5;
    this.scrapeGain = this.ctx.createGain();
    this.scrapeGain.gain.value = 0;
    scrapeSrc.connect(this.scrapeFilter);
    this.scrapeFilter.connect(this.scrapeGain);
    this.scrapeGain.connect(this.masterGain);
    scrapeSrc.start();
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.safeSetTarget(this.masterGain.gain, muted ? 0 : 0.42, this.ctx.currentTime, 0.04);
    }
  }

  public setHorn(active: boolean, isHeavy: boolean) {
    if (!this.ctx || !this.hornGain || !this.hornOsc1 || !this.hornOsc2) return;
    const t = this.ctx.currentTime;
    if (isHeavy) {
      this.safeSetTarget(this.hornOsc1.frequency, 146, t, 0.02);
      this.safeSetTarget(this.hornOsc2.frequency, 185, t, 0.02);
    } else {
      this.safeSetTarget(this.hornOsc1.frequency, 415, t, 0.02);
      this.safeSetTarget(this.hornOsc2.frequency, 523, t, 0.02);
    }
    this.safeSetTarget(this.hornGain.gain, active && !this.muted ? (isHeavy ? 0.28 : 0.18) : 0, t, 0.03);
  }

  private safeSetTarget(param: AudioParam | null | undefined, value: number, time: number, tc: number) {
    if (!param || !Number.isFinite(value) || !Number.isFinite(time) || !Number.isFinite(tc)) return;
    this.safeSetTarget(param, value, time, tc);
  }

  public updateContinuous(
    rpmRatio: number,
    throttle: number,
    skidIntensity: number,
    scrapeIntensity: number,
    isPlaying: boolean,
    engineDamage: number,
    slowMoFactor: number,
    soundType: EngineSoundType,
    engineStalled = false
  ) {
    if (!this.ctx || !this.engineGain || !this.engineOsc1 || !this.engineOsc2 || !this.engineFilter) return;
    rpmRatio = Number.isFinite(rpmRatio) ? Math.max(0, Math.min(1.5, rpmRatio)) : 0;
    throttle = Number.isFinite(throttle) ? Math.max(0, Math.min(1, throttle)) : 0;
    skidIntensity = Number.isFinite(skidIntensity) ? Math.max(0, Math.min(1, skidIntensity)) : 0;
    scrapeIntensity = Number.isFinite(scrapeIntensity) ? Math.max(0, Math.min(1, scrapeIntensity)) : 0;
    engineDamage = Number.isFinite(engineDamage) ? Math.max(0, Math.min(1, engineDamage)) : 0;
    slowMoFactor = Number.isFinite(slowMoFactor) ? Math.max(0.1, Math.min(2, slowMoFactor)) : 1;
    const t = this.ctx.currentTime;
    const pitchScale = 0.48 + slowMoFactor * 0.52;

    let baseFreq = 54;
    let maxFreq = 225;
    let ratio2 = 2.0;
    let baseFilter = 170;
    if (soundType === 'diesel') {
      baseFreq = 32;
      maxFreq = 128;
      ratio2 = 1.5;
      baseFilter = 120;
    } else if (soundType === 'v8') {
      baseFreq = 42;
      maxFreq = 185;
      ratio2 = 1.33;
      baseFilter = 155;
    } else if (soundType === 'v6') {
      baseFreq = 60;
      maxFreq = 265;
      ratio2 = 1.5;
      baseFilter = 210;
    } else if (soundType === 'turbo') {
      baseFreq = 64;
      maxFreq = 285;
      ratio2 = 2.01;
      baseFilter = 230;
    }

    const freq = (baseFreq + rpmRatio * (maxFreq - baseFreq)) * pitchScale;
    const stutter = engineDamage > 0.52 ? 1 - Math.sin(t * 28) * 0.16 * engineDamage : 1;

    this.safeSetTarget(this.engineOsc1.frequency, freq * stutter, t, 0.03);
    this.safeSetTarget(this.engineOsc2.frequency, freq * ratio2 * stutter, t, 0.03);
    this.safeSetTarget(this.engineFilter.frequency, (baseFilter + rpmRatio * 980 + throttle * 450) * pitchScale, t, 0.05);

    const engVol =
      isPlaying && !engineStalled
        ? (0.09 + throttle * 0.085 + rpmRatio * 0.075) * (1 - engineDamage * 0.25)
        : 0;
    this.safeSetTarget(this.engineGain.gain, engVol, t, 0.05);

    if (this.skidGain && this.skidFilter) {
      const clampedSkid = Math.min(1, Math.max(0, skidIntensity));
      this.safeSetTarget(this.skidFilter.frequency, (1150 + clampedSkid * 620) * pitchScale, t, 0.04);
      this.safeSetTarget(this.skidGain.gain, isPlaying ? clampedSkid * 0.16 : 0, t, 0.04);
    }

    if (this.scrapeGain && this.scrapeFilter) {
      const clampedScrape = Math.min(1, Math.max(0, scrapeIntensity));
      this.safeSetTarget(this.scrapeFilter.frequency, (1900 + Math.sin(t * 37) * 550) * pitchScale, t, 0.02);
      this.safeSetTarget(this.scrapeGain.gain, isPlaying ? clampedScrape * 0.24 : 0, t, 0.03);
    }
  }

  public playTurboFlutter() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const t = this.ctx.currentTime;
    for (let i = 0; i < 4; i++) {
      const delay = i * 0.058;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const f = this.ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.setValueAtTime(2400 - i * 320, t + delay);
      f.Q.value = 6.5;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.09 * (1 - i * 0.2), t + delay);
      g.gain.exponentialRampToValueAtTime(0.001, t + delay + 0.052);
      src.connect(f);
      f.connect(g);
      g.connect(this.masterGain);
      src.start(t + delay, Math.random() * 0.5, 0.08);
    }
  }

  public playGearShift() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(620, t);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    src.connect(f);
    f.connect(g);
    g.connect(this.masterGain);
    src.start(t, Math.random() * 0.5, 0.1);
  }

  public playWheelSnap() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(680, t);
    osc.frequency.exponentialRampToValueAtTime(95, t + 0.16);
    g.gain.setValueAtTime(0.28, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.2);
  }

  public playImpact(severity: number, withGlass = false) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const t = this.ctx.currentTime;
    const s = Math.min(1.25, Math.max(0.12, severity));

    const sub = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(115 + s * 40, t);
    sub.frequency.exponentialRampToValueAtTime(26, t + 0.2 + s * 0.24);
    subGain.gain.setValueAtTime(0.58 * s, t);
    subGain.gain.exponentialRampToValueAtTime(0.001, t + 0.26 + s * 0.26);
    sub.connect(subGain);
    subGain.connect(this.masterGain);
    sub.start(t);
    sub.stop(t + 0.58);

    const crunch = this.ctx.createBufferSource();
    crunch.buffer = this.noiseBuffer;
    const cFilter = this.ctx.createBiquadFilter();
    cFilter.type = 'lowpass';
    cFilter.frequency.setValueAtTime(900 + s * 2800, t);
    cFilter.frequency.exponentialRampToValueAtTime(240, t + 0.26 + s * 0.36);
    const cGain = this.ctx.createGain();
    cGain.gain.setValueAtTime(0.70 * s, t);
    cGain.gain.exponentialRampToValueAtTime(0.001, t + 0.28 + s * 0.40);
    crunch.connect(cFilter);
    cFilter.connect(cGain);
    cGain.connect(this.masterGain);
    crunch.start(t, Math.random() * 0.8, 0.72);

    const ring = this.ctx.createOscillator();
    const ringGain = this.ctx.createGain();
    ring.type = 'triangle';
    ring.frequency.setValueAtTime(340 + Math.random() * 240, t);
    ring.frequency.exponentialRampToValueAtTime(135, t + 0.28);
    ringGain.gain.setValueAtTime(0.14 * s, t);
    ringGain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    ring.connect(ringGain);
    ringGain.connect(this.masterGain);
    ring.start(t);
    ring.stop(t + 0.32);

    if (withGlass) {
      for (let i = 0; i < 4; i++) {
        const delay = i * 0.032 + Math.random() * 0.025;
        const gSrc = this.ctx.createBufferSource();
        gSrc.buffer = this.noiseBuffer;
        const gFilter = this.ctx.createBiquadFilter();
        gFilter.type = 'highpass';
        gFilter.frequency.setValueAtTime(3200 + Math.random() * 2800, t + delay);
        const gGain = this.ctx.createGain();
        gGain.gain.setValueAtTime(0.24 * s, t + delay);
        gGain.gain.exponentialRampToValueAtTime(0.001, t + delay + 0.14 + Math.random() * 0.14);
        gSrc.connect(gFilter);
        gFilter.connect(gGain);
        gGain.connect(this.masterGain);
        gSrc.start(t + delay, Math.random() * 1.2, 0.32);
      }
    }
  }

  public playSuspensionThud(intensity: number) {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const v = Math.min(1, Math.max(0.1, intensity));
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(92, t);
    osc.frequency.exponentialRampToValueAtTime(36, t + 0.14);
    g.gain.setValueAtTime(0.32 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.18);
  }

  public dispose() {
    try {
      this.engineOsc1?.stop();
      this.engineOsc2?.stop();
      this.hornOsc1?.stop();
      this.hornOsc2?.stop();
      this.ctx?.close();
    } catch {
      // ignore
    }
    this.ctx = null;
    this.unlocked = false;
  }
}
