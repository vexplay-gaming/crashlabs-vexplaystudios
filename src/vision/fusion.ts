import type { RawDetection } from './types';

export interface DetectionFusionStats {
  inputCount: number;
  outputCount: number;
  matchedPairs: number;
  classConflicts: number;
  agreementPct: number;
  meanConfidencePct: number;
}

export interface DetectionFusionResult {
  detections: RawDetection[];
  stats: DetectionFusionStats;
}

function iou(a: RawDetection, b: RawDetection): number {
  const x0 = Math.max(a.xMin, b.xMin);
  const y0 = Math.max(a.yMin, b.yMin);
  const x1 = Math.min(a.xMax, b.xMax);
  const y1 = Math.min(a.yMax, b.yMax);
  const intersection = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const areaA = Math.max(0, a.xMax - a.xMin) * Math.max(0, a.yMax - a.yMin);
  const areaB = Math.max(0, b.xMax - b.xMin) * Math.max(0, b.yMax - b.yMin);
  const union = areaA + areaB - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Combines independent detector outputs without blindly duplicating overlapping boxes.
 * Local and hosted-AI confidence values are treated as scores, not calibrated probabilities.
 */
export function fuseDetections(
  local: RawDetection[],
  hosted: RawDetection[],
  overlapThreshold = 0.35
): DetectionFusionResult {
  const output = local.map((d) => ({ ...d }));
  let matchedPairs = 0;
  let classConflicts = 0;

  for (const remote of hosted) {
    let bestIndex = -1;
    let bestIou = overlapThreshold;
    for (let i = 0; i < output.length; i++) {
      const overlap = iou(output[i], remote);
      if (overlap > bestIou) {
        bestIou = overlap;
        bestIndex = i;
      }
    }

    if (bestIndex < 0) {
      output.push({ ...remote });
      continue;
    }

    const localDetection = output[bestIndex];
    if (localDetection.label !== remote.label) {
      classConflicts++;
      // Preserve both labels when models disagree; do not silently erase a class.
      output.push({ ...remote });
      continue;
    }

    matchedPairs++;
    const localWeight = Math.max(0.05, Math.min(0.95, localDetection.confidence)) * 0.72;
    const hostedWeight = Math.max(0.05, Math.min(0.95, remote.confidence)) * 0.82;
    const totalWeight = localWeight + hostedWeight;
    const blend = (a: number, b: number) => (a * localWeight + b * hostedWeight) / totalWeight;
    const independentScore = 1 - (1 - localWeight) * (1 - hostedWeight);

    output[bestIndex] = {
      ...localDetection,
      xMin: blend(localDetection.xMin, remote.xMin),
      yMin: blend(localDetection.yMin, remote.yMin),
      xMax: blend(localDetection.xMax, remote.xMax),
      yMax: blend(localDetection.yMax, remote.yMax),
      confidence: Math.max(localDetection.confidence, Math.min(0.99, independentScore)),
      source: 'local',
      brakeLights: Boolean(localDetection.brakeLights || remote.brakeLights),
    };
  }

  const meanConfidence = output.length
    ? output.reduce((sum, item) => sum + Math.max(0, Math.min(1, item.confidence)), 0) / output.length
    : 0;
  const possiblePairs = Math.min(local.length, hosted.length);
  const agreementPct = possiblePairs === 0
    ? 100
    : Math.round((matchedPairs / possiblePairs) * 100);

  return {
    detections: output,
    stats: {
      inputCount: local.length + hosted.length,
      outputCount: output.length,
      matchedPairs,
      classConflicts,
      agreementPct,
      meanConfidencePct: Math.round(meanConfidence * 100),
    },
  };
}
