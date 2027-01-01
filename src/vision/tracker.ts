import {
  CameraCalibration,
  CLASS_DIMENSIONS,
  RawDetection,
  TrackedObject,
  TrailPoint,
  VisionObjectClass,
} from './types';

function computeIoU(a: { xMin: number; yMin: number; xMax: number; yMax: number }, b: { xMin: number; yMin: number; xMax: number; yMax: number }): number {
  const ix0 = Math.max(a.xMin, b.xMin);
  const iy0 = Math.max(a.yMin, b.yMin);
  const ix1 = Math.min(a.xMax, b.xMax);
  const iy1 = Math.min(a.yMax, b.yMax);
  const iw = Math.max(0, ix1 - ix0);
  const ih = Math.max(0, iy1 - iy0);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(1e-6, (a.xMax - a.xMin) * (a.yMax - a.yMin));
  const areaB = Math.max(1e-6, (b.xMax - b.xMin) * (b.yMax - b.yMin));
  return inter / (areaA + areaB - inter);
}

/**
 * Projects a normalized bounding box onto the road plane (ego xM right, zM forward).
 * Combines pinhole ground-contact geometry with apparent object-width sanity bounds.
 */
export function projectBoxToGround(
  det: { label: VisionObjectClass; xMin: number; yMin: number; xMax: number; yMax: number },
  cal: CameraCalibration,
  aspectRatio: number
): { xM: number; zM: number } {
  const dims = CLASS_DIMENSIONS[det.label];
  const safeAspect = Math.max(1.0, Math.min(2.4, aspectRatio || 16 / 9));
  const hfovRad = (cal.fovDeg * Math.PI) / 180;
  const focalX = 0.5 / Math.tan(hfovRad * 0.5);
  const focalY = focalX * safeAspect;

  const boxW = Math.max(0.015, det.xMax - det.xMin);
  const boxH = Math.max(0.015, det.yMax - det.yMin);
  const cx = (det.xMin + det.xMax) * 0.5;
  const bottomY = det.yMax;

  // Ground-contact depth (reliable below horizon)
  const dy = bottomY - cal.horizonY;
  let zGround = dy > 0.018 ? (cal.cameraHeightM * focalY) / dy : 68;

  // Apparent size depth fallback (especially useful for distant/high objects or traffic lights)
  const zHeight = (dims.h * focalY) / boxH;
  const zWidth = (dims.w * focalX) / boxW;
  const zSize = det.label === 'person' || det.label === 'cone' || det.label === 'traffic_light' || det.label === 'stop_sign'
    ? zHeight
    : 0.65 * zHeight + 0.35 * zWidth;

  let zM: number;
  if (det.label === 'traffic_light' || det.label === 'stop_sign') {
    zM = Math.max(8, Math.min(72, zHeight * 0.9));
  } else if (dy > 0.04) {
    // Blend ground contact (dominant) with apparent size to reduce jitter on bumpy roads
    zM = 0.68 * zGround + 0.32 * zSize;
  } else {
    zM = zSize;
  }
  zM = Math.max(2.2, Math.min(78, zM));

  const xM = Math.max(-22, Math.min(22, ((cx - 0.5) * zM) / focalX));
  return { xM, zM };
}

/**
 * Multi-object IoU + centroid tracker producing smoothed 3D position,
 * relative velocity, cut-in risk, TTC, and predicted trajectory vectors.
 */
export class MultiObjectTracker {
  private nextId = 1;
  private tracks: TrackedObject[] = [];
  private maxMissedFrames = 8;

  public reset(): void {
    this.tracks = [];
    this.nextId = 1;
  }

  public getTracks(): TrackedObject[] {
    return this.tracks;
  }

  public update(
    detections: RawDetection[],
    cal: CameraCalibration,
    aspectRatio: number,
    dtSec: number
  ): TrackedObject[] {
    const dt = Math.max(0.02, Math.min(0.25, dtSec));
    const matchedDet = new Uint8Array(detections.length);
    const matchedTrack = new Uint8Array(this.tracks.length);

    // Greedy IoU + proximity assignment
    for (let ti = 0; ti < this.tracks.length; ti++) {
      const tr = this.tracks[ti];
      let bestIdx = -1;
      let bestScore = 0.24;
      const trCx = (tr.xMin + tr.xMax) * 0.5;
      const trCy = (tr.yMin + tr.yMax) * 0.5;

      for (let di = 0; di < detections.length; di++) {
        if (matchedDet[di]) continue;
        const det = detections[di];
        // Allow vehicle classes to cross-match (e.g. car <-> truck wobble on far boxes)
        const sameGroup =
          det.label === tr.label ||
          ((det.label === 'car' || det.label === 'truck' || det.label === 'bus') &&
            (tr.label === 'car' || tr.label === 'truck' || tr.label === 'bus'));
        if (!sameGroup) continue;

        const iou = computeIoU(tr, det);
        const detCx = (det.xMin + det.xMax) * 0.5;
        const detCy = (det.yMin + det.yMax) * 0.5;
        const dist = Math.hypot(detCx - trCx, detCy - trCy);
        const proxScore = Math.max(0, 1 - dist / 0.16) * 0.45;
        const score = Math.max(iou, proxScore);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = di;
        }
      }

      if (bestIdx >= 0) {
        matchedDet[bestIdx] = 1;
        matchedTrack[ti] = 1;
        const det = detections[bestIdx];
        const proj = projectBoxToGround(det, cal, aspectRatio);

        // Exponential smoothing for boxes and metric positions
        const alphaBox = 0.46;
        tr.xMin += (det.xMin - tr.xMin) * alphaBox;
        tr.yMin += (det.yMin - tr.yMin) * alphaBox;
        tr.xMax += (det.xMax - tr.xMax) * alphaBox;
        tr.yMax += (det.yMax - tr.yMax) * alphaBox;
        tr.confidence = det.confidence;
        tr.source = det.source;
        if (det.brakeLights !== undefined) tr.brakeLights = det.brakeLights;
        if (det.source === 'local' || tr.ageFrames < 3) tr.label = det.label;

        const dims = CLASS_DIMENSIONS[tr.label];
        tr.widthM = dims.w;
        tr.lengthM = dims.l;
        tr.heightM = dims.h;

        const alphaPos = 0.34;
        const nextX = tr.xM + (proj.xM - tr.xM) * alphaPos;
        const nextZ = tr.zM + (proj.zM - tr.zM) * alphaPos;
        const rawVx = (nextX - tr.xM) / dt;
        const rawVz = (nextZ - tr.zM) / dt;

        // Clamp unrealistic single-frame depth spikes
        const clampedVx = Math.max(-8, Math.min(8, rawVx));
        const clampedVz = Math.max(-28, Math.min(28, rawVz));
        tr.vxMs = tr.vxMs * 0.72 + clampedVx * 0.28;
        tr.vzMs = tr.vzMs * 0.72 + clampedVz * 0.28;
        tr.xM = nextX;
        tr.zM = nextZ;
        tr.ageFrames++;
        tr.missedFrames = 0;

        this.updateRiskAndTrails(tr, cal.laneWidthM);
      }
    }

    // Spawn new tracks for unmatched detections
    for (let di = 0; di < detections.length; di++) {
      if (matchedDet[di]) continue;
      const det = detections[di];
      const proj = projectBoxToGround(det, cal, aspectRatio);
      const dims = CLASS_DIMENSIONS[det.label];
      const tr: TrackedObject = {
        id: this.nextId++,
        label: det.label,
        source: det.source,
        xMin: det.xMin,
        yMin: det.yMin,
        xMax: det.xMax,
        yMax: det.yMax,
        confidence: det.confidence,
        xM: proj.xM,
        zM: proj.zM,
        widthM: dims.w,
        lengthM: dims.l,
        heightM: dims.h,
        vxMs: 0,
        vzMs: 0,
        ttcSec: null,
        cutInRisk: false,
        threatLevel: 'none',
        brakeLights: Boolean(det.brakeLights),
        ageFrames: 1,
        missedFrames: 0,
        history: [{ xM: proj.xM, zM: proj.zM }],
        predicted: [],
      };
      this.updateRiskAndTrails(tr, cal.laneWidthM);
      this.tracks.push(tr);
    }

    // Coast or prune unmatched tracks
    for (let ti = this.tracks.length - 1; ti >= 0; ti--) {
      if (matchedTrack[ti]) continue;
      const tr = this.tracks[ti];
      tr.missedFrames++;
      if (tr.missedFrames > this.maxMissedFrames) {
        this.tracks.splice(ti, 1);
      } else {
        tr.xM += tr.vxMs * dt * 0.45;
        tr.zM = Math.max(2, tr.zM + tr.vzMs * dt * 0.45);
        this.updateRiskAndTrails(tr, cal.laneWidthM);
      }
    }

    // Keep nearest/most important 20 tracks
    if (this.tracks.length > 20) {
      this.tracks.sort((a, b) => a.zM - b.zM);
      this.tracks.length = 20;
    }

    return this.tracks;
  }

  private updateRiskAndTrails(tr: TrackedObject, laneWidthM: number): void {
    // History trail
    const lastH = tr.history[tr.history.length - 1];
    if (!lastH || Math.hypot(tr.xM - lastH.xM, tr.zM - lastH.zM) > 0.35) {
      tr.history.push({ xM: tr.xM, zM: tr.zM });
      if (tr.history.length > 10) tr.history.shift();
    }

    // Predicted future path (2.4s horizon in ego-relative coordinates)
    const preds: TrailPoint[] = [];
    for (let step = 1; step <= 6; step++) {
      const t = step * 0.4;
      preds.push({
        xM: tr.xM + tr.vxMs * t * 0.85,
        zM: Math.max(1.5, tr.zM + tr.vzMs * t * 0.7),
      });
    }
    tr.predicted = preds;

    if (tr.label === 'traffic_light' || tr.label === 'stop_sign') {
      tr.ttcSec = null;
      tr.cutInRisk = false;
      tr.threatLevel = 'none';
      return;
    }

    // TTC when object is closing inside or near ego corridor
    const halfCorridor = laneWidthM * 0.56 + tr.widthM * 0.45;
    const inCorridor = Math.abs(tr.xM) < halfCorridor;
    const closingSpeed = -tr.vzMs;
    if (closingSpeed > 0.65 && tr.zM > 1.5 && (inCorridor || tr.cutInRisk)) {
      tr.ttcSec = Math.max(0.1, Math.min(20, tr.zM / closingSpeed));
    } else if (inCorridor && tr.zM < 10) {
      tr.ttcSec = Math.max(0.4, tr.zM / Math.max(1.5, closingSpeed + 2.5));
    } else {
      tr.ttcSec = null;
    }

    // Cut-in risk: adjacent actor moving laterally toward ego lane centerline
    const isAdjacent = Math.abs(tr.xM) > 1.4 && Math.abs(tr.xM) < 6.4 && tr.zM < 34 && tr.zM > 3;
    const movingTowardUs = (tr.xM > 0 && tr.vxMs < -0.55) || (tr.xM < 0 && tr.vxMs > 0.55);
    const futureLat = tr.xM + tr.vxMs * 2.2;
    tr.cutInRisk = isAdjacent && movingTowardUs && Math.abs(futureLat) < laneWidthM * 0.58 + 0.5;

    // Threat classification
    if (tr.ttcSec !== null && tr.ttcSec < 2.1) tr.threatLevel = 'high';
    else if (tr.cutInRisk || (inCorridor && (tr.zM < 14 || (tr.ttcSec !== null && tr.ttcSec < 4.0)))) tr.threatLevel = 'medium';
    else if (tr.brakeLights && inCorridor && tr.zM < 32) tr.threatLevel = 'medium';
    else if (inCorridor && tr.zM < 28) tr.threatLevel = 'low';
    else tr.threatLevel = 'none';
  }
}
