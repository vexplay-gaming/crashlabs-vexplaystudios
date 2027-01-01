import type { FsdIntent, FsdProfile } from '../types';
import { getSignalPhase, getWorldIntersections } from '../world';
import type { Fsd4Diagnostics } from './diagnostics';
import type { Fsd4Navigation } from './navigation';
import type { Fsd4Prediction } from './prediction';
import {
  clamp,
  wrapAngle,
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
 * - Speed planner respecting speed limit + user offset, profile (chill/standard/hurry),
 *   grip, curve look-ahead, damage, and hazard risk
 * - Overtaking planner with left/right safety checks & hysteresis
 * - Signalized intersection obedience (smooth stop behind white stop bar on red/amber)
 * - Automatic turn signal planning for lane changes, overtakes, and motorway ramps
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
    autoSignal: 'off',
    signalState: 'none',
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
    this.output.autoSignal = 'off';
    this.output.signalState = 'none';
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
    profile: FsdProfile,
    diagnostics: Fsd4Diagnostics
  ): { desiredSpeedMs: number; gripTrust: number; speedLimitKmh: number; setSpeedKmh: number } {
    const speedLimitKmh = road.speedLimitKmh;
    const setSpeedKmh = clamp(speedLimitKmh + speedOffsetKmh, 30, 220);
    const profileSpeedMul = profile === 'chill' ? 0.90 : profile === 'hurry' ? 1.10 : 1.0;
    const limitSpeedMs = Math.min(ego.maxSpeed, (setSpeedKmh / 3.6) * (profile === 'hurry' ? 1.08 : 1.0));
    const mapGain = diagnostics.memory.mapSpeedGain[road.mapId];
    const gripTrust = Math.min(
      diagnostics.memory.surfaceGripTrust[ego.surface],
      diagnostics.memory.surfaceGripTrust[road.aheadSurface],
      diagnostics.memory.surfaceGripTrust[road.farAheadSurface] * 1.06
    );
    const dmgFactor = clamp(1 - ego.damageEngine * 0.35, 0.55, 1.0);
    const adaptiveCap = clamp(0.84 + mapGain * 0.22, 0.72, 1.06);
    let desiredSpeedMs =
      limitSpeedMs *
      adaptiveCap *
      profileSpeedMul *
      Math.min(1, gripTrust / 0.92) *
      dmgFactor *
      nav.recommendedMaxSpeedFactor;
    desiredSpeedMs = Math.min(desiredSpeedMs, limitSpeedMs, nav.navTargetSpeedCapMs);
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
    profile: FsdProfile,
    simTimeSec: number,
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
    out.autoSignal = 'off';
    out.signalState = 'none';

    const profileGapMul = profile === 'chill' ? 1.24 : profile === 'hurry' ? 0.80 : 1.0;
    const overtakeDelta = profile === 'chill' ? 3.8 : profile === 'hurry' ? 1.2 : 2.2;

    // 0. Arrived at Sat-Nav destination — smoothly brake to full stop and hold stationary!
    if (nav.navActive && nav.navArrived) {
      this.currentIntent = 'stopped';
      this.stuckTimer = 0;
      this.reverseTimer = 0;
      out.intent = 'stopped';
      out.targetSpeedMs = 0;
      out.targetSteer = 0;
      out.confidencePct = 98;
      out.reason = nav.laneReason;
      if (ego.vLong < 2.2) {
        out.holdStationary = true;
      } else {
        out.requestBrake = true;
        out.emergencyBrakeStrength = 0.72;
      }
      return out;
    }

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

    // 2. Check upcoming signalized intersections (Desert & Grid Lab)
    const maxDecel = Math.max(4.0, 7.6 * gripTrust);
    const stopDist = (ego.vLong * ego.vLong) / (2 * maxDecel);
    let signalMustStop = false;
    let signalDistM = Infinity;
    let signalReason = '';
    const intersections = getWorldIntersections(road.mapId);
    if (intersections.length > 0 && ego.vLong >= -0.5) {
      const bumperX = ego.x + ego.fwdX * (ego.length * 0.5);
      const bumperZ = ego.z + ego.fwdZ * (ego.length * 0.5);
      for (let i = 0; i < intersections.length; i++) {
        const inter = intersections[i];
        let axis: 'ns' | 'ew' | null = null;
        let axisSignX = 0;
        let axisSignZ = 0;
        if (Math.abs(ego.fwdZ) > 0.72 && Math.abs(ego.x - inter.cx) < 9.5) {
          axis = 'ns';
          axisSignZ = ego.fwdZ >= 0 ? 1 : -1;
        } else if (Math.abs(ego.fwdX) > 0.72 && Math.abs(ego.z - inter.cz) < 9.5) {
          axis = 'ew';
          axisSignX = ego.fwdX >= 0 ? 1 : -1;
        }
        if (!axis) continue;

        const stopPtX = inter.cx - axisSignX * inter.stopOffset;
        const stopPtZ = inter.cz - axisSignZ * inter.stopOffset;
        const distToStop = (stopPtX - bumperX) * ego.fwdX + (stopPtZ - bumperZ) * ego.fwdZ;
        if (distToStop < -3.5 || distToStop > 85) continue;

        const phase = getSignalPhase(inter, axis, simTimeSec);
        if (distToStop < signalDistM) {
          signalDistM = distToStop;
          out.signalState = phase;
          const mustHoldForAmber = phase === 'amber' && distToStop > Math.max(4.5, stopDist * 0.65);
          if (phase === 'red' || mustHoldForAmber) {
            signalMustStop = true;
            signalReason = phase === 'red' ? `Red light (${Math.max(0, distToStop).toFixed(0)}m)` : `Amber light (${Math.max(0, distToStop).toFixed(0)}m)`;
          } else {
            signalMustStop = false;
            signalReason = '';
          }
        }
      }
    }

    // Holding cleanly at a red/amber light should NEVER trip stuck recovery
    const holdingAtSignal = signalMustStop && signalDistM <= 4.2 && ego.vLong < 2.6;

    // 3. Stuck detection (skip when deliberately obeying a traffic light)
    const frontClear = prediction.probeMinClearance(
      ego.x + ego.fwdX * (ego.length * 0.5 + 1.45),
      ego.z + ego.fwdZ * (ego.length * 0.5 + 1.45),
      ego.width * 0.48,
      road,
      colliders,
      colliderCount,
      trafficPool
    );

    if (!holdingAtSignal && ((ego.speed < 1.35 && prevThrottle > 0.15) || (ego.speed < 2.2 && frontClear < 1.25))) {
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
    } else if (ego.speed > 4.0 || holdingAtSignal) {
      this.stuckTimer = Math.max(0, this.stuckTimer - dt * 1.5);
      if (ego.speed > 4.0) this.consecutiveStucks = 0;
    }

    // 4. Overtaking planner (motorway only when not overriding with driver blinker or Sat-Nav ramp)
    if (road.isMotorway && !nav.laneChangeRequested && !road.onAccessRoad && !nav.isFollowingRamp && !road.onRampTransition) {
      const slowLead =
        threats.leadVehicleIdx >= 0 &&
        threats.leadGapM < (profile === 'hurry' ? 62 : 52) &&
        threats.leadSpeedMs < desiredSpeedMs - overtakeDelta;

      if (this.overtakeState === 'none' && slowLead && this.overtakeTimer <= 0) {
        const lanes = road.laneCenters;
        // Driver-left index depends on carriageway direction
        const leftIdx = road.headingSouth ? road.nearestLaneIdx + 1 : road.nearestLaneIdx - 1;
        const rightIdx = road.headingSouth ? road.nearestLaneIdx - 1 : road.nearestLaneIdx + 1;
        const canPassLeft = leftIdx >= 0 && leftIdx < lanes.length && !threats.leftSideBlocked && threats.leftLaneFreeAhead;
        const canPassRight = rightIdx >= 0 && rightIdx < lanes.length && !threats.rightSideBlocked && threats.rightLaneFreeAhead;

        if (canPassLeft) {
          this.overtakeState = 'passing-left';
          this.overtakeTimer = 4.2;
          navigation.setTargetLaneOverride(lanes[leftIdx], 4.0, `Passing slow ${threats.leadRole || 'car'} (left)`);
        } else if (canPassRight) {
          this.overtakeState = 'passing-right';
          this.overtakeTimer = 4.2;
          navigation.setTargetLaneOverride(lanes[rightIdx], 4.0, `Passing slow ${threats.leadRole || 'car'} (right)`);
        } else {
          this.overtakeState = 'evaluating';
          this.overtakeTimer = 0.7;
        }
      } else if (this.overtakeState === 'passing-left' || this.overtakeState === 'passing-right') {
        if (Math.abs(ego.x - nav.targetLaneX) < 0.55 && this.overtakeTimer < 2.6) {
          this.overtakeState = 'none';
        } else if (this.overtakeTimer <= 0) {
          this.overtakeState = 'none';
        }
      } else if (this.overtakeTimer <= 0) {
        this.overtakeState = 'none';
      }
    } else {
      this.overtakeState = 'none';
    }
    out.overtakeState = this.overtakeState;

    // 5. Curve look-ahead speed control & hazard risk budget
    const steerMag = Math.abs(arc.bestSteer);
    let curveLookAhead = steerMag;
    if (arc.bestArcXs.length > 8) {
      // Measure lateral curvature of the planned display arc ahead
      const endX = arc.bestArcXs[Math.min(10, arc.bestArcXs.length - 1)] - ego.x;
      const endZ = arc.bestArcZs[Math.min(10, arc.bestArcZs.length - 1)] - ego.z;
      const latOffset = Math.abs(endX * ego.rightX + endZ * ego.rightZ);
      const fwdDist = Math.max(8, Math.abs(endX * ego.fwdX + endZ * ego.fwdZ));
      curveLookAhead = Math.max(curveLookAhead, clamp(latOffset / fwdDist * 1.4, 0, 1));
    }
    const curveFactor = nav.isFollowingRamp
      ? clamp(1 - curveLookAhead * 0.42, 0.42, 0.85)
      : clamp(1 - curveLookAhead * 0.34 * (1.2 - gripTrust * 0.38), 0.42, 1.0);
    let targetSpd = desiredSpeedMs * curveFactor;

    const aheadRisk = diagnostics.queryHazardRisk(
      road.mapId,
      ego.x + ego.fwdX * Math.max(10, ego.speed * 0.7),
      ego.z + ego.fwdZ * Math.max(10, ego.speed * 0.7)
    );
    if (aheadRisk > 0.15) {
      targetSpd *= clamp(1 - aheadRisk * 0.42, 0.48, 1.0);
    }

    const brakeLead = diagnostics.memory.brakingLead * (profile === 'chill' ? 1.15 : profile === 'hurry' ? 0.86 : 1.0);
    const hasLead = threats.leadVehicleIdx >= 0;
    const leadStopped = hasLead && threats.leadSpeedMs < 2.2;
    const desiredFollowGap = (6.0 + Math.max(0, ego.vLong) * clamp(brakeLead * 0.65, 0.55, 1.5)) * profileGapMul;
    const mustStopForLead =
      hasLead &&
      (threats.leadGapM < Math.max(7.5, stopDist + (leadStopped ? 7.5 : 3.5)) && threats.leadSpeedMs < ego.vLong * 0.88);

    let proposedIntent: FsdIntent = 'cruising';
    let reason = nav.laneReason;
    let emergency = false;

    if (arc.hitHazard || arc.minClearanceM < 0.85) {
      emergency = true;
      proposedIntent = 'evading';
      this.avoidAlert = 0.85;
      targetSpd = arc.minClearanceM < 0.4 ? 0 : Math.min(targetSpd, Math.max(0, ego.speed * 0.42));
      out.requestBrake = true;
      out.emergencyBrakeStrength = clamp(0.55 + (0.85 - arc.minClearanceM) * 0.38, 0.45, 0.94);
      reason = `Slowing for obstacle (${Math.max(0, arc.minClearanceM).toFixed(1)}m)`;
      diagnostics.logRisk('obstacle', threats.minTtcSec, Math.max(0, arc.minClearanceM));
    } else if (threats.immediateConflict || (leadStopped && threats.leadGapM < Math.max(8.5, stopDist + 7.5))) {
      emergency = threats.immediateConflict || threats.leadGapM < stopDist + 2.0;
      proposedIntent = 'braking';
      this.avoidAlert = 0.9;
      targetSpd = 0;
      out.requestBrake = true;
      const distUrgency = clamp(1 - Math.max(0, threats.leadGapM - 3.5) / Math.max(14, stopDist + 10.0), 0.25, 0.95);
      out.emergencyBrakeStrength = threats.immediateConflict ? 0.96 : distUrgency;
      reason = leadStopped
        ? `Stopping for stopped ${threats.leadRole || 'car'} (${threats.leadGapM.toFixed(1)}m)`
        : `Braking (${threats.crossingSource || 'traffic'})`;
      diagnostics.logRisk(threats.crossingSource || threats.leadRole || 'traffic', threats.minTtcSec, threats.leadGapM);
    } else if (holdingAtSignal) {
      proposedIntent = 'stopped';
      targetSpd = 0;
      out.holdStationary = true;
      out.requestBrake = false;
      reason = out.signalState === 'red' ? 'Holding for red light' : 'Holding for amber light';
    } else if (signalMustStop && signalDistM <= Math.max(18, stopDist + 16)) {
      proposedIntent = 'braking';
      targetSpd = 0;
      const urgency = clamp(1 - Math.max(0, signalDistM - 2.0) / Math.max(18, stopDist + 16), 0.22, 0.88);
      out.requestBrake = true;
      out.emergencyBrakeStrength = urgency;
      reason = signalReason;
    } else if (mustStopForLead || (threats.threatAhead && threats.minTtcSec < brakeLead * 1.65)) {
      emergency = threats.minTtcSec < brakeLead * 0.72;
      proposedIntent = threats.minTtcSec < brakeLead || mustStopForLead ? 'braking' : 'evading';
      this.avoidAlert = 0.55;
      const leadRef = hasLead ? threats.leadSpeedMs : desiredSpeedMs * 0.45;
      const gapErr = hasLead ? threats.leadGapM - desiredFollowGap : -3;
      // Smooth IDM-style speed match with calm deceleration
      targetSpd = Math.min(targetSpd, Math.max(0, leadRef + clamp(gapErr * 0.48, -leadRef, 5.5)));
      if (ego.vLong > targetSpd + 1.0 || gapErr < -0.5) {
        const urgency = clamp(
          Math.max(
            (1 - threats.minTtcSec / (brakeLead * 1.65)) * 0.68,
            gapErr < 0 ? (-gapErr / 18) * 0.75 : 0
          ),
          0.14,
          emergency ? 0.85 : 0.55
        );
        out.requestBrake = true;
        out.emergencyBrakeStrength = urgency;
      }
      reason = threats.crossingRisk
        ? `Yielding to ${threats.crossingSource} (TTC ${threats.minTtcSec.toFixed(1)}s)`
        : `Following ${threats.leadRole || 'traffic'} (${threats.leadGapM.toFixed(0)}m)`;
      diagnostics.logRisk(threats.crossingSource || 'traffic', threats.minTtcSec, threats.closestDistM);
    } else if (road.isMotorway && (nav.laneChangeRequested || nav.laneChangeActive || nav.isFollowingRamp || this.overtakeState === 'passing-left' || this.overtakeState === 'passing-right')) {
      proposedIntent = 'lane-change';
      reason = nav.laneReason;
    } else if (curveLookAhead > 0.36) {
      proposedIntent = 'evading';
      reason = 'Smooth cornering';
    } else {
      proposedIntent = 'cruising';
      reason = out.signalState === 'green' && signalDistM < 45
        ? 'Green light · Proceeding'
        : nav.navActive
          ? nav.laneReason
          : road.nearRampMerge
            ? 'Cruising (ramp caution)'
            : nav.laneReason;
    }

    // Apply hysteresis for non-emergency intent switches (release 'stopped' immediately on green!)
    const greenRelease = this.currentIntent === 'stopped' && proposedIntent === 'cruising' && !holdingAtSignal;
    if (emergency || holdingAtSignal || greenRelease || this.intentHoldTimer <= 0 || proposedIntent === this.currentIntent) {
      if (proposedIntent !== this.currentIntent) {
        this.currentIntent = proposedIntent;
        this.intentHoldTimer = emergency || greenRelease ? 0.2 : 0.5;
      }
    }

    // Full stationary hold whenever stopped for obstacle / parked car / red light (never accidentally reverse!)
    if (targetSpd < 1.0 && ego.vLong < 2.2 && (threats.threatAhead || arc.hitHazard || leadStopped || holdingAtSignal)) {
      out.holdStationary = true;
      out.requestBrake = false;
      this.currentIntent = 'stopped';
      if (!holdingAtSignal) reason = 'Stopped for obstacle';
    }

    // 6. Auto turn-signal determination (driver-relative left/right)
    if (nav.laneChangeRequested && nav.laneChangeDir) {
      out.autoSignal = nav.laneChangeDir;
    } else if (this.overtakeState === 'passing-left') {
      out.autoSignal = 'left';
    } else if (this.overtakeState === 'passing-right') {
      out.autoSignal = 'right';
    } else if (
      road.isMotorway &&
      (nav.isFollowingRamp ||
        (nav.laneChangeActive && Math.abs(nav.goalX - ego.x) > 1.2) ||
        (nav.navActive && Math.abs(nav.goalX - ego.x) > 3.6))
    ) {
      const sideProj = (nav.goalX - ego.x) * ego.rightX + (nav.goalZ - ego.z) * ego.rightZ;
      if (sideProj > 0.65) out.autoSignal = 'right';
      else if (sideProj < -0.65) out.autoSignal = 'left';
    }

    // 7. Critically-damped look-ahead steering controller with yaw-rate damping (eliminates weaving!)
    let finalSteer = arc.bestSteer;
    const dampGain = clamp(0.28 + ego.speed * 0.008, 0.28, 0.52);

    if (road.isMotorway && !arc.hitHazard && !threats.immediateConflict) {
      const targetX = nav.goalX;
      const errX = targetX - ego.x;
      const dirSign = road.headingSouth ? -1 : 1;
      const errRight = errX * dirSign;
      // Ignore tiny sub-8cm lateral noise when already aligned so the wheel stays dead still
      const shapedErr = Math.abs(errRight) < 0.08 && !nav.laneChangeActive ? 0 : errRight;
      const lookAheadDist = clamp(11 + ego.speed * 0.52, 11, 28);
      const maxHeadingAngle = nav.laneChangeActive ? 0.105 : 0.062;
      const desiredYaw = nav.isFollowingRamp
        ? Math.atan2(-(nav.goalX - ego.x), -(nav.goalZ - ego.z))
        : (road.headingSouth ? Math.PI : 0) - clamp(Math.atan2(shapedErr, lookAheadDist), -maxHeadingAngle, maxHeadingAngle);
      const yawErr = wrapAngle(ego.yaw - desiredYaw);
      const maxLaneSteer = nav.isFollowingRamp
        ? 0.55
        : clamp(0.56 - ego.speed * 0.010, 0.20, 0.52);
      // Pure PD heading control (no double-counted errX term!) — positive yawRate counter-steers smoothly to zero
      const laneSteer = clamp(yawErr * 1.45 + ego.yawRate * dampGain, -maxLaneSteer, maxLaneSteer);

      // Only blend in arc steering if an obstacle is getting genuinely close; otherwise track laser-straight
      if (arc.minClearanceM < 2.2) {
        const arcWeight = clamp((2.2 - arc.minClearanceM) / 1.4, 0, 0.55);
        finalSteer = clamp(laneSteer * (1 - arcWeight) + arc.bestSteer * arcWeight, -maxLaneSteer, maxLaneSteer);
      } else {
        finalSteer = laneSteer;
      }
      // Small deadband kills micro-jitter at highway speed
      if (Math.abs(finalSteer) < 0.006 && Math.abs(yawErr) < 0.008) {
        finalSteer = 0;
      }
    } else if (!road.isMotorway && !arc.hitHazard && !threats.immediateConflict) {
      // On Desert / Grid Lab, add yaw-rate damping and blend toward straight goal heading when clear
      const desiredYaw = Math.atan2(-(nav.goalX - ego.x), -(nav.goalZ - ego.z));
      const yawErr = wrapAngle(ego.yaw - desiredYaw);
      const goalSteer = clamp(yawErr * 1.25 + ego.yawRate * (dampGain * 0.85), -0.68, 0.68);
      if (arc.minClearanceM > 2.4 && !threats.crossingRisk) {
        finalSteer = clamp(goalSteer * 0.58 + arc.bestSteer * 0.42, -0.72, 0.72);
      } else {
        finalSteer = clamp(arc.bestSteer + ego.yawRate * (dampGain * 0.55), -0.82, 0.82);
      }
    } else if (!emergency && road.isMotorway) {
      const hiSpeedCap = clamp(0.68 - ego.speed * 0.010, 0.28, 0.68);
      finalSteer = clamp(finalSteer + ego.yawRate * (dampGain * 0.45), -hiSpeedCap, hiSpeedCap);
    }

    // Decision confidence heuristic (0..100, non-ML)
    const clearFactor = clamp((arc.minClearanceM - 0.5) / 4.0, 0, 1);
    const ttcFactor = Number.isFinite(threats.minTtcSec) ? clamp(threats.minTtcSec / 3.5, 0, 1) : 1;
    const confidence = Math.round(
      clamp(28 + clearFactor * 30 + ttcFactor * 24 + gripTrust * 18, 12, 99)
    );

    out.intent = this.currentIntent;
    out.targetSpeedMs = targetSpd;
    out.targetSteer = finalSteer;
    out.confidencePct = confidence;
    out.reason = reason;
    return out;
  }
}
