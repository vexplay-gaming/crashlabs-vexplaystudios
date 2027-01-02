import type { TrackedObject } from './types';

export interface TrackPrediction {
  xM: number;
  zM: number;
  uncertaintyM: number;
  confidencePct: number;
}

/**
 * Short-horizon, damped constant-velocity estimate for shadow-mode analysis.
 * Uncertainty grows with prediction horizon, low detector confidence, and missed frames.
 */
export function predictTrackAt(track: TrackedObject, timeSec: number): TrackPrediction {
  const t = Math.max(0, Math.min(4, Number.isFinite(timeSec) ? timeSec : 0));
  const detectorScore = Math.max(0, Math.min(1, track.confidence));
  const missed = Math.max(0, track.missedFrames);
  const speed = Math.hypot(track.vxMs, track.vzMs);
  const velocityDamping = Math.exp(-0.12 * t);
  const uncertaintyM =
    0.22 +
    (1 - detectorScore) * 2.6 +
    missed * 0.42 +
    t * (0.16 + speed * 0.022);

  return {
    xM: track.xM + track.vxMs * t * velocityDamping,
    zM: track.zM + track.vzMs * t * velocityDamping,
    uncertaintyM,
    confidencePct: Math.round(100 / (1 + uncertaintyM * 0.42)),
  };
}

export function summarizePredictionQuality(tracks: TrackedObject[], horizonSec = 2): number {
  if (tracks.length === 0) return 100;
  const total = tracks.reduce((sum, track) => sum + predictTrackAt(track, horizonSec).confidencePct, 0);
  return Math.round(total / tracks.length);
}
