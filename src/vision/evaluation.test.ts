import assert from 'node:assert/strict';
import { evaluateDetections, evaluateLaneOffsets, evaluateTrajectories } from './evaluation';
import { fuseDetections } from './fusion';

const local = [{
  label: 'car' as const, xMin: 0.1, yMin: 0.2, xMax: 0.4, yMax: 0.6,
  confidence: 0.8, source: 'local' as const,
}];
const hosted = [{
  label: 'car' as const, xMin: 0.11, yMin: 0.2, xMax: 0.41, yMax: 0.61,
  confidence: 0.85, source: 'gemini' as const,
}];
const fused = fuseDetections(local, hosted);
assert.equal(fused.detections.length, 1);
assert.equal(fused.stats.matchedPairs, 1);
assert.ok(fused.detections[0].confidence > 0.8);

const detectionMetrics = evaluateDetections(local, local);
assert.equal(detectionMetrics.truePositives, 1);
assert.equal(detectionMetrics.f1, 1);

const trajectoryMetrics = evaluateTrajectories(
  [[{ xM: 0, zM: 0 }, { xM: 1, zM: 2 }]],
  [[{ xM: 0, zM: 0 }, { xM: 1, zM: 3 }]]
);
assert.equal(trajectoryMetrics.comparedPoints, 2);
assert.equal(trajectoryMetrics.finalDisplacementErrorM, 1);

const laneMetrics = evaluateLaneOffsets([0.2, -0.2], [0, 0]);
assert.equal(laneMetrics.comparedFrames, 2);
assert.ok(Math.abs((laneMetrics.meanAbsoluteOffsetErrorM ?? 0) - 0.2) < 1e-9);

console.log('CrashLabs vision research tests passed.');
