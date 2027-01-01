import type { FsdIntent } from '../types';
import type { Fsd4Diagnostics } from './diagnostics';
import type { Fsd4Navigation } from './navigation';
import type { Fsd4Prediction } from './prediction';
import {
  clamp,
  type ArcPrediction,
  type DecisionOutput,
  type EgoState,
  type NavigationPlan,
  type OvertakeState,
  type RoadState,
  type ThreatSummary,
  type TrackedCollider,
  type TrackedTraffic,
} from './types';

/**
 * Decision subsystem:
 * - Speed planner respecting speed limit + user offset, grip, curves, damage, and hazard risk
 * - Overtaking planner with left/right safety checks & hysteresis
 * - Following-distance management using learned brakingLead
 * - Emergency braking (AEB), evasive steering, and stuck recovery
 * - Intent hysteresis preventing rapid flapping on borderline threats
 */
export class Fsd4Decision {
  public readonly output: DecisionOutput = {
    intent: 'off',
    targetSpeedMs: 0,
    targetSteer: 0,
    requestBrake: false,
    emergencyBrakeStrength: 0,
    holdStationary: false,
    reversing: false,
    reverseSteer: 0,
    overtakeState: 'none',
    confidencePct: 50,
    reason: 'Standby',
    stuckDetected: false,
  };

  private currentIntent: FsdIntent = 'cruising';
  private intentHoldTimer = 0;
  private overtakeState: OvertakeState = 'none';
  private overtakeTimer = 0;
  private stuckTimer = 0;
  private reverseTimer = 0;
  private reverseSteer = 0.72;
  private consecutiveStucks = 0;
  public avoidAlert = 0;

  public reset() {
    this.currentIntent = 'cruising';
    this.intentHoldTimer = 0;
    this.overtakeState = 'none';
    this.overtakeTimer = 0;
    this.stuckTimer = 0;
    this.reverseTimer = 0;
    this.reverseSteer = 0.72;
    this.consecutiveStucks = 0;
    this.avoidAlert = 0;
    this.output.intent = 'cruising';
    this.output.reversing = false;
    this.output.holdStationary = false;
    this.output.overtakeState = 'none';
    this.output.stuckDetected = false;
  }

  public triggerCrashBackup() {
    this.reverseTimer = Math.max(this.reverseTimer, 0.95);
    this.reverseSteer = Math.random() < 0.5 ? -0.78 : 0.78;
  }

  public computeDesiredSpeed(
    ego: EgoState,
    road: RoadState,
    nav: NavigationPlan,
    speedOffsetKmh: number,
    diagnostics: Fsd4Diagnostics
  ): { desiredSpeedMs: number; gripTrust: number; speedLimitKmh: number; setSpeedKmh: number } {
    const speedLimitKmh = road.speedLimitKmh;
    const setSpeedKmh = clamp(speedLimitKmh + speedOffsetKmh, 30, 220);
    const limitSpeedMs = Math.min(ego.maxSpeed, setSpeedKmh / 3.6);
    const mapGain = diagnostics.memory.mapSpeedGain[road.mapId];
    const gripTrust = Math.min(
      diagnostics.memory.surfaceGripTrust[ego.surface],
      diagnostics.memory.surfaceGripTrust[road.aheadSurface],
      diagnostics.memory.surfaceGripTrust[road.farAheadSurface] * 1.06
    );
    const dmgFactor = clamp(1 - ego.damageEngine * 0.35, 0.55, 1.0);
    const adaptiveCap = clamp(0.84 + mapGain * 0.22, 0.72, 1.0);
    let desiredSpeedMs =
      limitSpeedMs *
      adaptiveCap *
      Math.min(1, gripTrust / 0.92) *
      dmgFactor *
      nav.recommendedMaxSpeedFactor;
    desiredSpeedMs = Math.min(desiredSpeedMs, limitSpeedMs);
    return { desiredSpeedMs, gripTrust, speedLimitKmh, setSpeedKmh };
  }

  public update(
    dt: number,
    prevThrottle: number,
    ego: EgoState,
    road: RoadState,
    nav: NavigationPlan,
    threats: ThreatSummary,
    arc: ArcPrediction,
    desiredSpeedMs: number,
    gripTrust: number,
    prediction: Fsd4Prediction,
    navigation: Fsd4Navigation,
    colliders: TrackedCollider[],
    colliderCount: number,
    trafficPool: TrackedTraffic[],
    diagnostics: Fsd4Diagnostics
  ): DecisionOutput {
    const out = this.output;
    this.intentHoldTimer = Math.max(0, this.intentHoldTimer - dt);
    this.overtakeTimer = Math.max(0, this.overtakeTimer - dt);
    this.avoidAlert = Math.max(0, this.avoidAlert - dt * 1.4);
    out.stuckDetected = false;
    out.holdStationary = false;
    out.reversing = false;
    out.requestBrake = false;
    out.emergencyBrakeStrength = 0;

    // 1. Active reverse recovery
    if (this.reverseTimer > 0) {
      this.reverseTimer -= dt;
      const rearClear = prediction.probeMinClearance(
        ego.x - ego.fwdX * (ego.length * 0.5 + 1.6),
        ego.z - ego.fwdZ * (ego.length * 0.5 + 1.6),
        ego.width * 0.5,
        road,
        colliders,
        colliderCount,
        trafficPool
      );
      if (rearClear < 0.75 && this.reverseTimer > 0.2) {
        this.reverseTimer = 0;
        this.stuckTimer = 0;
        out.holdStationary = true;
        out.intent = 'stopped';
        out.targetSpeedMs = 0;
        out.targetSteer = 0;
        out.reason = 'Rear obstacle blocked reverse';
        return out;
      }
      this.currentIntent = 'reversing';
      out.intent = 'reversing';
      out.reversing = true;
      out.reverseSteer = clamp(this.reverseSteer, -1, 1);
      out.targetSteer = out.reverseSteer;
      out.targetSpeedMs = -5.0;
      out.confidencePct = 62;
      out.reason = 'Stuck recovery reversing';
      return out;
    }

    // 2. Stuck detection
    const frontClear = prediction.probeMinClearance(
      ego.x + ego.fwdX * (ego.length * 0.5 + 1.45),
      ego.z + ego.fwdZ * (ego.length * 0.5 + 1.45),
      ego.width * 0.48,
      road,
      colliders,
      colliderCount,
      trafficPool
    );

    if ((ego.speed < 1.35 && prevThrottle > 0.15) || (ego.speed < 2.2 && frontClear < 1.25)) {
      this.stuckTimer += dt;
      if (this.stuckTimer > 0.95) {
        this.stuckTimer = 0;
        this.consecutiveStucks += 1;
        out.stuckDetected = true;
        diagnostics.recordStuckRecovery(
          road.mapId,
          ego.x + ego.fwdX * 3.5,
          ego.z + ego.fwdZ * 3.5
        );
        if (!road.isMotorway && this.consecutiveStucks >= 2) {
          navigation.advanceArenaWaypointOnStuck();
        }
        const leftClear = prediction.probeMinClearance(
          ego.x - ego.rightX * 3.5 + ego.fwdX * 2.8,
          ego.z - ego.rightZ * 3.5 + ego.fwdZ * 2.8,
          1.2,
          road,
          colliders,
          colliderCount,
          trafficPool
        );
        const rightClear = prediction.probeMinClearance(
          ego.x + ego.rightX * 3.5 + ego.fwdX * 2.8,
          ego.z + ego.rightZ * 3.5 + ego.fwdZ * 2.8,
          1.2,
          road,
          colliders,
          colliderCount,
          trafficPool
        );
        const preferRight = this.consecutiveStucks % 2 === 0 ? rightClear >= leftClear : leftClear > rightClear;
        this.reverseSteer = preferRight ? -0.82 : 0.82;
        this.reverseTimer = Math.min(1.9, 0.95 + this.consecutiveStucks * 0.25);
        this.currentIntent = 'reversing';
        out.intent = 'reversing';
        out.reversing = true;
        out.reverseSteer = this.reverseSteer;
        out.targetSteer = this.reverseSteer;
        out.targetSpeedMs = -5.0;
        out.confidencePct = 55;
        out.reason = 'Initiated stuck reverse escape';
        return out;
      }
    } else if (ego.speed > 4.0) {
      this.stuckTimer = Math.max(0, this.stuckTimer - dt * 1.5);
      this.consecutiveStucks = 0;
    }

    // 3. Overtaking planner (motorway only when not overriding with driver blinker)
    if (road.isMotorway && !nav.laneChangeRequested && !road.onAccessRoad) {
      const slowLead =
        threats.leadVehicleIdx >= 0 &&
        threats.leadGapM < 34 &&
        threats.leadSpeedMs < desiredSpeedMs * 0.88;

      if (this.overtakeState === 'none' && slowLead && this.overtakeTimer <= 0) {
        const lanes = road.laneCenters;
        // Driver-left index depends on carriageway direction
        const leftIdx = road.headingSouth ? road.nearestLaneIdx + 1 : road.nearestLaneIdx - 1;
        const rightIdx = road.headingSouth ? road.nearestLaneIdx - 1 : road.nearestLaneIdx + 1;
        const canPassLeft = leftIdx >= 0 && leftIdx < lanes.length && !threats.leftSideBlocked && threats.leftLaneFreeAhead;
        const canPassRight = rightIdx >= 0 && rightIdx < lanes.length && !threats.rightSideBlocked && threats.rightLaneFreeAhead;

        if (canPassLeft) {
          this.overtakeState = 'passing-left';
          this.overtakeTimer = 2.6;
          navigation.setTargetLaneOverride(lanes[leftIdx], 2.4, 'Overtaking slower traffic (left)');
        } else if (canPassRight) {
          this.overtakeState = 'passing-right';
          this.overtakeTimer = 2.6;
          navigation.setTargetLaneOverride(lanes[rightIdx], 2.4, 'Overtaking slower traffic (right)');
        } else {
          this.overtakeState = 'evaluating';
          this.overtakeTimer = 0.6;
        }
      } else if (this.overtakeTimer <= 0) {
        this.overtakeState = 'none';
      }
    } else {
      this.overtakeState = 'none';
    }
    out.overtakeState = this.overtakeState;

    // 4. Speed planning & emergency response
    const steerMag = Math.abs(arc.bestSteer);
    let targetSpd = desiredSpeedMs * clamp(1 - steerMag * 0.36 * (1.2 - gripTrust * 0.4), 0.38, 1.0);

    const aheadRisk = diagnostics.queryHazardRisk(
      road.mapId,
      ego.x + ego.fwdX * Math.max(10, ego.speed * 0.7),
      ego.z + ego.fwdZ * Math.max(10, ego.speed * 0.7)
    );
    if (aheadRisk > 0.15) {
      targetSpd *= clamp(1 - aheadRisk * 0.42, 0.48, 1.0);
    }

    const brakeLead = diagnostics.memory.brakingLead;
    let proposedIntent: FsdIntent = 'cruising';
    let reason = nav.laneReason;
    let emergency = false;

    if (arc.hitHazard || arc.minClearanceM < 0.85) {
      emergency = true;
      proposedIntent = 'evading';
      this.avoidAlert = 0.9;
      targetSpd = Math.min(targetSpd, Math.max(0, ego.speed * 0.40));
      out.requestBrake = true;
      out.emergencyBrakeStrength = clamp(0.68 + (0.85 - arc.minClearanceM) * 0.25, 0.48, 1.0);
      reason = `Obstacle clearance ${Math.max(0, arc.minClearanceM).toFixed(1)}m`;
      diagnostics.logRisk('obstacle', threats.minTtcSec, Math.max(0, arc.minClearanceM));
    } else if (threats.immediateConflict) {
      emergency = true;
      proposedIntent = 'braking';
      this.avoidAlert = 0.95;
      targetSpd = Math.min(targetSpd, Math.max(0, threats.leadSpeedMs - 3));
      out.requestBrake = true;
      out.emergencyBrakeStrength = 0.96;
      reason = `Immediate conflict (${threats.crossingSource || 'traffic'})`;
      diagnostics.logRisk(threats.crossingSource || 'traffic', threats.minTtcSec, threats.closestDistM);
    } else if (threats.threatAhead && threats.minTtcSec < brakeLead * 1.55) {
      emergency = threats.minTtcSec < brakeLead * 0.8;
      proposedIntent = threats.minTtcSec < brakeLead ? 'braking' : 'evading';
      this.avoidAlert = 0.65;
      const urgency = clamp(1 - threats.minTtcSec / (brakeLead * 1.55), 0, 1);
      // Following-distance speed match
      const leadRef = threats.leadVehicleIdx >= 0 ? threats.leadSpeedMs : desiredSpeedMs * 0.5;
      targetSpd = Math.min(targetSpd, Math.max(0, leadRef - 1.5 + (1 - urgency) * 7.5));
      if (ego.speed > targetSpd + 1.2) {
        out.requestBrake = true;
        out.emergencyBrakeStrength = clamp(urgency * 1.05, 0.16, 0.96);
      }
      reason = threats.crossingRisk
        ? `Crossing risk ${threats.crossingSource} (TTC ${threats.minTtcSec.toFixed(1)}s)`
        : `Following ${threats.leadRole || 'traffic'} (TTC ${threats.minTtcSec.toFixed(1)}s)`;
      diagnostics.logRisk(threats.crossingSource || 'traffic', threats.minTtcSec, threats.closestDistM);
    } else if (road.isMotorway && (nav.laneChangeRequested || Math.abs(nav.goalX - ego.x) > 1.8 || this.overtakeState === 'passing-left' || this.overtakeState === 'passing-right')) {
      proposedIntent = 'lane-change';
    } else if (steerMag > 0.34) {
      proposedIntent = 'evading';
      reason = 'High-curvature avoidance';
    } else {
      proposedIntent = 'cruising';
      reason = road.nearRampMerge ? 'Cruising (ramp caution)' : 'Cruising clear corridor';
    }

    // Apply hysteresis for non-emergency intent switches
    if (emergency || this.intentHoldTimer <= 0 || proposedIntent === this.currentIntent) {
      if (proposedIntent !== this.currentIntent) {
        this.currentIntent = proposedIntent;
        this.intentHoldTimer = emergency ? 0.25 : 0.42;
      }
    }

    // If essentially stopped and target speed is ~0, request stationary hold (not reverse!)
    if (targetSpd < 0.8 && ego.vLong < 1.2 && (threats.threatAhead || arc.hitHazard)) {
      out.holdStationary = true;
      this.currentIntent = 'stopped';
      reason = 'Holding stationary for obstacle';
    }

    // Decision confidence heuristic (0..100, non-ML)
    const clearFactor = clamp((arc.minClearanceM - 0.5) / 4.0, 0, 1);
    const ttcFactor = Number.isFinite(threats.minTtcSec) ? clamp(threats.minTtcSec / 3.5, 0, 1) : 1;
    const confidence = Math.round(
      clamp(28 + clearFactor * 30 + ttcFactor * 24 + gripTrust * 18, 12, 99)
    );

    out.intent = this.currentIntent;
    out.targetSpeedMs = targetSpd;
    out.targetSteer = arc.bestSteer;
    out.confidencePct = confidence;
    out.reason = reason;
    return out;
  }
}
