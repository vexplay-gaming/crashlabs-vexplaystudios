import { ARENA_HALF, querySurfaceInfo } from '../world';
import type { Fsd4Diagnostics } from './diagnostics';
import {
  clamp,
  pointToObbDist,
  wrapAngle,
  type ArcPrediction,
  type EgoState,
  type NavigationPlan,
  type RoadState,
  type ThreatSummary,
  type TrackedCollider,
  type TrackedProp,
  type TrackedTraffic,
} from './types';

// 23-angle steering fan with fine near-zero steps, refined via parabolic interpolation
const CANDIDATE_STEERS = [
  -0.92, -0.74, -0.58, -0.44, -0.34, -0.26, -0.19, -0.13, -0.08, -0.04, -0.02,
  0,
  0.02, 0.04, 0.08, 0.13, 0.19, 0.26, 0.34, 0.44, 0.58, 0.74, 0.92,
];

const PATH_SEGMENTS = 14;
const MAX_TRAFFIC_CHECK_DIST = 98;

/**
 * Prediction subsystem:
 * - Acceleration-aware, yaw-rate-extrapolated multi-horizon traffic prediction
 * - Closest-point-of-approach & TTC threat estimation
 * - Adjacent lane / side clearance checks for overtaking & blinker safety
 * - Swept candidate steering arc scoring with parabolic sub-step refinement
 */
export class Fsd4Prediction {
  public readonly threats: ThreatSummary = {
    threatAhead: false,
    threatCount: 0,
    minTtcSec: Infinity,
    closestDistM: Infinity,
    leadVehicleIdx: -1,
    leadSpeedMs: 0,
    leadGapM: Infinity,
    leadRole: '',
    crossingRisk: false,
    crossingSource: '',
    immediateConflict: false,
    leftSideBlocked: false,
    rightSideBlocked: false,
    leftLaneFreeAhead: true,
    rightLaneFreeAhead: true,
  };

  public readonly arc: ArcPrediction = {
    bestSteer: 0,
    bestIdx: Math.floor(CANDIDATE_STEERS.length / 2),
    bestCost: 0,
    minClearanceM: 999,
    hitHazard: false,
    horizonTime: 1.8,
    evalSpeed: 10,
    maxSteerAngle: 0.5,
    wheelbase: 2.7,
    bestArcXs: new Float32Array(PATH_SEGMENTS + 1),
    bestArcZs: new Float32Array(PATH_SEGMENTS + 1),
    pathSegments: PATH_SEGMENTS,
  };

  private arcXs = new Float32Array(PATH_SEGMENTS + 1);
  private arcZs = new Float32Array(PATH_SEGMENTS + 1);
  private candScores = new Float32Array(CANDIDATE_STEERS.length);
  private nearMissActiveIds = new Set<string>();

  public reset() {
    this.nearMissActiveIds.clear();
    this.threats.threatAhead = false;
    this.threats.threatCount = 0;
    this.threats.minTtcSec = Infinity;
    this.threats.leadVehicleIdx = -1;
  }

  public analyzeThreats(
    ego: EgoState,
    road: RoadState,
    trafficPool: TrackedTraffic[],
    diagnostics: Fsd4Diagnostics
  ): ThreatSummary {
    const th = this.threats;
    th.threatAhead = false;
    th.threatCount = 0;
    th.minTtcSec = Infinity;
    th.closestDistM = Infinity;
    th.leadVehicleIdx = -1;
    th.leadSpeedMs = 0;
    th.leadGapM = Infinity;
    th.leadRole = '';
    th.crossingRisk = false;
    th.crossingSource = '';
    th.immediateConflict = false;
    th.leftSideBlocked = false;
    th.rightSideBlocked = false;
    th.leftLaneFreeAhead = true;
    th.rightLaneFreeAhead = true;

    const isMw = road.isMotorway;
    const brakeLead = diagnostics.memory.brakingLead;
    const safetyMargin = diagnostics.memory.safetyMargin;
    const maxTtcWindow = clamp(brakeLead * 2.3, 1.0, 6.0);

    for (let i = 0; i < trafficPool.length; i++) {
      const o = trafficPool[i];
      if (!o.active) continue;

      if (isMw && !o.onSameRoadSide) continue;

      const dist = o.distToEgo;
      const safeSumW = (ego.width + o.width) * 0.5;
      const lenSum = (ego.length + o.length) * 0.5;

      // Track clean near-miss passes
      if (dist < safeSumW + 3.2 && dist > safeSumW + 0.4 && ego.speed > 10) {
        if (o.fwdProj < 0 && !this.nearMissActiveIds.has(o.id)) {
          this.nearMissActiveIds.add(o.id);
          diagnostics.recordNearMiss(o.aiRole || undefined);
        }
      } else if (dist > 14 && this.nearMissActiveIds.has(o.id)) {
        this.nearMissActiveIds.delete(o.id);
      }

      if (dist > MAX_TRAFFIC_CHECK_DIST) continue;

      // Side occupancy and forward lane-free checks (used by overtaking & blinker planner)
      if (Math.abs(o.latProj) > safeSumW * 0.65 && Math.abs(o.latProj) < safeSumW + 3.6) {
        const isLeft = o.latProj < 0;
        if (o.fwdProj > -lenSum * 1.1 && o.fwdProj < lenSum * 1.45) {
          if (isLeft) th.leftSideBlocked = true;
          else th.rightSideBlocked = true;
        }
        if (o.fwdProj >= lenSum * 0.6 && o.fwdProj < 36) {
          if (isLeft) th.leftLaneFreeAhead = false;
          else th.rightLaneFreeAhead = false;
        }
      }

      const roleMult = diagnostics.memory.roleCaution[o.aiRole] ?? 1.15;
      const laneGap = isMw
        ? safeSumW + clamp(safetyMargin * 0.28, 0.5, 1.15)
        : safeSumW + safetyMargin * (0.52 + 0.25 * roleMult);

      // Relative velocity + damped acceleration closest approach
      const relVx = o.vx - ego.vx;
      const relVz = o.vz - ego.vz;
      const relAx = clamp(o.ax - ego.ax, -10, 10);
      const relAz = clamp(o.az - ego.az, -10, 10);
      const relSpeedSq = relVx * relVx + relVz * relVz;
      const closestTime = relSpeedSq > 0.04
        ? clamp(-(o.dx * relVx + o.dz * relVz) / relSpeedSq, 0, 3.6)
        : 0;
      const predT = closestTime;
      const dampedA = 0.25 * predT * predT; // damped so acceleration noise doesn't overshoot
      const cX = o.dx + relVx * predT + relAx * dampedA;
      const cZ = o.dz + relVz * predT + relAz * dampedA;
      const closestDist = Math.hypot(cX, cZ);
      const dynamicBuf = isMw ? safeSumW + 0.95 : laneGap + 0.9;

      const closingSpeed = dist > 0.05 ? -((o.dx * relVx + o.dz * relVz) / dist) : 0;
      const gapDist = Math.max(0, dist - lenSum - safetyMargin * 0.35);
      const ttc = closingSpeed > 0.1 ? gapDist / closingSpeed : Infinity;

      const inFwdBand = o.fwdProj > (isMw ? 0 : -lenSum * 0.6) && Math.abs(o.latProj) < (isMw ? safeSumW + 0.72 : laneGap + 1.05);
      const crossingConflict = closestTime > 0.05 && closestDist < dynamicBuf && (Math.abs(o.latProj) > safeSumW * 0.4 || o.oppositeDirection);
      const immediate = o.fwdProj > -lenSum * 0.25 && Math.abs(o.latProj) < safeSumW + 0.78 && dist < lenSum + safetyMargin * 0.55;

      if (inFwdBand && gapDist < th.leadGapM) {
        th.leadGapM = gapDist;
        th.leadVehicleIdx = i;
        th.leadSpeedMs = Math.max(0, o.vx * ego.fwdX + o.vz * ego.fwdZ);
        th.leadRole = o.aiRole || 'traffic';
      }

      const threatTriggered =
        (inFwdBand && (ttc < maxTtcWindow || immediate)) ||
        crossingConflict ||
        immediate;

      if (threatTriggered) {
        th.threatCount += 1;
        th.threatAhead = true;
        const candTtc = Number.isFinite(ttc) ? Math.min(ttc, closestTime || ttc) : closestTime;
        if (candTtc < th.minTtcSec) {
          th.minTtcSec = Math.max(0, candTtc);
          th.crossingSource = o.aiRole || (o.oppositeDirection ? 'oncoming' : 'traffic');
        }
        if (closestDist < th.closestDistM) th.closestDistM = closestDist;
        if (crossingConflict) th.crossingRisk = true;
        if (immediate) th.immediateConflict = true;
      }
    }

    // Prune despawned IDs from nearMissActiveIds
    for (const id of this.nearMissActiveIds) {
      let alive = false;
      for (let i = 0; i < trafficPool.length; i++) {
        if (trafficPool[i].active && trafficPool[i].id === id) {
          alive = true;
          break;
        }
      }
      if (!alive) this.nearMissActiveIds.delete(id);
    }

    return th;
  }

  public predictBestArc(
    ego: EgoState,
    road: RoadState,
    nav: NavigationPlan,
    desiredSpeedMs: number,
    prevSteer: number,
    trafficPool: TrackedTraffic[],
    colliders: TrackedCollider[],
    colliderCount: number,
    props: TrackedProp[],
    propCount: number,
    diagnostics: Fsd4Diagnostics
  ): ArcPrediction {
    const isMw = road.isMotorway;
    const horizonTime = clamp(1.4 + ego.speed * 0.028, 1.4, 2.65);
    const evalSpeed = Math.max(8, Math.min(ego.speed + 4.5, desiredSpeedMs + 3.5));
    const speedFactor = 1 / (1 + ego.speed * 0.052);
    const maxSteerAngle = 0.56 * (0.34 + 0.66 * speedFactor);
    const wheelbase = Math.max(2.4, ego.length * 0.6);

    const wallPad = diagnostics.memory.wallMargin;
    const carPad = diagnostics.memory.safetyMargin;
    const mwBaseHeading = road.headingSouth ? Math.PI : 0;

    let bestIdx = Math.floor(CANDIDATE_STEERS.length / 2);
    let bestSteer = 0;
    let bestCost = Infinity;
    let bestClearance = 999;
    let bestHitHazard = false;

    for (let ci = 0; ci < CANDIDATE_STEERS.length; ci++) {
      const candSteer = CANDIDATE_STEERS[ci];
      const delta = -candSteer * maxSteerAngle;
      const yawRatePred = clamp((evalSpeed / wheelbase) * Math.tan(delta) * 0.85, -2.1, 2.1);

      let px = ego.x;
      let pz = ego.z;
      let pyaw = ego.yaw;
      const stepDt = horizonTime / PATH_SEGMENTS;

      let cost = 0;
      let minClear = 999;
      let hitHazard = false;

      const dSteer = candSteer - prevSteer;
      const steerDrag = nav.laneChangeActive || nav.isFollowingRamp ? (isMw ? 30 : 24) : (isMw ? 48 : 34);
      cost += dSteer * dSteer * steerDrag + Math.abs(dSteer) * (nav.laneChangeActive ? 3.2 : 5.4);
      cost += candSteer * candSteer * (nav.isFollowingRamp ? 1.2 : isMw ? 4.8 : 2.2);

      const goalPull = nav.isFollowingRamp ? 16 : nav.laneChangeActive ? 13 : 9.0;

      for (let s = 1; s <= PATH_SEGMENTS; s++) {
        const t = s * stepDt;
        const accelFactor = 0.22 * t * t;
        pyaw += yawRatePred * stepDt;
        px += -Math.sin(pyaw) * evalSpeed * stepDt;
        pz += -Math.cos(pyaw) * evalSpeed * stepDt;
        this.arcXs[s] = px;
        this.arcZs[s] = pz;

        const wTime = 1 - (s - 1) / (PATH_SEGMENTS * 1.15);

        if (isMw) {
          const halfW = ego.width * 0.5;
          if (!nav.isFollowingRamp) {
            if (px - halfW < road.roadMinX) {
              cost += (road.roadMinX - (px - halfW)) * 280 * wTime + 150;
              minClear = Math.min(minClear, px - halfW - road.roadMinX);
            } else if (px + halfW > road.roadMaxX) {
              cost += (px + halfW - road.roadMaxX) * 280 * wTime + 150;
              minClear = Math.min(minClear, road.roadMaxX - (px + halfW));
            }
          }
          // Strong lane-center tracking prevents straddling and executes crisp lane changes
          const errX = Math.abs(px - nav.goalX);
          cost += errX * (goalPull * 0.35 * wTime) + (errX * errX) * (goalPull * 0.12 * wTime);
        } else {
          const edgeDist = ARENA_HALF - 8 - Math.max(Math.abs(px), Math.abs(pz));
          if (edgeDist < wallPad * 2.2) {
            cost += (wallPad * 2.2 - edgeDist) * 50 * wTime;
            if (edgeDist < 0) cost += 260;
          }
        }

        // Static colliders (pre-filtered nearby pool)
        for (let c = 0; c < colliderCount; c++) {
          const col = colliders[c];
          const dCenter = Math.hypot(px - col.cx, pz - col.cz);
          if (dCenter > col.roughRadius + wallPad + 2.5) continue;
          const clear = pointToObbDist(px, pz, col.cx, col.cz, col.hx, col.hz, col.rotY, col.isCircle) - ego.width * 0.52;
          if (clear < minClear) minClear = clear;
          if (clear < 0.22) {
            cost += 600 * wTime + 185;
            hitHazard = true;
          } else if (clear < wallPad) {
            const p = (wallPad - clear) / wallPad;
            cost += p * p * 190 * wTime;
          }
        }

        // Acceleration-aware + yaw-rate traffic rollout
        for (let j = 0; j < trafficPool.length; j++) {
          const o = trafficPool[j];
          if (!o.active) continue;
          if (isMw && !o.onSameRoadSide) continue;
          if (o.distToEgo > MAX_TRAFFIC_CHECK_DIST) continue;

          const ox = o.x + o.vx * t + clamp(o.ax, -9, 9) * accelFactor;
          const oz = o.z + o.vz * t + clamp(o.az, -9, 9) * accelFactor;
          const roleMult = diagnostics.memory.roleCaution[o.aiRole] ?? 1.15;
          const latBuf = carPad * (0.55 + 0.35 * roleMult);
          const maxCheck = (o.length + ego.length) * 0.55 + latBuf + 3.2;
          if (Math.hypot(px - ox, pz - oz) > maxCheck) continue;

          const dObb = pointToObbDist(
            px,
            pz,
            ox,
            oz,
            o.width * 0.52 + ego.width * 0.44,
            o.length * 0.52 + ego.length * 0.42,
            o.yaw + clamp(o.yawRate, -2.5, 2.5) * t,
            false
          );
          if (dObb < minClear) minClear = dObb;
          if (dObb < 0.16) {
            cost += 560 * wTime * roleMult + 150;
            hitHazard = true;
          } else if (dObb < latBuf) {
            const p = (latBuf - dObb) / latBuf;
            cost += p * p * 170 * wTime * diagnostics.memory.dodgeAggression * roleMult;
          }
        }

        // Dynamic props (soft avoidance)
        if (s <= 6) {
          for (let k = 0; k < propCount; k++) {
            const pr = props[k];
            const dProp = Math.hypot(px - pr.x, pz - pr.z) - pr.radius - ego.width * 0.45;
            if (dProp < 0.85) {
              cost += (0.85 - dProp) * 28 * wTime;
            }
          }
        }

        // Spatial hazard memory
        const memRisk = diagnostics.queryHazardRisk(road.mapId, px, pz);
        if (memRisk > 0.05) {
          cost += memRisk * 72 * wTime;
        }

        // Surface caution on arena maps
        if (!isMw && s % 3 === 0) {
          const sf = querySurfaceInfo(px, pz, road.mapId).surface;
          if (sf === 'ice') cost += (1 - diagnostics.memory.surfaceGripTrust.ice) * 34 * wTime;
        }
      }

      const endX = this.arcXs[PATH_SEGMENTS];
      const endZ = this.arcZs[PATH_SEGMENTS];
      if (isMw) {
        const endYawErr = Math.abs(wrapAngle(ego.yaw + yawRatePred * horizonTime - (nav.isFollowingRamp ? Math.atan2(-(nav.goalX - ego.x), -(nav.goalZ - ego.z)) : mwBaseHeading)));
        const endErrX = Math.abs(endX - nav.goalX);
        cost += endYawErr * (nav.isFollowingRamp ? 28 : 20) + endErrX * goalPull + endErrX * endErrX * (goalPull * 0.16);
      } else {
        cost += Math.hypot(nav.goalX - endX, nav.goalZ - endZ) * (nav.navActive ? 1.85 : 1.05);
        const desiredHeading = Math.atan2(-(nav.goalX - ego.x), -(nav.goalZ - ego.z));
        const endHeading = ego.yaw + yawRatePred * horizonTime;
        cost += Math.abs(wrapAngle(desiredHeading - endHeading)) * (nav.navActive ? 22 : 14);
      }

      this.candScores[ci] = cost;
      if (cost < bestCost) {
        bestCost = cost;
        bestIdx = ci;
        bestSteer = candSteer;
        bestClearance = minClear;
        bestHitHazard = hitHazard;
      }
    }

    // Parabolic sub-step interpolation for continuous steering output
    if (bestIdx > 0 && bestIdx < CANDIDATE_STEERS.length - 1) {
      const yL = this.candScores[bestIdx - 1];
      const yC = this.candScores[bestIdx];
      const yR = this.candScores[bestIdx + 1];
      const denom = yL - 2 * yC + yR;
      if (denom > 1e-4) {
        const shift = clamp(0.5 * (yL - yR) / denom, -0.5, 0.5);
        const neighbor = shift >= 0 ? CANDIDATE_STEERS[bestIdx + 1] : CANDIDATE_STEERS[bestIdx - 1];
        bestSteer = bestSteer + (neighbor - bestSteer) * Math.abs(shift);
      }
    }

    const out = this.arc;
    out.bestSteer = bestSteer;
    out.bestIdx = bestIdx;
    out.bestCost = bestCost;
    out.minClearanceM = bestClearance;
    out.hitHazard = bestHitHazard;
    out.horizonTime = horizonTime;
    out.evalSpeed = evalSpeed;
    out.maxSteerAngle = maxSteerAngle;
    out.wheelbase = wheelbase;
    return out;
  }

  public computeDisplayArc(ego: EgoState, smoothSteer: number) {
    const out = this.arc;
    const delta = -smoothSteer * out.maxSteerAngle;
    const yawRate = clamp((out.evalSpeed / out.wheelbase) * Math.tan(delta) * 0.85, -2.1, 2.1);
    let px = ego.x;
    let pz = ego.z;
    let pyaw = ego.yaw;
    const stepDt = out.horizonTime / PATH_SEGMENTS;
    for (let s = 1; s <= PATH_SEGMENTS; s++) {
      pyaw += yawRate * stepDt;
      px += -Math.sin(pyaw) * out.evalSpeed * stepDt;
      pz += -Math.cos(pyaw) * out.evalSpeed * stepDt;
      out.bestArcXs[s] = px;
      out.bestArcZs[s] = pz;
    }
  }

  public probeMinClearance(
    px: number,
    pz: number,
    pad: number,
    road: RoadState,
    colliders: TrackedCollider[],
    colliderCount: number,
    trafficPool: TrackedTraffic[]
  ): number {
    let minD = 99;
    if (road.isMotorway) {
      minD = Math.min(minD, px - road.roadMinX - pad, road.roadMaxX - px - pad);
    } else {
      minD = Math.min(minD, ARENA_HALF - 4 - Math.max(Math.abs(px), Math.abs(pz)) - pad);
    }

    for (let i = 0; i < colliderCount; i++) {
      const c = colliders[i];
      if (Math.hypot(px - c.cx, pz - c.cz) > c.roughRadius + 6) continue;
      minD = Math.min(minD, pointToObbDist(px, pz, c.cx, c.cz, c.hx, c.hz, c.rotY, c.isCircle) - pad);
    }
    for (let i = 0; i < trafficPool.length; i++) {
      const o = trafficPool[i];
      if (!o.active) continue;
      if (Math.hypot(px - o.x, pz - o.z) > Math.hypot(o.width, o.length) + 5) continue;
      minD = Math.min(
        minD,
        pointToObbDist(px, pz, o.x, o.z, o.width * 0.5, o.length * 0.5, o.yaw, false) - pad
      );
    }
    return minD;
  }
}
