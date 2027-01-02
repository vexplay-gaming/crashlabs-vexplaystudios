import type { RawDetection } from './types';

export interface DetectionMetrics {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface TrajectoryMetrics {
  averageDisplacementErrorM: number | null;
  finalDisplacementErrorM: number | null;
  comparedPoints: number;
}

export interface LaneMetrics {
  meanAbsoluteOffsetErrorM: number | null;
  comparedFrames: number;
}

function boxIou(a: RawDetection, b: RawDetection): number {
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

/** Greedy class-aware IoU evaluation against manually annotated offline frames. */
export function evaluateDetections(
  predictions: RawDetection[],
  groundTruth: RawDetection[],
  iouThreshold = 0.5
): DetectionMetrics {
  const usedTruth = new Set<number>();
  let truePositives = 0;
  for (const prediction of [...predictions].sort((a, b) => b.confidence - a.confidence)) {
    let best = -1;
    let bestIou = iouThreshold;
    for (let i = 0; i < groundTruth.length; i++) {
      if (usedTruth.has(i) || groundTruth[i].label !== prediction.label) continue;
      const overlap = boxIou(prediction, groundTruth[i]);
      if (overlap >= bestIou) {
        best = i;
        bestIou = overlap;
      }
    }
    if (best >= 0) {
      usedTruth.add(best);
      truePositives++;
    }
  }
  const falsePositives = predictions.length - truePositives;
  const falseNegatives = groundTruth.length - truePositives;
  const precision = truePositives + falsePositives > 0 ? truePositives / (truePositives + falsePositives) : 0;
  const recall = truePositives + falseNegatives > 0 ? truePositives / (truePositives + falseNegatives) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return { truePositives, falsePositives, falseNegatives, precision, recall, f1 };
}

/** Compare timestamp-aligned, already frame-normalized trajectory samples in metres. */
export function evaluateTrajectories(
  predicted: Array<Array<{ xM: number; zM: number }>>,
  groundTruth: Array<Array<{ xM: number; zM: number }>>
): TrajectoryMetrics {
  const count = Math.min(predicted.length, groundTruth.length);
  let totalError = 0;
  let comparedPoints = 0;
  let finalErrorTotal = 0;
  let finalPaths = 0;
  for (let i = 0; i < count; i++) {
    const n = Math.min(predicted[i].length, groundTruth[i].length);
    if (n === 0) continue;
    let pathFinalError = 0;
    for (let j = 0; j < n; j++) {
      const error = Math.hypot(predicted[i][j].xM - groundTruth[i][j].xM, predicted[i][j].zM - groundTruth[i][j].zM);
      totalError += error;
      comparedPoints++;
      pathFinalError = error;
    }
    finalErrorTotal += pathFinalError;
    finalPaths++;
  }
  return {
    averageDisplacementErrorM: comparedPoints ? totalError / comparedPoints : null,
    finalDisplacementErrorM: finalPaths ? finalErrorTotal / finalPaths : null,
    comparedPoints,
  };
}

export function evaluateLaneOffsets(predicted: number[], groundTruth: number[]): LaneMetrics {
  const count = Math.min(predicted.length, groundTruth.length);
  if (!count) return { meanAbsoluteOffsetErrorM: null, comparedFrames: 0 };
  const error = predicted.slice(0, count).reduce((sum, value, index) => sum + Math.abs(value - groundTruth[index]), 0);
  return { meanAbsoluteOffsetErrorM: error / count, comparedFrames: count };
}
