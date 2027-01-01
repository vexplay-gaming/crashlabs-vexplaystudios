import { getNavDestinationById, type NavDestination } from '../navigation';
import type { FsdIntent, FsdProfile } from '../types';
import {
  ARENA_HALF,
  getMotorwayRampCenterX,
  getSignalPhase,
  getWorldIntersections,
  MOTORWAY_ACCESS_X,
  MOTORWAY_LANES_NORTH,
  MOTORWAY_LANES_SOUTH,
  MOTORWAY_RAMPS,
  querySurfaceInfo,
} from '../world';
import {
  clamp,
  pointToObbDist,
  wrapAngle,
  type EgoState,
  type RoadState,
  type TrackedCollider,
  type TrackedProp,
  type TrackedTraffic,
} from '../fsd4/types';
import type { Fsd5Memory } from './memory';

export const FSD5_CANDIDATE_COUNT = 7;
export const FSD5_SAMPLES = 18;

const ARENA_PATROL: Array<[number, number]> = [
  [0, 68],
  [58, 62],
  [78, 12],
  [72, -52],
  [26, -78],
  [-28, -78],
  [-74, -46],
  [-78, 18],
  [-52, 66],
];

export interface CandidateTrajectory {
  active: boolean;
  targetX: number;
  offsetM: number;
  cost: number;
  minClearanceM: number;
  hitHazard: boolean;
  laneIdx: number;
  isRamp: boolean;
  xs: Float32Array;
  zs: Float32Array;
}

export interface AgentPrediction5 {
  active: boolean;
  poolIdx: number;
  cutInRisk: boolean;
  brakingHard: boolean;
  predEndX: number;
  predEndZ: number;
  riskLevel: 0 | 1 | 2; // 0 safe, 1 yield/cut-in, 2 braking lead
}

export interface Plan5Output {
  intent: FsdIntent;
  targetSpeedMs: number;
  idmAccelMs2: number;
  targetSteer: number;
  requestBrake: boolean;
  brakeStrength: number;
  holdStationary: boolean;
  reversing: boolean;
  reverseSteer: number;
  autoSignal: 'off' | 'left' | 'right';
  signalState: 'none' | 'green' | 'amber' | 'red';
  cutInRisk: boolean;
  cutInSource: string;
  leadPoolIdx: number;
  leadGapM: number;
  minTtcSec: number;
  threatCount: number;
  selectedIdx: number;
  selectedOffsetM: number;
  candidatesEvaluated: number;
  targetLaneX: number;
  overtakeState: string;
  plannerMode: string;
  latGBudget: number;
  reason: string;
}

function quinticBlend(tau: number): number {
  const t = clamp(tau, 0, 1);
  return t * t * t * (10 + t * (-15 + 6 * t));
}

/**
 * FSD 5.0 Trajectory Lattice Planner & Multi-Agent Predictor:
 * - Predicts nearby traffic 4s ahead, flagging lateral cut-ins & hard braking early
 * - Generates 7 smooth 5th-order (quintic) Frenet trajectories per step
 * - Scores collisions, road bounds, comfort Lat-G, hazard memory & lane hysteresis
 * - Optimizes longitudinal speed with a real Intelligent Driver Model (IDM)
 * - Tracks the chosen spline via velocity-scaled Pure-Pursuit + yaw-rate damping
 */
export class Fsd5Planner {
  public readonly candidates: CandidateTrajectory[] = [];
  public readonly agentPreds: AgentPrediction5[] = [];

  public readonly output: Plan5Output = {
    intent: 'off',
    targetSpeedMs: 0,
    idmAccelMs2: 0,
    targetSteer: 0,
    requestBrake: false,
    brakeStrength: 0,
    holdStationary: false,
    reversing: false,
    reverseSteer: 0,
    autoSignal: 'off',
    signalState: 'none',
    cutInRisk: false,
    cutInSource: '',
    leadPoolIdx: -1,
    leadGapM: Infinity,
    minTtcSec: Infinity,
    threatCount: 0,
    selectedIdx: 0,
    selectedOffsetM: 0,
    candidatesEvaluated: 0,
    targetLaneX: 0,
    overtakeState: 'none',
    plannerMode: 'quintic-lattice',
    latGBudget: 0.48,
    reason: 'Standby',
  };

  private routeIdx = 0;
  private initializedMap: string | null = null;
  private currentLaneIdx = 1;
  private lastLaneCount = 0;
  private laneHoldTimer = 0;
  private requestedLaneTargetX: number | null = null;
  private requestedLaneDir: 'left' | 'right' | null = null;
  private laneChangeCompleted = false;
  private stuckTimer = 0;
  private reverseTimer = 0;
  private reverseSteer = 0.78;
  private consecutiveStucks = 0;
  private lastIntent: FsdIntent = 'cruising';
  private intentHoldTimer = 0;
  private nearMissIds = new Set<string>();

  constructor() {
    for (let i = 0; i < FSD5_CANDIDATE_COUNT; i++) {
      this.candidates.push({
        active: false,
        targetX: 0,
        offsetM: 0,
        cost: Infinity,
        minClearanceM: 999,
        hitHazard: false,
        laneIdx: 0,
        isRamp: false,
        xs: new Float32Array(FSD5_SAMPLES + 1),
        zs: new Float32Array(FSD5_SAMPLES + 1),
      });
    }
    for (let i = 0; i < 32; i++) {
      this.agentPreds.push({
        active: false,
        poolIdx: -1,
        cutInRisk: false,
        brakingHard: false,
        predEndX: 0,
        predEndZ: 0,
        riskLevel: 0,
      });
    }
  }

  public reset() {
    this.initializedMap = null;
    this.lastLaneCount = 0;
    this.laneHoldTimer = 0;
    this.requestedLaneTargetX = null;
    this.requestedLaneDir = null;
    this.laneChangeCompleted = false;
    this.stuckTimer = 0;
    this.reverseTimer = 0;
    this.consecutiveStucks = 0;
    this.lastIntent = 'cruising';
    this.intentHoldTimer = 0;
    this.nearMissIds.clear();
  }

  public triggerCrashBackup() {
    this.reverseTimer = Math.max(this.reverseTimer, 0.95);
    this.reverseSteer = Math.random() < 0.5 ? -0.78 : 0.78;
  }

  public requestLaneChange(dir: 'left' | 'right' | null, mapId: string, playerX: number) {
    if (!dir || mapId !== 'motorway') {
      this.requestedLaneTargetX = null;
      this.requestedLaneDir = null;
      this.laneChangeCompleted = false;
      return;
    }
    const south = playerX < -0.5;
    const onAccess = Math.abs(playerX) > 23.5;
    const stepSign = south ? (dir === 'left' ? 1 : -1) : (dir === 'left' ? -1 : 1);
    const lanes = onAccess
      ? south
        ? [-MOTORWAY_ACCESS_X - 1.9, -MOTORWAY_ACCESS_X + 1.9]
        : [MOTORWAY_ACCESS_X - 1.9, MOTORWAY_ACCESS_X + 1.9]
      : south
        ? MOTORWAY_LANES_SOUTH
        : MOTORWAY_LANES_NORTH;
    const nearIdx = this.nearestIdx(lanes, playerX);
    const tgtIdx = clamp(nearIdx + (stepSign > 0 ? 1 : -1), 0, lanes.length - 1);
    this.requestedLaneTargetX = lanes[tgtIdx];
    this.requestedLaneDir = dir;
    this.currentLaneIdx = tgtIdx;
    this.laneHoldTimer = 4.0;
    this.laneChangeCompleted = false;
  }

  public consumeLaneChangeCompleted(): boolean {
    if (!this.laneChangeCompleted) return false;
    this.laneChangeCompleted = false;
    return true;
  }

  private nearestIdx(lanes: readonly number[], x: number): number {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < lanes.length; i++) {
      const d = Math.abs(x - lanes[i]);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  private pickNearestArenaIdx(x: number, z: number): number {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < ARENA_PATROL.length; i++) {
      const d = (ARENA_PATROL[i][0] - x) ** 2 + (ARENA_PATROL[i][1] - z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return (best + 1) % ARENA_PATROL.length;
  }

  public plan(
    dt: number,
    ego: EgoState,
    road: RoadState,
    trafficPool: TrackedTraffic[],
    colliders: TrackedCollider[],
    colliderCount: number,
    props: TrackedProp[],
    propCount: number,
    navDestId: string | null,
    speedOffsetKmh: number,
    profile: FsdProfile,
    simTimeSec: number,
    mem: Fsd5Memory
  ): Plan5Output {
    const out = this.output;
    this.laneHoldTimer = Math.max(0, this.laneHoldTimer - dt);
    this.intentHoldTimer = Math.max(0, this.intentHoldTimer - dt);

    out.requestBrake = false;
    out.brakeStrength = 0;
    out.holdStationary = false;
    out.reversing = false;
    out.autoSignal = 'off';
    out.signalState = 'none';
    out.cutInRisk = false;
    out.cutInSource = '';
    out.leadPoolIdx = -1;
    out.leadGapM = Infinity;
    out.minTtcSec = Infinity;
    out.threatCount = 0;
    out.overtakeState = 'none';

    const profileSpeedMul = profile === 'chill' ? 0.90 : profile === 'hurry' ? 1.12 : 1.0;
    const profileHeadwayMul = profile === 'chill' ? 1.25 : profile === 'hurry' ? 0.78 : 1.0;
    const profileLatGMul = profile === 'chill' ? 0.80 : profile === 'hurry' ? 1.22 : 1.0;
    const latGBudget = clamp(mem.memory.comfortLatG * profileLatGMul, 0.28, 0.92);
    out.latGBudget = latGBudget;

    // Initialize map lane/patrol index cleanly
    if (this.initializedMap !== road.mapId) {
      this.initializedMap = road.mapId;
      if (!road.isMotorway) {
        this.routeIdx = this.pickNearestArenaIdx(ego.x, ego.z);
        this.lastLaneCount = 0;
      } else {
        this.currentLaneIdx = this.nearestIdx(road.laneCenters, ego.x);
        this.lastLaneCount = road.laneCenters.length;
      }
    } else if (road.isMotorway && road.laneCenters.length > 0 && road.laneCenters.length !== this.lastLaneCount) {
      this.currentLaneIdx = this.nearestIdx(road.laneCenters, ego.x);
      this.lastLaneCount = road.laneCenters.length;
    }

    // 1. Multi-Agent 4s Prediction + Cut-In & Hard-Braking Detection
    let leadSpeedMs = 0;
    let leadRole = '';
    const isMw = road.isMotorway;
    const dirZ = road.headingSouth ? 1 : -1;
    for (let i = 0; i < trafficPool.length; i++) {
      const p = this.agentPreds[i];
      const o = trafficPool[i];
      p.active = false;
      p.cutInRisk = false;
      p.brakingHard = false;
      p.riskLevel = 0;
      if (!o.active || o.distToEgo > 115) continue;
      if (isMw && !o.onSameRoadSide) continue;

      p.active = true;
      p.poolIdx = i;
      const predT = 1.85;
      p.predEndX = o.x + o.vx * predT + clamp(o.ax, -8, 8) * 0.25 * predT * predT;
      p.predEndZ = o.z + o.vz * predT + clamp(o.az, -8, 8) * 0.25 * predT * predT;

      const sumW = (ego.width + o.width) * 0.5;
      const sumL = (ego.length + o.length) * 0.5;

      // Track clean passes for adaptive memory
      if (o.distToEgo < sumW + 3.0 && o.distToEgo > sumW + 0.45 && ego.speed > 10) {
        if (o.fwdProj < 0 && !this.nearMissIds.has(o.id)) {
          this.nearMissIds.add(o.id);
          mem.recordNearMiss(o.aiRole || undefined);
        }
      } else if (o.distToEgo > 16 && this.nearMissIds.has(o.id)) {
        this.nearMissIds.delete(o.id);
      }

      // Longitudinal deceleration check (brake-checker / hard stop ahead)
      const oFwdX = -Math.sin(o.yaw);
      const oFwdZ = -Math.cos(o.yaw);
      const oLongAccel = o.ax * oFwdX + o.az * oFwdZ;
      if (oLongAccel < -4.2 && o.fwdProj > 0 && o.fwdProj < 68) {
        p.brakingHard = true;
      }

      // Predictive lateral cut-in detection (car drifting into ego lane within 2.5s!)
      const egoLatVel = o.vx * ego.rightX + o.vz * ego.rightZ;
      const movingTowardUs = Math.sign(o.latProj) !== 0 && egoLatVel * Math.sign(o.latProj) < -0.55;
      const futureLat = o.latProj + egoLatVel * 2.2;
      if (
        !o.oppositeDirection &&
        o.fwdProj > sumL * 0.3 &&
        o.fwdProj < 58 &&
        Math.abs(o.latProj) > sumW * 0.85 &&
        Math.abs(o.latProj) < sumW + 3.4 &&
        movingTowardUs &&
        Math.abs(futureLat) < sumW + 0.95
      ) {
        p.cutInRisk = true;
        p.riskLevel = 1;
        out.cutInRisk = true;
        out.cutInSource = o.aiRole || 'traffic';
        out.threatCount++;
      }

      // Same-lane lead vehicle (includes cars predicted to cut in!)
      const effectiveLat = p.cutInRisk ? futureLat : o.latProj;
      const inBand = o.fwdProj > (isMw ? 0.5 : -sumL * 0.3) && Math.abs(effectiveLat) < sumW + (isMw ? 0.72 : 1.05);
      if (inBand) {
        const gap = Math.max(0, o.fwdProj - sumL);
        const relVx = ego.vx - o.vx;
        const relVz = ego.vz - o.vz;
        const closing = relVx * ego.fwdX + relVz * ego.fwdZ;
        const ttc = closing > 0.2 ? gap / closing : Infinity;
        if (ttc < out.minTtcSec) out.minTtcSec = ttc;
        if (gap < out.leadGapM) {
          out.leadGapM = gap;
          out.leadPoolIdx = i;
          leadSpeedMs = Math.max(0, o.vx * ego.fwdX + o.vz * ego.fwdZ);
          leadRole = o.aiRole || 'traffic';
        }
        if (ttc < 3.6 || gap < 14 || p.brakingHard) {
          p.riskLevel = 1;
          out.threatCount++;
        }
      }
    }
    for (const id of this.nearMissIds) {
      let alive = false;
      for (let i = 0; i < trafficPool.length; i++) {
        if (trafficPool[i].active && trafficPool[i].id === id) { alive = true; break; }
      }
      if (!alive) this.nearMissIds.delete(id);
    }

    // 2. Sat-Nav Destination & Motorway Ramp Routing
    const navDest: NavDestination | null = getNavDestinationById(road.mapId, navDestId);
    let navActive = false;
    let navArrived = false;
    let navSpeedCap = 999;
    let rampActive = false;
    let rampTargetX = ego.x;
    let navGoalX = ego.x;
    let navGoalZ = ego.z + dirZ * 35;
    let navLabel = '';

    if (navDest) {
      navActive = true;
      const dist = Math.hypot(navDest.x - ego.x, navDest.z - ego.z);
      if (dist <= navDest.arrivalRadius) {
        navArrived = true;
        navLabel = `Arrived at ${navDest.shortName}`;
      } else if (!isMw) {
        navGoalX = navDest.x;
        navGoalZ = navDest.z;
        if (dist < 44) navSpeedCap = clamp(Math.sqrt(Math.max(0, dist - navDest.arrivalRadius * 0.55) * 4.5), 2.5, 24);
        navLabel = `Sat-Nav: ${navDest.shortName} (${Math.round(dist)}m)`;
      } else {
        const dOnEast = navDest.x > 23.5;
        const dOnWest = navDest.x < -23.5;
        const sameSide = (dOnEast && !road.headingSouth) || (dOnWest && road.headingSouth) || (!dOnEast && !dOnWest && ((navDest.x >= 0) === !road.headingSouth));
        let ramp: (typeof MOTORWAY_RAMPS)[number] | null = null;
        if (sameSide) {
          if (!road.headingSouth && !road.onAccessRoad && (dOnEast || navDest.id === 'mw_exit_1a')) ramp = MOTORWAY_RAMPS[1];
          else if (!road.headingSouth && road.onAccessRoad && !dOnEast && !dOnWest && navDest.x >= 0) ramp = MOTORWAY_RAMPS[0];
          else if (road.headingSouth && !road.onAccessRoad && (dOnWest || navDest.id === 'mw_exit_1b')) ramp = MOTORWAY_RAMPS[3];
          else if (road.headingSouth && road.onAccessRoad && !dOnWest && !dOnEast && navDest.x < 0) ramp = MOTORWAY_RAMPS[2];
        }
        if (ramp) {
          const entryZ = ramp.side === 1 ? ramp.zEnd : ramp.zStart;
          const exitZ = ramp.side === 1 ? ramp.zStart : ramp.zEnd;
          const distEntry = (entryZ - ego.z) * dirZ;
          const distExit = (exitZ - ego.z) * dirZ;
          if (distExit > 3.0 && ego.z >= ramp.zStart - 16 && ego.z <= ramp.zEnd + 16) {
            const lookZ = clamp(ego.z + dirZ * clamp(ego.speed * 0.6, 14, 28), ramp.zStart, ramp.zEnd);
            rampActive = true;
            rampTargetX = getMotorwayRampCenterX(ramp, lookZ);
            navGoalX = rampTargetX;
            navGoalZ = lookZ;
            navSpeedCap = 17.5;
            navLabel = ramp.id === 'east_off' ? 'Exit 1A spline' : ramp.id === 'west_off' ? 'Exit 1B spline' : 'Merging onto M1';
          } else if (distEntry > 0 && distEntry < 220) {
            navGoalX = ramp.kind === 'off'
              ? (road.headingSouth ? MOTORWAY_LANES_SOUTH[0] : MOTORWAY_LANES_NORTH[2])
              : (road.headingSouth ? -MOTORWAY_ACCESS_X + 1.9 : MOTORWAY_ACCESS_X - 1.9);
            navSpeedCap = distEntry < 55 ? 20.0 : 999;
            navLabel = `Prepare ${ramp.kind} (${Math.round(distEntry)}m)`;
          }
        }
        const sameZDir = (navDest.z - ego.z) * dirZ;
        if (!rampActive && sameZDir > -8 && sameZDir < 75 && Math.abs(navDest.x - ego.x) < 12) {
          navSpeedCap = Math.min(navSpeedCap, clamp(Math.sqrt(Math.max(0, sameZDir - navDest.arrivalRadius * 0.5) * 5.8), 2.5, 30));
          navLabel = `Arriving ${navDest.shortName} (${Math.round(Math.max(0, sameZDir))}m)`;
        }
      }
    } else if (!isMw) {
      const [wx, wz] = ARENA_PATROL[this.routeIdx];
      if (Math.hypot(wx - ego.x, wz - ego.z) < 22) {
        this.routeIdx = (this.routeIdx + 1) % ARENA_PATROL.length;
      }
      navGoalX = ARENA_PATROL[this.routeIdx][0];
      navGoalZ = ARENA_PATROL[this.routeIdx][1];
      navLabel = `Patrol wp ${this.routeIdx + 1}/${ARENA_PATROL.length}`;
    }

    // Immediate arrival stop
    if (navActive && navArrived) {
      out.intent = 'stopped';
      out.targetSpeedMs = 0;
      out.idmAccelMs2 = -3.0;
      out.reason = navLabel;
      out.plannerMode = 'arrival-hold';
      if (ego.vLong < 2.2) out.holdStationary = true;
      else { out.requestBrake = true; out.brakeStrength = 0.72; }
      return out;
    }

    // 3. Active reverse recovery
    if (this.reverseTimer > 0) {
      this.reverseTimer -= dt;
      out.intent = 'reversing';
      out.reversing = true;
      out.reverseSteer = this.reverseSteer;
      out.targetSteer = this.reverseSteer;
      out.targetSpeedMs = -5.0;
      out.reason = 'Reversing out of deadlock';
      out.plannerMode = 'recovery';
      return out;
    }

    // 4. Signalized Intersection Look-Ahead (Desert & Grid Lab)
    const gripTrust = Math.min(
      mem.memory.surfaceGripTrust[ego.surface],
      mem.memory.surfaceGripTrust[road.aheadSurface],
      mem.memory.surfaceGripTrust[road.farAheadSurface] * 1.05
    );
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
        let sx = 0;
        let sz = 0;
        if (Math.abs(ego.fwdZ) > 0.72 && Math.abs(ego.x - inter.cx) < 9.5) { axis = 'ns'; sz = ego.fwdZ >= 0 ? 1 : -1; }
        else if (Math.abs(ego.fwdX) > 0.72 && Math.abs(ego.z - inter.cz) < 9.5) { axis = 'ew'; sx = ego.fwdX >= 0 ? 1 : -1; }
        if (!axis) continue;
        const distToStop = ((inter.cx - sx * inter.stopOffset) - bumperX) * ego.fwdX + ((inter.cz - sz * inter.stopOffset) - bumperZ) * ego.fwdZ;
        if (distToStop < -3.5 || distToStop > 88) continue;
        const phase = getSignalPhase(inter, axis, simTimeSec);
        if (distToStop < signalDistM) {
          signalDistM = distToStop;
          out.signalState = phase;
          const holdAmber = phase === 'amber' && distToStop > Math.max(4.5, stopDist * 0.65);
          if (phase === 'red' || holdAmber) {
            signalMustStop = true;
            signalReason = phase === 'red' ? `Red light (${Math.max(0, distToStop).toFixed(0)}m)` : `Amber light (${Math.max(0, distToStop).toFixed(0)}m)`;
          }
        }
      }
    }
    const holdingAtSignal = signalMustStop && signalDistM <= 4.2 && ego.vLong < 2.6;

    // 5. Stuck detector (never fires while obeying a red light!)
    if (!holdingAtSignal && ego.speed < 1.2 && out.leadGapM > 2.5) {
      this.stuckTimer += dt;
      if (this.stuckTimer > 1.25) {
        this.stuckTimer = 0;
        this.consecutiveStucks++;
        mem.recordStuckRecovery(road.mapId, ego.x + ego.fwdX * 3.0, ego.z + ego.fwdZ * 3.0);
        if (!isMw && this.consecutiveStucks >= 2) this.routeIdx = (this.routeIdx + 1) % ARENA_PATROL.length;
        this.reverseSteer = this.consecutiveStucks % 2 === 0 ? -0.8 : 0.8;
        this.reverseTimer = Math.min(1.8, 0.9 + this.consecutiveStucks * 0.25);
        out.intent = 'reversing';
        out.reversing = true;
        out.reverseSteer = this.reverseSteer;
        out.targetSteer = this.reverseSteer;
        out.reason = 'Stuck escape reversing';
        return out;
      }
    } else if (ego.speed > 4.0 || holdingAtSignal) {
      this.stuckTimer = Math.max(0, this.stuckTimer - dt * 1.5);
      if (ego.speed > 4.0) this.consecutiveStucks = 0;
    }

    // 6. Generate 7 QUINTIC (5th-order) Candidate Trajectories
    const horizonTime = clamp(2.4 + ego.speed * 0.04, 2.4, 4.0);
    const evalDist = clamp(ego.speed * horizonTime, 24, 92);
    const wallPad = mem.memory.wallMargin;
    const carPad = mem.memory.safetyMargin;

    let candCount = 0;
    for (let i = 0; i < FSD5_CANDIDATE_COUNT; i++) this.candidates[i].active = false;

    if (isMw) {
      out.plannerMode = rampActive ? 'quintic-ramp' : 'quintic-lattice';
      const lanes = road.laneCenters;
      const laneTargets: Array<{ x: number; laneIdx: number; isRamp: boolean; bias: number; offsetM: number }> = [];

      if (rampActive) {
        laneTargets.push({ x: rampTargetX, laneIdx: 0, isRamp: true, bias: -8, offsetM: 0 });
        laneTargets.push({ x: rampTargetX - 1.1, laneIdx: 0, isRamp: true, bias: 14, offsetM: -1.1 });
        laneTargets.push({ x: rampTargetX + 1.1, laneIdx: 0, isRamp: true, bias: 14, offsetM: 1.1 });
      } else if (this.requestedLaneTargetX !== null) {
        const tx = clamp(this.requestedLaneTargetX, road.roadMinX + 1.0, road.roadMaxX - 1.0);
        const curX = lanes[clamp(this.currentLaneIdx, 0, lanes.length - 1)] ?? ego.x;
        laneTargets.push({ x: tx, laneIdx: this.currentLaneIdx, isRamp: false, bias: -18, offsetM: 0 });
        laneTargets.push({ x: curX, laneIdx: this.currentLaneIdx, isRamp: false, bias: 18, offsetM: 0 });
        if (Math.abs(ego.x - tx) < 0.55) {
          this.requestedLaneTargetX = null;
          this.requestedLaneDir = null;
          this.laneChangeCompleted = true;
        }
      } else {
        for (let li = 0; li < lanes.length && laneTargets.length < 3; li++) {
          const lx = lanes[li];
          const isCur = li === this.currentLaneIdx;
          const navBias = navActive && !rampActive && Math.abs(navGoalX - lx) < 1.2 ? -22 : 0;
          const holdBias = isCur ? 0 : (this.laneHoldTimer > 0 ? 85 : 28) * Math.abs(li - this.currentLaneIdx);
          laneTargets.push({ x: lx, laneIdx: li, isRamp: false, bias: holdBias + navBias, offsetM: 0 });
        }
        // Subtle in-lane nudge options (±0.8m) to stay smoothly away from cut-in/hugging cars without straddling
        const curX = lanes[clamp(this.currentLaneIdx, 0, lanes.length - 1)] ?? ego.x;
        if (out.cutInRisk || out.threatCount > 0) {
          laneTargets.push({ x: clamp(curX - 0.85, road.roadMinX + 1.1, road.roadMaxX - 1.1), laneIdx: this.currentLaneIdx, isRamp: false, bias: 12, offsetM: -0.85 });
          laneTargets.push({ x: clamp(curX + 0.85, road.roadMinX + 1.1, road.roadMaxX - 1.1), laneIdx: this.currentLaneIdx, isRamp: false, bias: 12, offsetM: 0.85 });
        }
      }

      candCount = Math.min(FSD5_CANDIDATE_COUNT, laneTargets.length);
      for (let ci = 0; ci < candCount; ci++) {
        const tgt = laneTargets[ci];
        const cand = this.candidates[ci];
        cand.active = true;
        cand.targetX = tgt.x;
        cand.offsetM = tgt.offsetM;
        cand.laneIdx = tgt.laneIdx;
        cand.isRamp = tgt.isRamp;
        cand.hitHazard = false;
        cand.minClearanceM = 999;

        const startX = ego.x;
        const startZ = ego.z;
        const endZ = startZ + dirZ * evalDist;
        let cost = tgt.bias;

        // Lateral-G comfort penalty for sharp lane change at high speed
        const dLat = Math.abs(tgt.x - startX);
        const estPeakLatA = (1.875 * dLat) / Math.max(1.2, horizonTime * horizonTime);
        const estLatG = estPeakLatA / 9.81;
        if (estLatG > latGBudget) {
          cost += (estLatG - latGBudget) * 160;
        }
        cost += dLat * (tgt.isRamp ? 0.5 : 1.4);

        for (let s = 0; s <= FSD5_SAMPLES; s++) {
          const tau = s / FSD5_SAMPLES;
          const b = quinticBlend(tau);
          const px = startX + (tgt.x - startX) * b;
          const pz = startZ + (endZ - startZ) * tau;
          cand.xs[s] = px;
          cand.zs[s] = pz;
          if (s === 0) continue;

          const t = tau * horizonTime;
          const wTime = 1 - tau * 0.48;

          // Road boundary check
          if (!tgt.isRamp) {
            const hw = ego.width * 0.5;
            if (px - hw < road.roadMinX) {
              cost += (road.roadMinX - (px - hw)) * 260 * wTime + 180;
              cand.hitHazard = true;
            } else if (px + hw > road.roadMaxX) {
              cost += (px + hw - road.roadMaxX) * 260 * wTime + 180;
              cand.hitHazard = true;
            }
          }

          // Predicted multi-agent collision check (time-shifted!)
          for (let j = 0; j < trafficPool.length; j++) {
            const o = trafficPool[j];
            if (!o.active || !o.onSameRoadSide || o.distToEgo > 110) continue;
            const ox = o.x + o.vx * t + clamp(o.ax, -8, 8) * 0.22 * t * t;
            const oz = o.z + o.vz * t + clamp(o.az, -8, 8) * 0.22 * t * t;
            const roleMult = mem.memory.roleCaution[o.aiRole] ?? 1.2;
            const buf = carPad * (0.48 + 0.34 * roleMult);
            const dObb = pointToObbDist(px, pz, ox, oz, o.width * 0.5 + ego.width * 0.44, o.length * 0.5 + ego.length * 0.42, o.yaw, false);
            if (dObb < cand.minClearanceM) cand.minClearanceM = dObb;
            if (dObb < 0.18) {
              cost += 540 * wTime * roleMult + 140;
              cand.hitHazard = true;
            } else if (dObb < buf) {
              const pen = (buf - dObb) / buf;
              cost += pen * pen * 175 * wTime * roleMult;
            }
          }

          // Hazard memory check
          const memRisk = mem.queryHazardRisk(road.mapId, px, pz);
          if (memRisk > 0.05) cost += memRisk * 60 * wTime;
        }
        cand.cost = cost;
      }
    } else {
      // Arena Maps (Desert / Grid Lab): 7 smooth multi-heading quintic curve trajectories
      out.plannerMode = 'arena-spline-fan';
      const baseHeading = Math.atan2(-(navGoalX - ego.x), -(navGoalZ - ego.z));
      const offsets = [-0.52, -0.32, -0.14, 0, 0.14, 0.32, 0.52];
      candCount = FSD5_CANDIDATE_COUNT;
      const arenaLen = clamp(ego.speed * 1.9, 18, 44);

      for (let ci = 0; ci < candCount; ci++) {
        const offAng = offsets[ci];
        const cand = this.candidates[ci];
        cand.active = true;
        cand.offsetM = offAng * 10;
        cand.laneIdx = 0;
        cand.isRamp = false;
        cand.hitHazard = false;
        cand.minClearanceM = 999;

        const targetHeading = baseHeading + offAng;
        const tFwdX = -Math.sin(targetHeading);
        const tFwdZ = -Math.cos(targetHeading);
        const tRightX = Math.cos(targetHeading);
        const tRightZ = -Math.sin(targetHeading);
        let cost = Math.abs(offAng) * 28 + (offAng * offAng) * 32;

        for (let s = 0; s <= FSD5_SAMPLES; s++) {
          const tau = s / FSD5_SAMPLES;
          const b = quinticBlend(tau);
          const dist = tau * arenaLen;
          // Blend smoothly from ego heading into candidate heading
          const px = ego.x + (ego.fwdX * (1 - b) + tFwdX * b) * dist + tRightX * (offAng * 1.2 * b);
          const pz = ego.z + (ego.fwdZ * (1 - b) + tFwdZ * b) * dist + tRightZ * (offAng * 1.2 * b);
          cand.xs[s] = px;
          cand.zs[s] = pz;
          if (s === 0) continue;

          const t = tau * 1.9;
          const wTime = 1 - tau * 0.45;
          const edge = ARENA_HALF - 8 - Math.max(Math.abs(px), Math.abs(pz));
          if (edge < wallPad * 2.0) cost += (wallPad * 2.0 - edge) * 58 * wTime;
          if (edge < 0) { cost += 260; cand.hitHazard = true; }

          for (let c = 0; c < colliderCount; c++) {
            const col = colliders[c];
            if (Math.hypot(px - col.cx, pz - col.cz) > col.roughRadius + wallPad + 2.5) continue;
            const clr = pointToObbDist(px, pz, col.cx, col.cz, col.hx, col.hz, col.rotY, col.isCircle) - ego.width * 0.52;
            if (clr < cand.minClearanceM) cand.minClearanceM = clr;
            if (clr < 0.25) { cost += 540 * wTime + 180; cand.hitHazard = true; }
            else if (clr < wallPad) {
              const pen = (wallPad - clr) / wallPad;
              cost += pen * pen * 175 * wTime;
            }
          }

          for (let j = 0; j < trafficPool.length; j++) {
            const o = trafficPool[j];
            if (!o.active || o.distToEgo > 90) continue;
            const ox = o.x + o.vx * t;
            const oz = o.z + o.vz * t;
            const dObb = pointToObbDist(px, pz, ox, oz, o.width * 0.52 + ego.width * 0.44, o.length * 0.52 + ego.length * 0.42, o.yaw, false);
            if (dObb < cand.minClearanceM) cand.minClearanceM = dObb;
            if (dObb < 0.2) { cost += 500 * wTime + 140; cand.hitHazard = true; }
            else if (dObb < carPad) {
              const pen = (carPad - dObb) / carPad;
              cost += pen * pen * 150 * wTime;
            }
          }

          if (s <= 6) {
            for (let k = 0; k < propCount; k++) {
              const pr = props[k];
              const dProp = Math.hypot(px - pr.x, pz - pr.z) - pr.radius - ego.width * 0.45;
              if (dProp < 0.85) cost += (0.85 - dProp) * 24 * wTime;
            }
          }

          if (s % 4 === 0) {
            const sf = querySurfaceInfo(px, pz, road.mapId).surface;
            if (sf === 'ice') cost += (1 - mem.memory.surfaceGripTrust.ice) * 28 * wTime;
          }
        }
        cand.cost = cost;
      }
    }

    // Pick lowest-cost trajectory
    let bestIdx = 0;
    let bestCost = Infinity;
    for (let i = 0; i < candCount; i++) {
      if (this.candidates[i].active && this.candidates[i].cost < bestCost) {
        bestCost = this.candidates[i].cost;
        bestIdx = i;
      }
    }
    const chosen = this.candidates[bestIdx];
    out.selectedIdx = bestIdx;
    out.selectedOffsetM = chosen.offsetM;
    out.candidatesEvaluated = candCount;
    out.targetLaneX = isMw ? chosen.targetX : navGoalX;

    if (isMw && !rampActive && this.requestedLaneTargetX === null && chosen.laneIdx !== this.currentLaneIdx && Math.abs(chosen.offsetM) < 0.05) {
      this.currentLaneIdx = chosen.laneIdx;
      this.laneHoldTimer = 4.6;
    }

    // Mark lead vehicle as red risk when braking for it
    if (out.leadPoolIdx >= 0 && out.leadGapM < Math.max(18, stopDist + 10)) {
      this.agentPreds[out.leadPoolIdx].riskLevel = 2;
    }

    // 7. Pure-Pursuit + Active Yaw-Rate Damping Tracker along the chosen spline
    const lookIdx = isMw ? 9 : 7;
    const tx = chosen.xs[Math.min(lookIdx, FSD5_SAMPLES)];
    const tz = chosen.zs[Math.min(lookIdx, FSD5_SAMPLES)];
    const dampGain = clamp(0.30 + ego.speed * 0.008, 0.30, 0.54);
    let steer = 0;

    if (isMw && !rampActive) {
      const errRight = (chosen.targetX - ego.x) * (road.headingSouth ? -1 : 1);
      const shapedErr = Math.abs(errRight) < 0.08 && !this.requestedLaneTargetX ? 0 : errRight;
      const lookL = clamp(12 + ego.speed * 0.54, 12, 30);
      const maxAng = Math.abs(errRight) > 1.2 ? 0.10 : 0.06;
      const desiredYaw = (road.headingSouth ? Math.PI : 0) - clamp(Math.atan2(shapedErr, lookL), -maxAng, maxAng);
      const yawErr = wrapAngle(ego.yaw - desiredYaw);
      const maxSteer = clamp(0.54 - ego.speed * 0.010, 0.20, 0.52);
      steer = clamp(yawErr * 1.48 + ego.yawRate * dampGain, -maxSteer, maxSteer);
      if (Math.abs(steer) < 0.005 && Math.abs(yawErr) < 0.007) steer = 0;
    } else {
      const desiredYaw = Math.atan2(-(tx - ego.x), -(tz - ego.z));
      const yawErr = wrapAngle(ego.yaw - desiredYaw);
      const maxSteer = rampActive ? 0.58 : clamp(0.76 - ego.speed * 0.008, 0.34, 0.76);
      steer = clamp(yawErr * 1.38 + ego.yawRate * (dampGain * 0.9), -maxSteer, maxSteer);
    }
    out.targetSteer = steer;

    // 8. Real Intelligent Driver Model (IDM) Speed & Comfort Optimizer
    const baseLimitKmh = clamp(road.speedLimitKmh + speedOffsetKmh, 30, 220);
    const mapGain = mem.memory.mapSpeedGain[road.mapId];
    const dmgFactor = clamp(1 - ego.damageEngine * 0.35, 0.55, 1.0);
    let v0 = Math.min(
      ego.maxSpeed,
      (baseLimitKmh / 3.6) * profileSpeedMul * clamp(0.84 + mapGain * 0.22, 0.72, 1.08) * Math.min(1, gripTrust / 0.92) * dmgFactor,
      navSpeedCap
    );
    // Lateral-G speed budget limit for smooth corners & ramps
    const estCurv = Math.abs(steer) * 0.045;
    if (estCurv > 0.004) {
      const vCurveMax = Math.sqrt((latGBudget * 9.81) / estCurv);
      v0 = Math.min(v0, Math.max(8, vCurveMax));
    }

    const v = Math.max(0, ego.vLong);
    const aMax = profile === 'chill' ? 2.1 : profile === 'hurry' ? 3.8 : 2.9;
    const bComf = profile === 'chill' ? 2.2 : profile === 'hurry' ? 3.5 : 2.8;
    const T = clamp(mem.memory.timeHeadwaySec * profileHeadwayMul, 0.8, 2.8);
    const s0 = 4.2;

    let idmAccel = aMax * (1 - Math.pow(v / Math.max(2, v0), 4));

    // Lead car / cut-in IDM interaction
    if (out.leadPoolIdx >= 0 && out.leadGapM < 90) {
      const dv = v - leadSpeedMs;
      const sStar = s0 + Math.max(0, v * T + (v * dv) / (2 * Math.sqrt(aMax * bComf)));
      const gap = Math.max(0.5, out.leadGapM);
      const idmCar = aMax * (1 - Math.pow(v / Math.max(2, v0), 4) - Math.pow(sStar / gap, 2));
      idmAccel = Math.min(idmAccel, idmCar);
    }

    // Virtual stationary stop bar obstacle for Red / Amber Traffic Lights
    if (signalMustStop && signalDistM < 80) {
      const gap = Math.max(0.4, signalDistM - 1.5);
      const sStar = 2.0 + Math.max(0, v * 0.9 + (v * v) / (2 * Math.sqrt(aMax * 3.4)));
      const idmSig = aMax * (1 - Math.pow(v / Math.max(2, v0), 4) - Math.pow(sStar / gap, 2));
      idmAccel = Math.min(idmAccel, idmSig);
    }

    idmAccel = clamp(idmAccel, -9.2, aMax);
    out.idmAccelMs2 = idmAccel;
    out.targetSpeedMs = clamp(v + idmAccel * 0.85, 0, v0);

    // 9. Intent, Braking & Auto Turn Signals
    let proposed: FsdIntent = 'cruising';
    let reason = navLabel || `Spline lane ${this.currentLaneIdx + 1}`;
    let emergency = false;

    if (holdingAtSignal) {
      proposed = 'stopped';
      out.holdStationary = true;
      reason = out.signalState === 'red' ? 'Holding at red light' : 'Holding at amber light';
    } else if (out.leadPoolIdx >= 0 && leadSpeedMs < 2.0 && out.leadGapM < 7.5 && v < 2.2) {
      proposed = 'stopped';
      out.holdStationary = true;
      reason = `Stopped behind ${leadRole || 'car'}`;
    } else if (chosen.hitHazard && chosen.minClearanceM < 0.7) {
      proposed = 'braking';
      emergency = true;
      out.requestBrake = true;
      out.brakeStrength = 0.88;
      reason = `Obstacle brake (${Math.max(0, chosen.minClearanceM).toFixed(1)}m)`;
      mem.logRisk('obstacle', out.minTtcSec, Math.max(0, chosen.minClearanceM));
    } else if (signalMustStop && signalDistM < Math.max(20, stopDist + 16)) {
      proposed = 'braking';
      out.requestBrake = true;
      out.brakeStrength = clamp(-idmAccel / 7.5, 0.2, 0.9);
      reason = signalReason;
    } else if (idmAccel < -1.1) {
      proposed = idmAccel < -3.4 ? 'braking' : 'evading';
      emergency = idmAccel < -4.5;
      out.requestBrake = true;
      out.brakeStrength = clamp(-idmAccel / 7.8, 0.14, 0.92);
      reason = out.cutInRisk
        ? `Cut-in yield (${out.cutInSource})`
        : out.leadPoolIdx >= 0
          ? `IDM follow ${leadRole} (${out.leadGapM.toFixed(0)}m)`
          : 'Smooth curve braking';
      if (out.cutInRisk || idmAccel < -3.5) {
        mem.logRisk(out.cutInSource || leadRole || 'traffic', out.minTtcSec, out.leadGapM);
      }
    } else if (isMw && (rampActive || this.requestedLaneTargetX !== null || Math.abs(chosen.targetX - ego.x) > 1.35)) {
      proposed = 'lane-change';
      out.overtakeState = (chosen.targetX - ego.x) * (road.headingSouth ? -1 : 1) > 0 ? 'passing-right' : 'passing-left';
      reason = rampActive ? navLabel : `Spline shift (${out.overtakeState === 'passing-left' ? 'left' : 'right'})`;
    } else if (out.cutInRisk) {
      proposed = 'evading';
      reason = `Anticipating ${out.cutInSource} cut-in`;
    } else {
      proposed = 'cruising';
      reason = out.signalState === 'green' && signalDistM < 42 ? 'Green light · Proceeding' : navLabel || `Locked in lane ${this.currentLaneIdx + 1}`;
    }

    const greenRelease = this.lastIntent === 'stopped' && proposed === 'cruising' && !holdingAtSignal;
    if (emergency || holdingAtSignal || greenRelease || this.intentHoldTimer <= 0 || proposed === this.lastIntent) {
      if (proposed !== this.lastIntent) {
        this.lastIntent = proposed;
        this.intentHoldTimer = emergency || greenRelease ? 0.2 : 0.45;
      }
    }
    out.intent = this.lastIntent;
    out.reason = reason;

    // Auto turn signals
    if (this.requestedLaneDir) {
      out.autoSignal = this.requestedLaneDir;
    } else if (isMw && (rampActive || Math.abs(chosen.targetX - ego.x) > 1.35)) {
      const sideProj = (chosen.targetX - ego.x) * ego.rightX;
      if (sideProj > 0.55) out.autoSignal = 'right';
      else if (sideProj < -0.55) out.autoSignal = 'left';
    }

    return out;
  }
}
