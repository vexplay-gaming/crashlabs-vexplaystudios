import * as THREE from 'three';
import type { FsdDynamicProp, FsdVehicleSnapshot } from '../fsd';
import type {
  ControlInput,
  FsdHudState,
  FsdIntent,
  MapId,
  StaticBoxCollider,
  SurfaceType,
} from '../types';

export interface FsdCrashParams {
  mapId: MapId;
  x: number;
  z: number;
  speedMs: number;
  impactSpeedMs: number;
  zone: 'front' | 'rear' | 'left' | 'right' | 'roof' | 'engine' | 'glass' | 'wheels';
  source: 'wall' | 'vehicle';
  surface: SurfaceType;
  otherAiRole?: string;
}

/**
 * Compatibility contract implemented by both FSD 3.0 (FsdController)
 * and FSD 4.0 (Fsd4Controller) so CrashLabEngine can swap cleanly.
 */
export interface FsdDriver {
  readonly pathGroup: THREE.Group;
  isEnabled(): boolean;
  setEnabled(enabled: boolean): void;
  resetRuntimeState(): void;
  resetMemory(): void;
  getSpeedLimitKmh(mapId: MapId, playerX: number): number;
  adjustSpeedOffset(deltaKmh: number): void;
  resetSpeedOffset(): void;
  requestLaneChange(dir: 'left' | 'right' | null, mapId: MapId, playerX: number): void;
  consumeLaneChangeCompleted(): boolean;
  recordCrash(params: FsdCrashParams): void;
  computeControl(
    dt: number,
    mapId: MapId,
    player: FsdVehicleSnapshot,
    traffic: FsdVehicleSnapshot[],
    colliders: StaticBoxCollider[],
    props: FsdDynamicProp[]
  ): ControlInput;
  getHudState(mapId: MapId, playerX?: number): FsdHudState;
  dispose(): void;
}

export interface Fsd4ExtendedContext {
  manualGearbox: boolean;
  gearIdx: number;
  longG: number;
  latG: number;
  steerAngle: number;
  grounded: boolean;
  tcEnabled: boolean;
  absEnabled: boolean;
  wheelDamageFL: number;
  wheelDamageFR: number;
  wheelDamageRL: number;
  wheelDamageRR: number;
  damageLeft: number;
  damageRight: number;
  damageFront: number;
  damageRear: number;
  wheelDetachedCount: number;
}

export type RoadZone =
  | 'main-north'
  | 'main-south'
  | 'access-east'
  | 'access-west'
  | 'ramp'
  | 'arena'
  | 'offroad';

export interface EgoState {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ax: number;
  az: number;
  yaw: number;
  yawRate: number;
  fwdX: number;
  fwdZ: number;
  rightX: number;
  rightZ: number;
  vLong: number;
  vLat: number;
  speed: number;
  width: number;
  length: number;
  maxSpeed: number;
  cgHeight: number;
  surface: SurfaceType;
  engineStalled: boolean;
  flipped: boolean;
  damageEngine: number;
}

export interface TrackedTraffic {
  active: boolean;
  id: string;
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevZ: number;
  vx: number;
  vy: number;
  vz: number;
  prevVx: number;
  prevVz: number;
  ax: number;
  az: number;
  yaw: number;
  yawRate: number;
  speed: number;
  width: number;
  length: number;
  cgHeight: number;
  surface: SurfaceType;
  engineStalled: boolean;
  flipped: boolean;
  damageEngine: number;
  aiRole: string;
  onSameRoadSide: boolean;
  oppositeDirection: boolean;
  lastSeenSeq: number;
  hasHistory: boolean;
  distSqToEgo: number;
  distToEgo: number;
  dx: number;
  dz: number;
  fwdProj: number;
  latProj: number;
  laneIdx: number; // -1 if off-main or arena
}

export interface TrackedCollider {
  cx: number;
  cy: number;
  cz: number;
  hx: number;
  hy: number;
  hz: number;
  rotY: number;
  isCircle: boolean;
  kind: StaticBoxCollider['kind'];
  roughRadius: number;
  distSqToEgo: number;
}

export interface TrackedProp {
  x: number;
  z: number;
  radius: number;
  distSqToEgo: number;
}

export interface RoadState {
  mapId: MapId;
  zone: RoadZone;
  isMotorway: boolean;
  headingSouth: boolean;
  onAccessRoad: boolean;
  roadMinX: number;
  roadMaxX: number;
  laneCenters: readonly number[];
  nearestLaneIdx: number;
  speedLimitKmh: number;
  aheadSurface: SurfaceType;
  aheadFriction: number;
  farAheadSurface: SurfaceType;
  farAheadFriction: number;
  activeRampId: string | null;
  activeRampKind: 'on' | 'off' | null;
  nearRampMerge: boolean;
  nearRampCenterX: number;
  nearRampHalfW: number;
  rampTargetX: number;
  onRampTransition: boolean;
}

export type OvertakeState = 'none' | 'evaluating' | 'passing-left' | 'passing-right' | 'returning';

export interface NavigationPlan {
  goalX: number;
  goalZ: number;
  targetLaneX: number;
  laneChangeRequested: boolean;
  laneChangeDir: 'left' | 'right' | null;
  routeIdx: number;
  intersectionCaution: number; // 0..1 (merge/ramp or crossing-conflict zone)
  recommendedMaxSpeedFactor: number; // 0.55..1.0
  routeMode: 'arena-loop' | 'motorway-corridor' | 'ramp-yield' | 'satnav-route' | 'satnav-ramp';
  laneReason: string;
  navActive: boolean;
  navArrived: boolean;
  navDistanceM: number;
  navTargetSpeedCapMs: number;
  isFollowingRamp: boolean;
  laneChangeActive: boolean;
}

export interface ThreatSummary {
  threatAhead: boolean;
  threatCount: number;
  minTtcSec: number;
  closestDistM: number;
  leadVehicleIdx: number; // index into trackedTraffic pool, -1 if none
  leadSpeedMs: number;
  leadGapM: number;
  leadRole: string;
  crossingRisk: boolean;
  crossingSource: string;
  immediateConflict: boolean;
  leftSideBlocked: boolean;
  rightSideBlocked: boolean;
  leftLaneFreeAhead: boolean;
  rightLaneFreeAhead: boolean;
}

export interface ArcPrediction {
  bestSteer: number;
  bestIdx: number;
  bestCost: number;
  minClearanceM: number;
  hitHazard: boolean;
  horizonTime: number;
  evalSpeed: number;
  maxSteerAngle: number;
  wheelbase: number;
  bestArcXs: Float32Array;
  bestArcZs: Float32Array;
  pathSegments: number;
}

export interface DecisionOutput {
  intent: FsdIntent;
  targetSpeedMs: number;
  targetSteer: number;
  requestBrake: boolean;
  emergencyBrakeStrength: number; // 0..1
  holdStationary: boolean;
  reversing: boolean;
  reverseSteer: number;
  overtakeState: OvertakeState;
  confidencePct: number;
  reason: string;
  stuckDetected: boolean;
  autoSignal: 'off' | 'left' | 'right';
  signalState: 'none' | 'green' | 'amber' | 'red';
}

export interface HazardCell4 {
  risk: number; // 0..1
  hits: number;
  lastCause: string;
  updatedAt: number;
}

export interface Fsd4MemoryData {
  version: number;
  episodes: number;
  crashesLearned: number;
  nearMisses: number;
  stuckRecoveries: number;
  totalCleanMeters: number;
  safetyMargin: number;
  wallMargin: number;
  brakingLead: number;
  dodgeAggression: number;
  mapSpeedGain: Record<MapId, number>;
  surfaceGripTrust: Record<SurfaceType, number>;
  roleCaution: Record<string, number>;
  hazards: Record<string, HazardCell4>;
  humanDemo?: {
    totalMeters: number;
    lessons: number;
    smoothnessPct?: number;
    cornerPacePct?: number;
    lastLesson: string;
  };
  lastLesson: string;
}

export const FSD4_STORAGE_KEY = 'crashlab_fsd_memory_v4';
export const FSD4_MEMORY_VERSION = 4;
export const FSD4_MAX_HAZARD_CELLS = 180;
export const FSD4_ARENA_CELL_SIZE = 10;
export const FSD4_MW_Z_CELL_SIZE = 24;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function finiteNumber(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function pointToObbDist(
  px: number,
  pz: number,
  cx: number,
  cz: number,
  hx: number,
  hz: number,
  rotY: number,
  isCircle: boolean
): number {
  const dx = px - cx;
  const dz = pz - cz;
  if (isCircle) {
    return Math.hypot(dx, dz) - hx;
  }
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  const qx = Math.max(Math.abs(lx) - hx, 0);
  const qz = Math.max(Math.abs(lz) - hz, 0);
  if (qx === 0 && qz === 0) {
    return -Math.min(hx - Math.abs(lx), hz - Math.abs(lz));
  }
  return Math.hypot(qx, qz);
}
