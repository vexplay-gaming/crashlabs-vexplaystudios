import { LaneEstimate, ShadowPlanOutput, TrackedObject } from './types';

export const VIDEO_LEARNER_STORAGE_KEY = 'crashlab_2k19_learned_v1';

export type Situation2k19Kind = 'lead-close' | 'lead-follow' | 'curve' | 'merge-exit' | 'free-cruise';

export interface Learned2k19Event {
  situation: Situation2k19Kind;
  leadDistM: number | null;
  absCurvature: number;
  humanSpeedKmh: number;
  humanSteerDeg: number | null;
  headwaySec: number | null;
}

export interface Learned2k19Params {
  version: number;
  framesLearned: number;
  clipsLearned: string[];
  /** Learned car-following time headway in seconds (clamped 0.8 .. 2.6) */
  headwaySec: number;
  /** Learned lateral G comfort budget in curves (clamped 0.18 .. 0.55) */
  comfortLatG: number;
  /** Learned cruising pace multiplier relative to base limit (clamped 0.80 .. 1.20) */
  paceGain: number;
  /** Learned steering gain multiplier (clamped 0.65 .. 1.50) */
  steerGain: number;
  /** Learned steering zero-offset bias in degrees (clamped -3.0 .. 3.0) */
  steerBiasDeg: number;
  /** Running EMA of |humanSpeedKmh - shadowTargetSpeedKmh| */
  avgSpeedErrorKmh: number;
  /** Running EMA of |humanSteerDeg - shadowSteerDeg| */
  avgSteerErrorDeg: number;
  /** Representative surrounding+action snapshots learned from 2k19 */
  events: Learned2k19Event[];
  lastLesson: string;
}

export function defaultLearned2k19Params(): Learned2k19Params {
  return {
    version: 1,
    framesLearned: 0,
    clipsLearned: [],
    headwaySec: 1.5,
    comfortLatG: 0.32,
    paceGain: 1.0,
    steerGain: 1.0,
    steerBiasDeg: 0,
    avgSpeedErrorKmh: 0,
    avgSteerErrorDeg: 0,
    events: [
      {
        situation: 'free-cruise',
        leadDistM: null,
        absCurvature: 0.001,
        humanSpeedKmh: 105,
        humanSteerDeg: 0,
        headwaySec: 1.5,
      },
      {
        situation: 'lead-follow',
        leadDistM: 32,
        absCurvature: 0.0015,
        humanSpeedKmh: 92,
        humanSteerDeg: 0.2,
        headwaySec: 1.45,
      },
      {
        situation: 'lead-close',
        leadDistM: 14,
        absCurvature: 0.002,
        humanSpeedKmh: 58,
        humanSteerDeg: -0.3,
        headwaySec: 1.25,
      },
      {
        situation: 'curve',
        leadDistM: null,
        absCurvature: 0.0085,
        humanSpeedKmh: 78,
        humanSteerDeg: 3.4,
        headwaySec: 1.55,
      },
      {
        situation: 'merge-exit',
        leadDistM: 26,
        absCurvature: 0.004,
        humanSpeedKmh: 72,
        humanSteerDeg: 2.8,
        headwaySec: 1.35,
      },
    ],
    lastLesson: 'Seeded with 2k19 normal-driving & scenario priors',
  };
}

export function loadLearned2k19Params(): Learned2k19Params {
  try {
    const raw = localStorage.getItem(VIDEO_LEARNER_STORAGE_KEY);
    if (!raw) return defaultLearned2k19Params();
    const parsed = JSON.parse(raw) as Partial<Learned2k19Params>;
    if (!parsed || parsed.version !== 1) return defaultLearned2k19Params();
    const def = defaultLearned2k19Params();
    return {
      version: 1,
      framesLearned: Number.isFinite(parsed.framesLearned) ? Math.max(0, parsed.framesLearned!) : 0,
      clipsLearned: Array.isArray(parsed.clipsLearned) ? parsed.clipsLearned.slice(0, 20) : [],
      headwaySec: clamp(parsed.headwaySec ?? def.headwaySec, 0.8, 2.6),
      comfortLatG: clamp(parsed.comfortLatG ?? def.comfortLatG, 0.18, 0.55),
      paceGain: clamp(parsed.paceGain ?? def.paceGain, 0.8, 1.2),
      steerGain: clamp(parsed.steerGain ?? def.steerGain, 0.65, 1.5),
      steerBiasDeg: clamp(parsed.steerBiasDeg ?? def.steerBiasDeg, -3.0, 3.0),
      avgSpeedErrorKmh: Number.isFinite(parsed.avgSpeedErrorKmh) ? Math.max(0, parsed.avgSpeedErrorKmh!) : 0,
      avgSteerErrorDeg: Number.isFinite(parsed.avgSteerErrorDeg) ? Math.max(0, parsed.avgSteerErrorDeg!) : 0,
      events: Array.isArray(parsed.events) ? parsed.events.slice(0, 12) : [],
      lastLesson: typeof parsed.lastLesson === 'string' ? parsed.lastLesson : def.lastLesson,
    };
  } catch {
    return defaultLearned2k19Params();
  }
}

export function saveLearned2k19Params(params: Learned2k19Params): void {
  try {
    localStorage.setItem(VIDEO_LEARNER_STORAGE_KEY, JSON.stringify(params));
  } catch {
    // ignore storage quota errors
  }
}

export function resetLearned2k19Params(): Learned2k19Params {
  const def = defaultLearned2k19Params();
  saveLearned2k19Params(def);
  return def;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return (lo + hi) * 0.5;
  return Math.max(lo, Math.min(hi, v));
}

export interface VideoLearnStepInput {
  clipId: string;
  humanSpeedKmh: number;
  humanSteeringDeg: number | null;
  plan: ShadowPlanOutput;
  tracks: TrackedObject[];
  lanes: LaneEstimate;
  dtSec: number;
}

/**
 * Online imitation-learning step from 2k19 video telemetry.
 * Adapts headway, pace, cornering lat-G, and steering gain/bias to match the human driver.
 */
export function learnFrom2k19Frame(
  prev: Learned2k19Params,
  input: VideoLearnStepInput
): Learned2k19Params {
  const { clipId, humanSpeedKmh, humanSteeringDeg, plan, tracks, lanes, dtSec } = input;
  if (!Number.isFinite(humanSpeedKmh) || humanSpeedKmh < 2) {
    return prev;
  }

  const alpha = clamp(dtSec * 0.35, 0.01, 0.08);
  const next: Learned2k19Params = {
    ...prev,
    framesLearned: prev.framesLearned + 1,
    clipsLearned: prev.clipsLearned.includes(clipId)
      ? prev.clipsLearned
      : [...prev.clipsLearned, clipId].slice(-20),
  };

  // 1. Speed / pace learning
  const speedErr = humanSpeedKmh - plan.targetSpeedKmh;
  const absSpeedErr = Math.abs(speedErr);
  next.avgSpeedErrorKmh =
    prev.framesLearned === 0 ? absSpeedErr : prev.avgSpeedErrorKmh * 0.94 + absSpeedErr * 0.06;

  // Only adapt paceGain when not stopped for a red light/stop sign
  if (plan.stopReason === 'none' && plan.targetSpeedKmh > 10) {
    const paceDelta = clamp(speedErr / Math.max(20, plan.targetSpeedKmh), -0.08, 0.08);
    next.paceGain = clamp(prev.paceGain + paceDelta * alpha, 0.8, 1.2);
  }

  // 2. Car-following headway learning
  const lead = tracks
    .filter((t) => Math.abs(t.xM) < 1.9 && t.zM > 3 && t.zM < 75)
    .sort((a, b) => a.zM - b.zM)[0];
  const egoMs = humanSpeedKmh / 3.6;
  if (lead && egoMs > 5) {
    const observedHeadway = clamp(lead.zM / egoMs, 0.8, 2.8);
    next.headwaySec = clamp(prev.headwaySec + (observedHeadway - prev.headwaySec) * alpha * 0.8, 0.8, 2.6);
  }

  // 3. Cornering lateral-G learning
  const absCurv = Math.abs(lanes.curvature);
  if (absCurv > 0.004 && egoMs > 6) {
    const observedLatG = (egoMs * egoMs * absCurv) / 9.81;
    if (observedLatG > 0.08 && observedLatG < 0.65) {
      next.comfortLatG = clamp(
        prev.comfortLatG + (observedLatG - prev.comfortLatG) * alpha * 0.6,
        0.18,
        0.55
      );
    }
  }

  // 4. Steering imitation learning (when 2k19 clip provides steeringDeg)
  if (humanSteeringDeg !== null && Number.isFinite(humanSteeringDeg)) {
    const steerErr = humanSteeringDeg - plan.steerDeg;
    const absSteerErr = Math.abs(steerErr);
    next.avgSteerErrorDeg =
      prev.framesLearned === 0 ? absSteerErr : prev.avgSteerErrorDeg * 0.94 + absSteerErr * 0.06;

    // Update bias when driving relatively straight
    if (Math.abs(humanSteeringDeg) < 2.5) {
      next.steerBiasDeg = clamp(prev.steerBiasDeg + steerErr * alpha * 0.5, -3.0, 3.0);
    }
    // Update gain when actively steering
    if (Math.abs(plan.steerDeg) > 1.2 && Math.abs(humanSteeringDeg) > 1.2) {
      const ratio = clamp(humanSteeringDeg / plan.steerDeg, 0.7, 1.4);
      next.steerGain = clamp(prev.steerGain + (ratio - prev.steerGain) * alpha * 0.5, 0.65, 1.5);
    }
  }

  // 5. Record representative 2k19 situation snapshot every ~15 frames
  const isMergeOrExit =
    Math.abs(plan.selectedOffsetM) >= 1.5 ||
    (humanSteeringDeg !== null && Math.abs(humanSteeringDeg) > 2.5);
  const situation: Situation2k19Kind =
    lead && lead.zM < 18
      ? 'lead-close'
      : isMergeOrExit
        ? 'merge-exit'
        : lead
          ? 'lead-follow'
          : absCurv > 0.005
            ? 'curve'
            : 'free-cruise';
  if (next.framesLearned % 15 === 1) {
    const snap: Learned2k19Event = {
      situation,
      leadDistM: lead ? Math.round(lead.zM * 10) / 10 : null,
      absCurvature: Math.round(absCurv * 10000) / 10000,
      humanSpeedKmh: Math.round(humanSpeedKmh),
      humanSteerDeg: humanSteeringDeg !== null ? Math.round(humanSteeringDeg * 10) / 10 : null,
      headwaySec: lead && egoMs > 5 ? Math.round(clamp(lead.zM / egoMs, 0.8, 2.8) * 100) / 100 : null,
    };
    const filtered = prev.events.filter((e) => e.situation !== situation).slice(-8);
    next.events = [...filtered, snap];
  }

  next.lastLesson = `2k19 ${clipId}: ${next.headwaySec.toFixed(2)}s headway · ${next.steerGain.toFixed(2)}x steer`;
  return next;
}

export interface Situation2k19Match {
  matched: boolean;
  situation: Situation2k19Kind;
  headwaySec: number;
  comfortLatG: number;
  paceGain: number;
  summary: string;
}

/**
 * Matches the current CrashLabs 3D surrounding against learned 2k19 events
 * and returns the adapted driving parameters to apply.
 */
export function match2k19Situation(
  leadDistM: number | null,
  absCurvature: number
): Situation2k19Match | null {
  const learned = loadLearned2k19Params();
  if (learned.framesLearned <= 0) return null;

  const situation: Situation2k19Kind =
    leadDistM !== null && leadDistM < 18
      ? 'lead-close'
      : leadDistM !== null && leadDistM < 65
        ? 'lead-follow'
        : absCurvature > 0.005
          ? 'curve'
          : 'free-cruise';

  const match = learned.events.find((e) => e.situation === situation);
  const headwaySec = match?.headwaySec ?? learned.headwaySec;
  const summary = match
    ? `2k19 ${situation}: ${headwaySec.toFixed(2)}s headway · ${match.humanSpeedKmh} km/h ref`
    : `2k19 ${situation}: ${headwaySec.toFixed(2)}s headway · ${learned.comfortLatG.toFixed(2)}g`;

  return {
    matched: true,
    situation,
    headwaySec,
    comfortLatG: learned.comfortLatG,
    paceGain: learned.paceGain,
    summary,
  };
}
