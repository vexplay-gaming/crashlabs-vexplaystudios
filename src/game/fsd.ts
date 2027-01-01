import * as THREE from 'three';
import {
  ControlInput,
  FsdHudState,
  FsdIntent,
  MapId,
  StaticBoxCollider,
  SurfaceType,
} from './types';
import {
  ARENA_HALF,
  MOTORWAY_LANES_NORTH,
  querySurfaceInfo,
} from './world';

export interface FsdVehicleSnapshot {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  yawRate: number;
  width: number;
  length: number;
  maxSpeed: number;
  cgHeight: number;
  surface: SurfaceType;
  engineStalled: boolean;
  flipped: boolean;
  damageEngine: number;
  aiRole?: string;
}

export interface FsdDynamicProp {
  x: number;
  z: number;
  radius: number;
}

interface HazardCell {
  risk: number; // 0..1
  hits: number;
  lastCause: string;
  updatedAt: number;
}

interface FsdMemoryData {
  version: number;
  episodes: number;
  crashesLearned: number;
  nearMisses: number;
  stuckRecoveries: number;
  totalCleanMeters: number;
  // Adaptive global policy weights updated online from driving experience
  safetyMargin: number;     // extra meters buffer (1.2 .. 4.8)
  wallMargin: number;       // extra buffer from static colliders (1.1 .. 4.2)
  brakingLead: number;      // TTC seconds to start braking (0.85 .. 2.75)
  dodgeAggression: number;  // swerve preference weight (0.7 .. 2.4)
  // Per-map speed confidence multiplier (0.50 .. 1.18)
  mapSpeedGain: Record<MapId, number>;
  // Per-surface caution multiplier (0.42 .. 1.08)
  surfaceGripTrust: Record<SurfaceType, number>;
  // Per-AI-role caution multiplier learned after getting hit by each driver style (1.0 .. 2.6)
  roleCaution: Record<string, number>;
  // Episodic spatial hazard cells keyed by `${mapId}:${gx}:${gz}`
  hazards: Record<string, HazardCell>;
  lastLesson: string;
}

const STORAGE_KEY = 'crashlab_fsd_memory_v1';
const MEMORY_VERSION = 1;
const MAX_HAZARD_CELLS = 140;
const ARENA_CELL_SIZE = 10;
const MW_Z_CELL_SIZE = 24;

// Arena patrol loop (Desert & Grid Lab) keeping away from walls and mega-jumps
const ARENA_ROUTE: Array<[number, number]> = [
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

// Fine-resolution steering fan (further refined via parabolic interpolation for continuous angles)
const CANDIDATE_STEERS = [
  -0.88, -0.68, -0.50, -0.36, -0.26, -0.18, -0.12, -0.07, -0.03,
  0,
  0.03, 0.07, 0.12, 0.18, 0.26, 0.36, 0.50, 0.68, 0.88,
];

function defaultMemory(): FsdMemoryData {
  return {
    version: MEMORY_VERSION,
    episodes: 1,
    crashesLearned: 0,
    nearMisses: 0,
    stuckRecoveries: 0,
    totalCleanMeters: 0,
    safetyMargin: 2.0,
    wallMargin: 1.8,
    brakingLead: 1.45,
    dodgeAggression: 1.25,
    mapSpeedGain: {
      desert: 0.86,
      grid: 0.84,
      motorway: 0.88,
    },
    surfaceGripTrust: {
      tarmac: 1.0,
      steel: 0.90,
      wet: 0.72,
      gravel: 0.68,
      sand: 0.64,
      ice: 0.48,
    },
    roleCaution: {
      rammer: 1.25,
      cutoff: 1.25,
      brakechecker: 1.35,
      swerver: 1.25,
      tailgater: 1.15,
      blocker: 1.15,
      weaver: 1.2,
      wrongway: 1.5,
    },
    hazards: {},
    lastLesson: 'Calibrating sensors',
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function finiteNumber(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function pointToObbDist(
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

export class FsdController {
  private memory: FsdMemoryData;
  private enabled = false;
  private intent: FsdIntent = 'off';

  // Runtime driving state (zero heap allocations in hot loop)
  private routeIdx = 0;
  private stuckTimer = 0;
  private reverseTimer = 0;
  private reverseSteer = 0.65;
  private consecutiveStucks = 0;
  private lastCrashAtMs = 0;
  private lastNearMissAtMs = 0;
  private lastLearnedSaveAtMs = 0;
  private prevSteer = 0;
  private prevThrottle = 0;
  private prevBrake = 0;
  private prevX = 0;
  private prevZ = 0;
  private hasPrevPos = false;
  private cleanStreakMeters = 0;
  private sessionCrashes = 0;
  private currentLaneTargetX: number = MOTORWAY_LANES_NORTH[1];
  private targetSpeedKmh = 0;
  private laneHoldTimer = 0;
  private avoidAlert = 0;
  private nearMissActiveIds = new Set<string>();
  private lastDangerSource = '';
  private lastDangerSpeed = 0;
  private lastSurfaceSample: SurfaceType = 'tarmac';

  // Lightweight 3D planned-path visualization (hidden when FSD off)
  public readonly pathGroup = new THREE.Group();
  private pathLine: THREE.Line;
  private pathPositions: Float32Array;
  private pathMat: THREE.LineBasicMaterial;
  private pathColor = new THREE.Color(0x34d399);
  private readonly pathSegments = 14;
  private lastPathUpdateMs = 0;

  // Scratch arc preview buffer
  private arcXs = new Float32Array(15);
  private arcZs = new Float32Array(15);
  private bestArcXs = new Float32Array(15);
  private bestArcZs = new Float32Array(15);
  private candScores = new Float32Array(CANDIDATE_STEERS.length);
  private mwHeadingSouth = false;
  private speedOffsetKmh = 0;
  private requestedLaneTargetX: number | null = null;
  private laneChangeCompleted = false;

  constructor() {
    this.memory = this.loadMemory();

    this.pathPositions = new Float32Array((this.pathSegments + 1) * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pathPositions, 3));
    this.pathMat = new THREE.LineBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.pathLine = new THREE.Line(geo, this.pathMat);
    this.pathLine.frustumCulled = false;
    this.pathGroup.add(this.pathLine);
    this.pathGroup.visible = false;
  }

  private loadMemory(): FsdMemoryData {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultMemory();
      const parsed = JSON.parse(raw) as Partial<FsdMemoryData>;
      if (!parsed || parsed.version !== MEMORY_VERSION) return defaultMemory();
      const base = defaultMemory();

      const roleCaution: Record<string, number> = { ...base.roleCaution };
      if (parsed.roleCaution && typeof parsed.roleCaution === 'object') {
        for (const [role, rawValue] of Object.entries(parsed.roleCaution)) {
          if (!role || role.length > 48) continue;
          roleCaution[role] = clamp(finiteNumber(rawValue, 1.15), 1.0, 2.6);
        }
      }

      const hazards: Record<string, HazardCell> = {};
      if (parsed.hazards && typeof parsed.hazards === 'object') {
        for (const [key, rawCell] of Object.entries(parsed.hazards)) {
          if (!rawCell || typeof rawCell !== 'object') continue;
          const cell = rawCell as Partial<HazardCell>;
          const risk = finiteNumber(cell.risk, 0);
          const hits = finiteNumber(cell.hits, 0);
          if (!Number.isFinite(risk) || !Number.isFinite(hits) || hits < 0) continue;
          hazards[key] = {
            risk: clamp(risk, 0, 1),
            hits: Math.max(0, Math.floor(hits)),
            lastCause: typeof cell.lastCause === 'string' ? cell.lastCause.slice(0, 64) : 'unknown',
            updatedAt: Math.max(0, finiteNumber(cell.updatedAt, 0)),
          };
        }
      }

      return {
        version: MEMORY_VERSION,
        episodes: Math.max(1, finiteNumber(parsed.episodes, 1)),
        crashesLearned: Math.max(0, finiteNumber(parsed.crashesLearned, 0)),
        nearMisses: Math.max(0, finiteNumber(parsed.nearMisses, 0)),
        stuckRecoveries: Math.max(0, finiteNumber(parsed.stuckRecoveries, 0)),
        totalCleanMeters: Math.max(0, finiteNumber(parsed.totalCleanMeters, 0)),
        safetyMargin: clamp(finiteNumber(parsed.safetyMargin, base.safetyMargin), 1.2, 4.8),
        wallMargin: clamp(finiteNumber(parsed.wallMargin, base.wallMargin), 1.1, 4.2),
        brakingLead: clamp(finiteNumber(parsed.brakingLead, base.brakingLead), 0.85, 2.75),
        dodgeAggression: clamp(finiteNumber(parsed.dodgeAggression, base.dodgeAggression), 0.7, 2.4),
        mapSpeedGain: {
          desert: clamp(finiteNumber(parsed.mapSpeedGain?.desert, base.mapSpeedGain.desert), 0.50, 1.18),
          grid: clamp(finiteNumber(parsed.mapSpeedGain?.grid, base.mapSpeedGain.grid), 0.50, 1.18),
          motorway: clamp(finiteNumber(parsed.mapSpeedGain?.motorway, base.mapSpeedGain.motorway), 0.50, 1.18),
        },
        surfaceGripTrust: {
          tarmac: clamp(finiteNumber(parsed.surfaceGripTrust?.tarmac, base.surfaceGripTrust.tarmac), 0.65, 1.10),
          steel: clamp(finiteNumber(parsed.surfaceGripTrust?.steel, base.surfaceGripTrust.steel), 0.55, 1.05),
          wet: clamp(finiteNumber(parsed.surfaceGripTrust?.wet, base.surfaceGripTrust.wet), 0.42, 0.98),
          gravel: clamp(finiteNumber(parsed.surfaceGripTrust?.gravel, base.surfaceGripTrust.gravel), 0.40, 0.96),
          sand: clamp(finiteNumber(parsed.surfaceGripTrust?.sand, base.surfaceGripTrust.sand), 0.38, 0.94),
          ice: clamp(finiteNumber(parsed.surfaceGripTrust?.ice, base.surfaceGripTrust.ice), 0.32, 0.86),
        },
        roleCaution,
        hazards,
        lastLesson: typeof parsed.lastLesson === 'string' ? parsed.lastLesson : base.lastLesson,
      };
    } catch {
      return defaultMemory();
    }
  }

  private saveMemory(force = false) {
    const now = performance.now();
    if (!force && now - this.lastLearnedSaveAtMs < 2500) return;
    this.lastLearnedSaveAtMs = now;
    try {
      // Prune lowest-risk hazard cells if table grows large
      const keys = Object.keys(this.memory.hazards);
      if (keys.length > MAX_HAZARD_CELLS) {
        keys.sort((a, b) => (this.memory.hazards[b]?.risk ?? 0) - (this.memory.hazards[a]?.risk ?? 0));
        const trimmed: Record<string, HazardCell> = {};
        for (let i = 0; i < MAX_HAZARD_CELLS; i++) {
          trimmed[keys[i]] = this.memory.hazards[keys[i]];
        }
        this.memory.hazards = trimmed;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.memory));
    } catch {
      // ignore storage quota errors
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.pathGroup.visible = enabled;
    if (enabled) {
      this.memory.episodes += 1;
      this.resetRuntimeState();
      this.intent = 'cruising';
      this.saveMemory(true);
    } else {
      this.intent = 'off';
      this.saveMemory(true);
    }
  }

  public resetRuntimeState() {
    this.stuckTimer = 0;
    this.reverseTimer = 0;
    this.consecutiveStucks = 0;
    this.prevSteer = 0;
    this.prevThrottle = 0;
    this.prevBrake = 0;
    this.hasPrevPos = false;
    this.laneHoldTimer = 0;
    this.avoidAlert = 0;
    this.nearMissActiveIds.clear();
    this.lastDangerSource = '';
    this.lastDangerSpeed = 0;
    this.lastSurfaceSample = 'tarmac';
    this.targetSpeedKmh = 0;
    this.requestedLaneTargetX = null;
    this.laneChangeCompleted = false;
  }

  public getSpeedLimitKmh(mapId: MapId, playerX: number): number {
    if (mapId === 'motorway') {
      return Math.abs(playerX) > 23.5 ? 65 : 110;
    }
    return 65;
  }

  public adjustSpeedOffset(deltaKmh: number) {
    this.speedOffsetKmh = clamp(Math.round((this.speedOffsetKmh + deltaKmh) / 5) * 5, -50, 90);
    this.saveMemory(false);
  }

  public resetSpeedOffset() {
    this.speedOffsetKmh = 0;
  }

  public requestLaneChange(dir: 'left' | 'right' | null, mapId: MapId, playerX: number) {
    if (!dir || mapId !== 'motorway') {
      this.requestedLaneTargetX = null;
      this.laneChangeCompleted = false;
      return;
    }
    const mwSouth = playerX < -0.5;
    this.mwHeadingSouth = mwSouth;
    const onAccessRoad = Math.abs(playerX) > 23.5;

    // Driver-perspective lateral direction: northbound (-Z) left is -X, right is +X; southbound (+Z) left is +X, right is -X
    const stepSign = mwSouth ? (dir === 'left' ? 1 : -1) : (dir === 'left' ? -1 : 1);

    if (onAccessRoad) {
      const lo = mwSouth ? -36.5 : 31.5;
      const hi = mwSouth ? -31.5 : 36.5;
      this.requestedLaneTargetX = clamp(playerX + stepSign * 4.0, lo, hi);
      this.laneHoldTimer = 1.8;
      this.laneChangeCompleted = false;
      return;
    }

    const lanes = mwSouth ? [-12.6, -8.4, -4.2] : [4.2, 8.4, 12.6];
    let nearestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < lanes.length; i++) {
      const d = Math.abs(playerX - lanes[i]);
      if (d < bestD) {
        bestD = d;
        nearestIdx = i;
      }
    }
    const stepIdx = stepSign > 0 ? 1 : -1;
    const targetIdx = clamp(nearestIdx + stepIdx, 0, lanes.length - 1);
    const targetX = lanes[targetIdx];
    this.requestedLaneTargetX = targetX;
    this.currentLaneTargetX = targetX;
    this.laneHoldTimer = 2.0;
    this.laneChangeCompleted = false;
  }

  public consumeLaneChangeCompleted(): boolean {
    if (!this.laneChangeCompleted) return false;
    this.laneChangeCompleted = false;
    return true;
  }

  public resetMemory() {
    this.memory = defaultMemory();
    this.cleanStreakMeters = 0;
    this.sessionCrashes = 0;
    this.resetRuntimeState();
    this.saveMemory(true);
  }

  private hazardKey(mapId: MapId, x: number, z: number): string {
    if (mapId === 'motorway') {
      const laneIdx = Math.round(clamp((x - 2.2) / 4.2, 0, 2));
      const gz = Math.floor(z / MW_Z_CELL_SIZE);
      return `motorway:${laneIdx}:${gz}`;
    }
    const gx = Math.floor(x / ARENA_CELL_SIZE);
    const gz = Math.floor(z / ARENA_CELL_SIZE);
    return `${mapId}:${gx}:${gz}`;
  }

  private queryHazardRisk(mapId: MapId, x: number, z: number): number {
    const key = this.hazardKey(mapId, x, z);
    const cell = this.memory.hazards[key];
    if (!cell) return 0;
    return cell.risk;
  }

  private addHazardRisk(mapId: MapId, x: number, z: number, amount: number, cause: string) {
    const key = this.hazardKey(mapId, x, z);
    const existing = this.memory.hazards[key];
    if (existing) {
      existing.risk = clamp(existing.risk + amount, 0, 1);
      existing.hits += 1;
      existing.lastCause = cause;
      existing.updatedAt = Date.now();
    } else {
      this.memory.hazards[key] = {
        risk: clamp(amount, 0, 1),
        hits: 1,
        lastCause: cause,
        updatedAt: Date.now(),
      };
    }
  }

  /**
   * Called whenever the FSD-controlled player vehicle experiences a real collision.
   * Updates safety margins, braking lead, surface grip trust, role caution, and spatial hazard memory.
   */
  public recordCrash(params: {
    mapId: MapId;
    x: number;
    z: number;
    speedMs: number;
    impactSpeedMs: number;
    zone: 'front' | 'rear' | 'left' | 'right' | 'roof' | 'engine' | 'glass' | 'wheels';
    source: 'wall' | 'vehicle';
    surface: SurfaceType;
    otherAiRole?: string;
  }) {
    if (!this.enabled) return;
    const now = performance.now();
    if (now - this.lastCrashAtMs < 650) return;
    this.lastCrashAtMs = now;

    const sev = clamp(params.impactSpeedMs / 18, 0.2, 1.0);
    this.memory.crashesLearned += 1;
    this.sessionCrashes += 1;
    this.cleanStreakMeters = 0;

    // 1. Update spatial danger memory at crash site
    const causeLabel = params.source === 'wall' ? 'barrier' : params.otherAiRole || 'traffic';
    this.addHazardRisk(params.mapId, params.x, params.z, 0.34 + sev * 0.42, causeLabel);

    // 2. Policy gradient-inspired parameter adaptation based on crash diagnosis
    if (params.source === 'wall') {
      this.memory.wallMargin = clamp(this.memory.wallMargin + 0.24 * sev, 1.1, 4.2);
      this.memory.mapSpeedGain[params.mapId] = clamp(
        this.memory.mapSpeedGain[params.mapId] - 0.055 * sev,
        0.50,
        1.18
      );
      this.memory.lastLesson = `Wider wall buffer (+${(0.24 * sev).toFixed(1)}m)`;
    } else if (params.zone === 'front') {
      this.memory.brakingLead = clamp(this.memory.brakingLead + 0.20 * sev, 0.85, 2.75);
      this.memory.safetyMargin = clamp(this.memory.safetyMargin + 0.22 * sev, 1.2, 4.8);
      this.memory.mapSpeedGain[params.mapId] = clamp(
        this.memory.mapSpeedGain[params.mapId] - 0.045 * sev,
        0.50,
        1.18
      );
      this.memory.lastLesson = `Braking earlier vs ${causeLabel}`;
    } else if (params.zone === 'left' || params.zone === 'right') {
      this.memory.dodgeAggression = clamp(this.memory.dodgeAggression + 0.16 * sev, 0.7, 2.4);
      this.memory.safetyMargin = clamp(this.memory.safetyMargin + 0.28 * sev, 1.2, 4.8);
      this.memory.lastLesson = `Evading ${causeLabel} side-swipes`;
    } else if (params.zone === 'rear') {
      // Rear-ended: keep a cleaner escape gap / slightly faster cruise away from tailgaters
      this.memory.dodgeAggression = clamp(this.memory.dodgeAggression + 0.12 * sev, 0.7, 2.4);
      this.memory.lastLesson = `Escaping ${causeLabel} faster`;
    } else {
      this.memory.mapSpeedGain[params.mapId] = clamp(
        this.memory.mapSpeedGain[params.mapId] - 0.05 * sev,
        0.50,
        1.18
      );
      this.memory.lastLesson = `Lowered speed after impact`;
    }

    // 3. Per-surface grip learning (slow down more on ice/wet/gravel after losing control!)
    if (params.surface !== 'tarmac') {
      this.memory.surfaceGripTrust[params.surface] = clamp(
        this.memory.surfaceGripTrust[params.surface] - 0.07 * sev,
        0.32,
        0.98
      );
      this.memory.lastLesson = `Extra caution on ${params.surface}`;
    }

    // 4. Per-AI-role caution learning
    if (params.otherAiRole) {
      const prev = this.memory.roleCaution[params.otherAiRole] ?? 1.15;
      this.memory.roleCaution[params.otherAiRole] = clamp(prev + 0.18 * sev, 1.0, 2.6);
    }

    // Immediately trigger brief evasive backup if stalled against obstacle
    if (params.speedMs < 3.5 && params.zone === 'front') {
      this.reverseTimer = Math.max(this.reverseTimer, 0.95);
      this.reverseSteer = Math.random() < 0.5 ? -0.78 : 0.78;
    }

    this.lastDangerSource = causeLabel;
    this.lastDangerSpeed = params.impactSpeedMs;
    this.saveMemory(true);
  }

  private recordNearMiss(aiRole?: string) {
    const now = performance.now();
    if (now - this.lastNearMissAtMs < 900) return;
    this.lastNearMissAtMs = now;
    this.memory.nearMisses += 1;
    // Reward dodge intuition slightly
    if (aiRole) {
      const prev = this.memory.roleCaution[aiRole] ?? 1.15;
      this.memory.roleCaution[aiRole] = clamp(prev + 0.03, 1.0, 2.6);
    }
    this.memory.lastLesson = aiRole ? `Dodged ${aiRole}` : 'Clean hazard dodge';
    this.saveMemory(false);
  }

  private rewardCleanDriving(distM: number, mapId: MapId, surface: SurfaceType) {
    if (distM <= 0 || distM > 20) return;
    this.memory.totalCleanMeters += distM;
    this.cleanStreakMeters += distM;

    // Gentle positive reinforcement after clean distance: gradually build speed confidence & relax excess margins
    if (this.cleanStreakMeters >= 90) {
      this.cleanStreakMeters = 0;
      this.memory.mapSpeedGain[mapId] = clamp(this.memory.mapSpeedGain[mapId] + 0.018, 0.50, 1.15);
      if (surface !== 'tarmac') {
        this.memory.surfaceGripTrust[surface] = clamp(this.memory.surfaceGripTrust[surface] + 0.014, 0.32, 0.98);
      }
      // Very gently decay excess caution if driving cleanly without incidents
      this.memory.safetyMargin = clamp(this.memory.safetyMargin - 0.035, 1.55, 4.8);
      this.memory.wallMargin = clamp(this.memory.wallMargin - 0.03, 1.45, 4.2);
      // Decay old hazard cells slightly over time
      const keys = Object.keys(this.memory.hazards);
      for (let i = 0; i < keys.length; i++) {
        const cell = this.memory.hazards[keys[i]];
        cell.risk *= 0.96;
        if (cell.risk < 0.04) delete this.memory.hazards[keys[i]];
      }
      this.saveMemory(false);
    }
  }

  private updateArenaRouteIdx(x: number, z: number) {
    const [gx, gz] = ARENA_ROUTE[this.routeIdx];
    const dist = Math.hypot(gx - x, gz - z);
    if (dist < 22) {
      this.routeIdx = (this.routeIdx + 1) % ARENA_ROUTE.length;
    }
  }

  private pickNearestArenaIdx(x: number, z: number): number {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < ARENA_ROUTE.length; i++) {
      const [rx, rz] = ARENA_ROUTE[i];
      const d = (rx - x) ** 2 + (rz - z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return (best + 1) % ARENA_ROUTE.length;
  }

  /**
   * Computes real-time steering, throttle, brake, and handbrake using:
   * - Velocity-extrapolated multi-horizon arc scoring
   * - Static collider OBB avoidance + dynamic traffic TTC prediction
   * - Learned hazard memory + adaptive safety/speed/surface/role weights
   * - Smart reverse/escape state machine when boxed in
   */
  public computeControl(
    dt: number,
    mapId: MapId,
    player: FsdVehicleSnapshot,
    traffic: FsdVehicleSnapshot[],
    colliders: StaticBoxCollider[],
    props: FsdDynamicProp[]
  ): ControlInput {
    // Prevent frame spikes or invalid deltas from producing extreme steering/timer jumps.
    dt = clamp(finiteNumber(dt, 0), 0, 0.05);

    if (!this.enabled || player.engineStalled || player.flipped) {
      this.intent = !this.enabled ? 'off' : 'stopped';
      this.pathGroup.visible = false;
      return {
        throttle: 0,
        brake: player.engineStalled || player.flipped ? 0.65 : 0,
        steer: 0,
        handbrake: player.engineStalled || player.flipped,
      };
    }

    const speed = Math.hypot(player.vx, player.vz);
    const cosY = Math.cos(player.yaw);
    const sinY = Math.sin(player.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;
    const vLong = player.vx * fwdX + player.vz * fwdZ;

    // Distance & clean-driving reinforcement
    if (this.hasPrevPos) {
      const stepD = Math.hypot(player.x - this.prevX, player.z - this.prevZ);
      if (stepD < 15 && speed > 4) {
        this.rewardCleanDriving(stepD, mapId, player.surface);
      }
    } else {
      if (mapId !== 'motorway') {
        this.routeIdx = this.pickNearestArenaIdx(player.x, player.z);
      } else {
        this.mwHeadingSouth = player.x < -0.5;
        const onAccess = Math.abs(player.x) > 23.5;
        this.currentLaneTargetX = onAccess
          ? (this.mwHeadingSouth ? clamp(player.x, -38.4, -29.6) : clamp(player.x, 29.6, 38.4))
          : (this.mwHeadingSouth ? clamp(player.x, -14.8, -2.8) : clamp(player.x, 2.8, 14.8));
      }
    }
    this.prevX = player.x;
    this.prevZ = player.z;
    this.hasPrevPos = true;

    const isMw = mapId === 'motorway';
    if (isMw) {
      // Follow whichever carriageway side the player is currently on (never fight the median)
      this.mwHeadingSouth = player.x < -0.5;
    }
    this.laneHoldTimer = Math.max(0, this.laneHoldTimer - dt);
    this.avoidAlert = Math.max(0, this.avoidAlert - dt * 1.4);

    // ===== 1. Stuck Detection & Smart Reverse Recovery =====
    if (this.reverseTimer > 0) {
      this.reverseTimer -= dt;
      this.intent = 'reversing';
      // Check rear clearance while reversing so we don't back into a wall/car
      const rearDist = this.probeMinClearance(
        player.x - fwdX * (player.length * 0.5 + 1.6),
        player.z - fwdZ * (player.length * 0.5 + 1.6),
        player.width * 0.52,
        mapId,
        colliders,
        traffic
      );
      if (rearDist < 0.7 && this.reverseTimer > 0.2) {
        this.reverseTimer = 0;
        this.stuckTimer = 0;
      } else {
        const outSteer = clamp(this.reverseSteer, -1, 1);
        this.prevSteer = outSteer;
        this.targetSpeedKmh = -18;
        this.updatePathVisual(player, fwdX, fwdZ, rightX, rightZ, outSteer, 0.2, mapId, true);
        return { throttle: 0, brake: 0.72, steer: outSteer, handbrake: false };
      }
    }

    // Immediate front-block probe
    const noseX = player.x + fwdX * (player.length * 0.5 + 1.4);
    const noseZ = player.z + fwdZ * (player.length * 0.5 + 1.4);
    const frontClear = this.probeMinClearance(noseX, noseZ, player.width * 0.48, mapId, colliders, traffic);

    if ((speed < 1.35 && this.prevThrottle > 0.15) || (speed < 2.2 && frontClear < 1.25)) {
      this.stuckTimer += dt;
      if (this.stuckTimer > 0.95) {
        this.stuckTimer = 0;
        this.consecutiveStucks += 1;
        this.memory.stuckRecoveries += 1;
        this.addHazardRisk(mapId, player.x + fwdX * 3.5, player.z + fwdZ * 3.5, 0.28, 'blocked');
        this.memory.lastLesson = 'Learned blocked spot';
        // Choose reverse steer toward the more open side
        const leftClear = this.probeMinClearance(
          player.x - rightX * 3.4 + fwdX * 2.8,
          player.z - rightZ * 3.4 + fwdZ * 2.8,
          1.2,
          mapId,
          colliders,
          traffic
        );
        const rightClear = this.probeMinClearance(
          player.x + rightX * 3.4 + fwdX * 2.8,
          player.z + rightZ * 3.4 + fwdZ * 2.8,
          1.2,
          mapId,
          colliders,
          traffic
        );
        // Flip direction if repeated stucks occur
        const preferRight = this.consecutiveStucks % 2 === 0 ? rightClear >= leftClear : leftClear > rightClear;
        this.reverseSteer = preferRight ? -0.82 : 0.82;
        this.reverseTimer = Math.min(1.85, 0.95 + this.consecutiveStucks * 0.25);
        this.saveMemory(false);
        this.intent = 'reversing';
        return { throttle: 0, brake: 0.72, steer: this.reverseSteer, handbrake: false };
      }
    } else if (speed > 4.0) {
      this.stuckTimer = Math.max(0, this.stuckTimer - dt * 1.5);
      this.consecutiveStucks = 0;
    }

    // ===== 2. Goal Direction & Adaptive Speed Budget =====
    if (!isMw) {
      this.updateArenaRouteIdx(player.x, player.z);
    }

    // Obey posted road speed limit + user +/- speed offset strictly (default offset is 0)
    const speedLimitKmh = this.getSpeedLimitKmh(mapId, player.x);
    const setSpeedKmh = clamp(speedLimitKmh + this.speedOffsetKmh, 30, 220);
    const limitSpeedMs = Math.min(player.maxSpeed, setSpeedKmh / 3.6);
    const mapGain = this.memory.mapSpeedGain[mapId];

    // Look ahead for slippery surfaces / ramps so FSD slows down BEFORE hitting ice/wet/gravel
    const lookSurfDist = clamp(speed * 0.85, 8, 28);
    const aheadSurf = querySurfaceInfo(player.x + fwdX * lookSurfDist, player.z + fwdZ * lookSurfDist, mapId).surface;
    this.lastSurfaceSample = aheadSurf;
    const gripTrust = Math.min(
      this.memory.surfaceGripTrust[player.surface],
      this.memory.surfaceGripTrust[aheadSurf]
    );
    const damageFactor = clamp(1 - player.damageEngine * 0.35, 0.58, 1.0);
    // Learned caution gently scales speed down when below full confidence, never exceeding the user's set speed!
    const adaptiveCap = clamp(0.84 + mapGain * 0.22, 0.72, 1.0);
    let desiredSpeed = limitSpeedMs * adaptiveCap * Math.min(1, gripTrust / 0.92) * damageFactor;
    desiredSpeed = Math.min(desiredSpeed, limitSpeedMs);

    let goalX = player.x + fwdX * 30;
    let goalZ = player.z + fwdZ * 30;
    if (isMw) {
      // Continuously pick the smoothest open gap anywhere across the carriageway (no fixed lane lock!)
      goalX = this.chooseBestMotorwayCorridor(player, traffic);
      goalZ = player.z + (this.mwHeadingSouth ? 55 : -55);
    } else {
      const [rx, rz] = ARENA_ROUTE[this.routeIdx];
      goalX = rx;
      goalZ = rz;
    }

    // ===== 3. Scan Near-Misses & Active Traffic Threats =====
    let minTtc = Infinity;
    let threatAhead = false;
    let threatRole = '';
    let threatSpeed = desiredSpeed;

    const onAccessNow = isMw && Math.abs(player.x) > 23.5;

    for (let i = 0; i < traffic.length; i++) {
      const other = traffic[i];
      if (other.id === player.id) continue;

      // On the divided motorway, ignore cars across the solid center median or on separate parallel roads
      if (isMw && ((other.x < 0) !== this.mwHeadingSouth || (Math.abs(other.x) > 23.5) !== onAccessNow)) {
        continue;
      }

      const dx = other.x - player.x;
      const dz = other.z - player.z;
      const dist = Math.hypot(dx, dz);
      const safeSum = (player.width + other.width) * 0.5;
      const lenSum = (player.length + other.length) * 0.5;
      const fwdP = dx * fwdX + dz * fwdZ;

      // Track close successful passes as learned near-misses
      if (dist < safeSum + 3.2 && dist > safeSum + 0.4 && speed > 10) {
        if (fwdP < 0 && !this.nearMissActiveIds.has(other.id)) {
          this.nearMissActiveIds.add(other.id);
          this.recordNearMiss(other.aiRole);
        }
      } else if (dist > 14 && this.nearMissActiveIds.has(other.id)) {
        this.nearMissActiveIds.delete(other.id);
      }

      if (dist > 72) continue;

      const latP = dx * rightX + dz * rightZ;
      const roleMult = this.memory.roleCaution[other.aiRole || ''] ?? 1.15;
      const laneGap = isMw
        ? safeSum + clamp(this.memory.safetyMargin * 0.25, 0.45, 1.05)
        : safeSum + this.memory.safetyMargin * (0.55 + 0.25 * roleMult);

      // Relative-motion closest approach catches crossing traffic and converging cars
      const relVx = other.vx - player.vx;
      const relVz = other.vz - player.vz;
      const relSpeedSq = relVx * relVx + relVz * relVz;
      const closestTime = relSpeedSq > 0.04
        ? clamp(-(dx * relVx + dz * relVz) / relSpeedSq, 0, 3.5)
        : 0;
      const closestX = dx + relVx * closestTime;
      const closestZ = dz + relVz * closestTime;
      const closestDist = Math.hypot(closestX, closestZ);
      const dynamicBuffer = isMw ? safeSum + 0.85 : laneGap + 0.8;
      const closingSpeed = dist > 0.01
        ? -((dx * relVx + dz * relVz) / dist)
        : 0;
      const gapDist = Math.max(0, dist - lenSum - this.memory.safetyMargin * 0.35);
      const ttc = closingSpeed > 0.1 ? gapDist / closingSpeed : Infinity;

      const forwardConflict = fwdP > (isMw ? 0 : -lenSum) && Math.abs(latP) < (isMw ? laneGap + 0.45 : laneGap + 1.1);
      const crossingConflict = closestTime > 0.05 && closestDist < dynamicBuffer;
      const immediateConflict = fwdP > -lenSum * 0.25 && Math.abs(latP) < safeSum + 0.7 && dist < lenSum + this.memory.safetyMargin * 0.45;

      if (
        (forwardConflict && (ttc < clamp(this.memory.brakingLead * 2.0, 0.5, 5.5) || immediateConflict)) ||
        crossingConflict ||
        immediateConflict
      ) {
        const threatTime = Number.isFinite(ttc) ? Math.min(ttc, closestTime || ttc) : closestTime;
        minTtc = Math.min(minTtc, Math.max(0, threatTime));
        threatAhead = true;
        threatRole = other.aiRole || 'traffic';
        threatSpeed = Math.max(0, other.vx * fwdX + other.vz * fwdZ);
      }
    }

    // Remove IDs for traffic that despawned so nearMissActiveIds stays bounded
    for (const trackedId of this.nearMissActiveIds) {
      let stillPresent = false;
      for (let i = 0; i < traffic.length; i++) {
        if (traffic[i].id === trackedId) {
          stillPresent = true;
          break;
        }
      }
      if (!stillPresent) this.nearMissActiveIds.delete(trackedId);
    }

    // ===== 4. Multi-Horizon Candidate Arc Scoring =====
    const horizonTime = clamp(1.35 + speed * 0.025, 1.35, 2.35);
    const evalSpeed = Math.max(8, Math.min(speed + 4, desiredSpeed + 3));
    const speedFactor = 1 / (1 + speed * 0.052);
    const maxSteerAngle = 0.56 * (0.34 + 0.66 * speedFactor);
    const wheelbase = Math.max(2.4, player.length * 0.6);

    let bestIdx = Math.floor(CANDIDATE_STEERS.length / 2);
    let bestSteer = 0;
    let bestScore = Infinity;
    let bestClearance = 999;
    let bestHitHazard = false;

    const mwSouth = this.mwHeadingSouth;
    const onAccessRoad = isMw && Math.abs(player.x) > 23.5;
    const roadMinX = onAccessRoad
      ? (mwSouth ? -38.8 : 29.2)
      : (mwSouth ? -15.8 : 1.8);
    const roadMaxX = onAccessRoad
      ? (mwSouth ? -29.2 : 38.8)
      : (mwSouth ? -1.8 : 15.8);
    const mwBaseHeading = mwSouth ? Math.PI : 0;

    const wallPad = this.memory.wallMargin;
    const carPad = this.memory.safetyMargin;

    for (let ci = 0; ci < CANDIDATE_STEERS.length; ci++) {
      const candSteer = CANDIDATE_STEERS[ci];
      const delta = -candSteer * maxSteerAngle;
      // Bicycle-model predicted curvature
      const yawRatePred = clamp((evalSpeed / wheelbase) * Math.tan(delta) * 0.85, -2.1, 2.1);

      let px = player.x;
      let pz = player.z;
      let pyaw = player.yaw;
      const steps = this.pathSegments;
      const stepDt = horizonTime / steps;

      let cost = 0;
      let minClear = 999;
      let hitHazard = false;

      // Quadratic smoothness cost prevents jerky wheel jumps while allowing any smooth turn angle
      const dSteer = candSteer - this.prevSteer;
      cost += dSteer * dSteer * (isMw ? 42 : 24) + Math.abs(dSteer) * (isMw ? 6 : 4);
      cost += candSteer * candSteer * (isMw ? 2.8 : 1.4);

      for (let s = 1; s <= steps; s++) {
        const t = s * stepDt;
        pyaw += yawRatePred * stepDt;
        const stepFwdX = -Math.sin(pyaw);
        const stepFwdZ = -Math.cos(pyaw);
        px += stepFwdX * evalSpeed * stepDt;
        pz += stepFwdZ * evalSpeed * stepDt;

        this.arcXs[s] = px;
        this.arcZs[s] = pz;

        const wTime = 1 - (s - 1) / (steps * 1.15);

        // Smooth motorway road-edge cushion (free to glide anywhere inside the carriageway!)
        if (isMw) {
          const halfW = player.width * 0.5;
          if (px - halfW < roadMinX) {
            cost += (roadMinX - (px - halfW)) * 240 * wTime + 130;
            minClear = Math.min(minClear, px - halfW - roadMinX);
          } else if (px + halfW > roadMaxX) {
            cost += (px + halfW - roadMaxX) * 240 * wTime + 130;
            minClear = Math.min(minClear, roadMaxX - (px + halfW));
          }
          // Gentle continuous drift toward open corridor without magnet-snapping to a fixed lane
          cost += Math.abs(px - goalX) * (1.25 * wTime);
        } else {
          // Arena perimeter safety (stay well inside sand dunes / outer walls)
          const edgeDist = ARENA_HALF - 8 - Math.max(Math.abs(px), Math.abs(pz));
          if (edgeDist < wallPad * 2.2) {
            cost += (wallPad * 2.2 - edgeDist) * 48 * wTime;
            if (edgeDist < 0) cost += 260;
          }
        }

        // Static colliders (buildings, barriers, pillars, walls)
        for (let c = 0; c < colliders.length; c++) {
          const col = colliders[c];
          if (player.y - player.cgHeight > col.cy + col.hy + 0.2) continue;
          const isCircle = col.kind === 'pillar' || col.kind === 'bollard';
          const dCenter = Math.hypot(px - col.cx, pz - col.cz);
          const roughR = Math.hypot(col.hx, col.hz) + wallPad + 2.5;
          if (dCenter > roughR) continue;

          const clear = pointToObbDist(px, pz, col.cx, col.cz, col.hx, col.hz, col.rotY, isCircle) - player.width * 0.52;
          minClear = Math.min(minClear, clear);
          if (clear < 0.2) {
            cost += 580 * wTime + 180;
            hitHazard = true;
          } else if (clear < wallPad) {
            const p = (wallPad - clear) / wallPad;
            cost += p * p * 185 * wTime;
          }
        }

        // Velocity-extrapolated traffic vehicle avoidance with learned role caution!
        for (let j = 0; j < traffic.length; j++) {
          const other = traffic[j];
          if (other.id === player.id) continue;
          const ox = other.x + other.vx * t;
          const oz = other.z + other.vz * t;
          const dRough = Math.hypot(px - ox, pz - oz);
          const roleMult = this.memory.roleCaution[other.aiRole || ''] ?? 1.15;
          const latBuf = carPad * (0.55 + 0.35 * roleMult);
          const maxCheck = (other.length + player.length) * 0.55 + latBuf + 3.0;
          if (dRough > maxCheck) continue;

          const dObb = pointToObbDist(
            px,
            pz,
            ox,
            oz,
            other.width * 0.52 + player.width * 0.44,
            other.length * 0.52 + player.length * 0.42,
            other.yaw + clamp(other.yawRate, -2.5, 2.5) * t,
            false
          );
          minClear = Math.min(minClear, dObb);
          if (dObb < 0.15) {
            cost += 540 * wTime * roleMult + 140;
            hitHazard = true;
          } else if (dObb < latBuf) {
            const p = (latBuf - dObb) / latBuf;
            cost += p * p * 165 * wTime * this.memory.dodgeAggression * roleMult;
          }
        }

        // Dynamic props (soft avoidance on barrels/crates/cones)
        if (s <= 6) {
          for (let k = 0; k < props.length; k++) {
            const pr = props[k];
            const dProp = Math.hypot(px - pr.x, pz - pr.z) - pr.radius - player.width * 0.45;
            if (dProp < 0.8) {
              cost += (0.8 - dProp) * 26 * wTime;
            }
          }
        }

        // Learned spatial hazard memory penalty!
        const memRisk = this.queryHazardRisk(mapId, px, pz);
        if (memRisk > 0.05) {
          cost += memRisk * 68 * wTime;
        }

        // Slippery patch gentle preference to avoid ice if dry tarmac is available nearby
        if (!isMw && s % 3 === 0) {
          const sf = querySurfaceInfo(px, pz, mapId).surface;
          if (sf === 'ice') cost += (1 - this.memory.surfaceGripTrust.ice) * 32 * wTime;
        }
      }

      // Soft heading & corridor alignment at horizon end (lets car angle smoothly through any gap!)
      const endX = this.arcXs[steps];
      const endZ = this.arcZs[steps];
      if (isMw) {
        const endYawErr = Math.abs(wrapAngle(player.yaw + yawRatePred * horizonTime - mwBaseHeading));
        cost += endYawErr * 8.5;
        cost += Math.abs(endX - goalX) * 1.9;
      } else {
        const goalDist = Math.hypot(goalX - endX, goalZ - endZ);
        cost += goalDist * 0.92;
        const desiredHeading = Math.atan2(-(goalX - player.x), -(goalZ - player.z));
        const endHeading = player.yaw + yawRatePred * horizonTime;
        cost += Math.abs(wrapAngle(desiredHeading - endHeading)) * 12;
      }

      this.candScores[ci] = cost;
      if (cost < bestScore) {
        bestScore = cost;
        bestIdx = ci;
        bestSteer = candSteer;
        bestClearance = minClear;
        bestHitHazard = hitHazard;
      }
    }

    // Parabolic sub-step interpolation between neighboring steering scores -> truly continuous angle!
    if (bestIdx > 0 && bestIdx < CANDIDATE_STEERS.length - 1) {
      const yL = this.candScores[bestIdx - 1];
      const yC = this.candScores[bestIdx];
      const yR = this.candScores[bestIdx + 1];
      const denom = yL - 2 * yC + yR;
      if (denom > 1e-4) {
        const shift = clamp(0.5 * (yL - yR) / denom, -0.5, 0.5);
        const targetNeighbor = shift >= 0 ? CANDIDATE_STEERS[bestIdx + 1] : CANDIDATE_STEERS[bestIdx - 1];
        bestSteer = bestSteer + (targetNeighbor - bestSteer) * Math.abs(shift);
      }
    }

    // ===== 5. Speed Control, Progressive Braking & Emergency Evasion =====
    let throttle = 0;
    let brake = 0;
    let handbrake = false;
    let nextIntent: FsdIntent = 'cruising';

    // Reduce corner speed proportionally to steering magnitude & surface grip
    const steerMag = Math.abs(bestSteer);
    const turnSpeedCap = desiredSpeed * clamp(1 - steerMag * 0.36 * (1.2 - gripTrust * 0.4), 0.40, 1.0);
    let targetSpd = turnSpeedCap;

    // Remembered danger zone ahead -> proactively lift off / slow down!
    const aheadRisk = this.queryHazardRisk(
      mapId,
      player.x + fwdX * Math.max(10, speed * 0.7),
      player.z + fwdZ * Math.max(10, speed * 0.7)
    );
    if (aheadRisk > 0.15) {
      targetSpd *= clamp(1 - aheadRisk * 0.42, 0.50, 1.0);
    }

    // Threat TTC braking logic (uses learned brakingLead!)
    const brakeLead = this.memory.brakingLead;
    if (bestHitHazard || bestClearance < 0.85) {
      nextIntent = 'evading';
      this.avoidAlert = 0.85;
      targetSpd = Math.min(targetSpd, Math.max(4, speed * 0.45));
      brake = clamp(0.65 + (0.85 - bestClearance) * 0.25, 0.45, 1.0);
      throttle = 0;
    } else if (threatAhead && minTtc < brakeLead * 1.45) {
      nextIntent = minTtc < brakeLead ? 'braking' : 'evading';
      this.avoidAlert = 0.65;
      const urgency = clamp(1 - minTtc / (brakeLead * 1.45), 0, 1);
      targetSpd = Math.min(targetSpd, Math.max(0, threatSpeed - 2 + (1 - urgency) * 8));
      if (speed > targetSpd + 1.5) {
        brake = clamp(urgency * 1.05, 0.18, 0.96);
        throttle = 0;
      } else {
        throttle = 0.12;
      }
    } else {
      if (isMw && Math.abs(goalX - player.x) > 1.8) {
        nextIntent = 'lane-change';
      } else if (steerMag > 0.34) {
        nextIntent = 'evading';
      } else {
        nextIntent = 'cruising';
      }
      const err = targetSpd - vLong;
      if (err > 1.0) {
        throttle = clamp(err * 0.14 + 0.22, 0.18, gripTrust < 0.65 ? 0.65 : 0.92);
        brake = 0;
      } else if (err < -3.0) {
        brake = clamp((-err - 3.0) * 0.08, 0.08, 0.68);
        throttle = 0;
      } else {
        throttle = clamp(0.18 + err * 0.08, 0, 0.48);
        brake = 0;
      }
    }

    // Silky exponential power-steering response (snappier on emergency dodge, buttery smooth cruising)
    const steerSmoothRate = bestHitHazard || nextIntent === 'evading' ? 9.5 : isMw ? 6.2 : 7.5;
    const smoothSteer = this.prevSteer + (bestSteer - this.prevSteer) * (1 - Math.exp(-steerSmoothRate * dt));
    this.prevSteer = smoothSteer;
    this.prevThrottle = throttle;
    this.prevBrake = brake;
    this.targetSpeedKmh = Math.round(targetSpd * 3.6);
    this.intent = nextIntent;

    // Recompute displayed arc directly from the silky final interpolated steering angle
    {
      const dispDelta = -smoothSteer * maxSteerAngle;
      const dispYawRate = clamp((evalSpeed / wheelbase) * Math.tan(dispDelta) * 0.85, -2.1, 2.1);
      let dpx = player.x;
      let dpz = player.z;
      let dpy = player.yaw;
      const dStepDt = horizonTime / this.pathSegments;
      for (let s = 1; s <= this.pathSegments; s++) {
        dpy += dispYawRate * dStepDt;
        dpx += -Math.sin(dpy) * evalSpeed * dStepDt;
        dpz += -Math.cos(dpy) * evalSpeed * dStepDt;
        this.bestArcXs[s] = dpx;
        this.bestArcZs[s] = dpz;
      }
    }

    this.updatePathVisual(
      player,
      fwdX,
      fwdZ,
      rightX,
      rightZ,
      smoothSteer,
      brake,
      mapId,
      false
    );

    return {
      throttle: clamp(throttle, 0, 1),
      brake: clamp(brake, 0, 1),
      steer: clamp(smoothSteer, -1, 1),
      handbrake,
    };
  }

  private chooseBestMotorwayCorridor(player: FsdVehicleSnapshot, traffic: FsdVehicleSnapshot[]): number {
    // Score continuous lateral positions across the entire carriageway (can glide into ANY lane or open gap!)
    const mwSouth = this.mwHeadingSouth;
    const onAccessRoad = Math.abs(player.x) > 23.5;
    const minX = onAccessRoad
      ? (mwSouth ? -38.4 : 29.6)
      : (mwSouth ? -14.6 : 2.8);
    const maxX = onAccessRoad
      ? (mwSouth ? -29.6 : 38.4)
      : (mwSouth ? -2.8 : 14.6);

    // If the driver signaled a lane change with LB/RB (or Q/E), steer smoothly into that indicated lane
    if (this.requestedLaneTargetX !== null) {
      const targetX = clamp(this.requestedLaneTargetX, minX, maxX);
      this.currentLaneTargetX = this.currentLaneTargetX + (targetX - this.currentLaneTargetX) * 0.28;
      if (Math.abs(player.x - targetX) < 0.65) {
        this.requestedLaneTargetX = null;
        this.laneChangeCompleted = true;
      }
      return targetX;
    }

    const dirZ = mwSouth ? 1 : -1;
    const steps = 12;

    let bestX = clamp(this.currentLaneTargetX, minX, maxX);
    let bestCost = Infinity;

    for (let s = 0; s <= steps; s++) {
      const lx = minX + ((maxX - minX) * s) / steps;
      // Soft continuity bias prevents twitchy hunting without locking into any lane
      let cost = Math.abs(lx - player.x) * 0.42 + Math.abs(lx - this.currentLaneTargetX) * (this.laneHoldTimer > 0 ? 1.6 : 0.45);

      for (let i = 0; i < traffic.length; i++) {
        const other = traffic[i];
        // Ignore vehicles behind the median or on a separate parallel road
        if ((other.x < 0) !== mwSouth) continue;
        if ((Math.abs(other.x) > 23.5) !== onAccessRoad) continue;
        const dzAhead = (other.z - player.z) * dirZ;
        if (dzAhead < -8 || dzAhead > 100) continue;
        const lat = Math.abs(other.x - lx);
        const roleMult = this.memory.roleCaution[other.aiRole || ''] ?? 1.15;
        const safeLat = (player.width + other.width) * 0.5 + 1.15;
        if (lat < safeLat) {
          const nearness = 1 - clamp(Math.max(0, dzAhead) / 100, 0, 1);
          const norm = (safeLat - lat) / safeLat;
          cost += norm * norm * (36 + nearness * 92) * roleMult;
        }
      }

      // Include remembered danger along this corridor ahead
      const riskAhead = this.queryHazardRisk('motorway', lx, player.z + dirZ * 28);
      cost += riskAhead * 26;

      if (cost < bestCost) {
        bestCost = cost;
        bestX = lx;
      }
    }

    // Smoothly drift target corridor instead of jumping instantaneously
    this.currentLaneTargetX = this.currentLaneTargetX + (bestX - this.currentLaneTargetX) * 0.14;
    if (Math.abs(bestX - player.x) > 3.2) {
      this.laneHoldTimer = 0.45;
    }
    return clamp(this.currentLaneTargetX, minX, maxX);
  }

  private probeMinClearance(
    px: number,
    pz: number,
    pad: number,
    mapId: MapId,
    colliders: StaticBoxCollider[],
    traffic: FsdVehicleSnapshot[]
  ): number {
    let minD = 99;
    if (mapId === 'motorway') {
      const onAccessRoad = Math.abs(px) > 23.5;
      const roadMinX = onAccessRoad
        ? (this.mwHeadingSouth ? -38.8 : 29.2)
        : (this.mwHeadingSouth ? -15.8 : 1.8);
      const roadMaxX = onAccessRoad
        ? (this.mwHeadingSouth ? -29.2 : 38.8)
        : (this.mwHeadingSouth ? -1.8 : 15.8);
      minD = Math.min(minD, px - roadMinX - pad, roadMaxX - px - pad);
    } else {
      minD = Math.min(minD, ARENA_HALF - 4 - Math.max(Math.abs(px), Math.abs(pz)) - pad);
    }

    for (let i = 0; i < colliders.length; i++) {
      const col = colliders[i];
      const dRough = Math.hypot(px - col.cx, pz - col.cz);
      if (dRough > Math.hypot(col.hx, col.hz) + 6) continue;
      const isCircle = col.kind === 'pillar' || col.kind === 'bollard';
      minD = Math.min(minD, pointToObbDist(px, pz, col.cx, col.cz, col.hx, col.hz, col.rotY, isCircle) - pad);
    }
    for (let i = 0; i < traffic.length; i++) {
      const o = traffic[i];
      if (Math.hypot(px - o.x, pz - o.z) > Math.hypot(o.width, o.length) + 5) continue;
      minD = Math.min(
        minD,
        pointToObbDist(px, pz, o.x, o.z, o.width * 0.5, o.length * 0.5, o.yaw, false) - pad
      );
    }
    return minD;
  }

  private updatePathVisual(
    player: FsdVehicleSnapshot,
    fwdX: number,
    fwdZ: number,
    _rightX: number,
    _rightZ: number,
    steer: number,
    brake: number,
    mapId: MapId,
    reversing: boolean
  ) {
    const now = performance.now();
    if (now - this.lastPathUpdateMs < 33) return;
    this.lastPathUpdateMs = now;
    this.pathGroup.visible = this.enabled;
    if (!this.enabled) return;

    const attr = this.pathLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = this.pathPositions;
    const baseY = player.y - player.cgHeight + 0.14;
    arr[0] = player.x + fwdX * (reversing ? -player.length * 0.45 : player.length * 0.45);
    arr[1] = baseY;
    arr[2] = player.z + fwdZ * (reversing ? -player.length * 0.45 : player.length * 0.45);

    if (reversing) {
      for (let i = 1; i <= this.pathSegments; i++) {
        const d = i * 0.9;
        const px = arr[0] - fwdX * d + Math.sin(steer) * d * 0.25;
        const pz = arr[2] - fwdZ * d;
        arr[i * 3] = px;
        arr[i * 3 + 1] = querySurfaceInfo(px, pz, mapId).height + 0.16;
        arr[i * 3 + 2] = pz;
      }
      this.pathColor.setHex(0xf59e0b);
    } else {
      for (let i = 1; i <= this.pathSegments; i++) {
        const px = this.bestArcXs[i];
        const pz = this.bestArcZs[i];
        arr[i * 3] = px;
        arr[i * 3 + 1] = querySurfaceInfo(px, pz, mapId).height + 0.16;
        arr[i * 3 + 2] = pz;
      }
      if (brake > 0.35 || this.intent === 'braking') this.pathColor.setHex(0xef4444);
      else if (this.intent === 'evading' || this.intent === 'lane-change') this.pathColor.setHex(0xf59e0b);
      else this.pathColor.setHex(0x34d399);
    }

    this.pathMat.color.copy(this.pathColor);
    attr.needsUpdate = true;
  }

  public getHudState(mapId: MapId, playerX = 0): FsdHudState {
    // Heuristic experience indicator: clean distance and dodges help; repeated crashes reduce it.
    const positiveExperience =
      this.memory.totalCleanMeters / 2200 +
      this.memory.nearMisses * 0.22 +
      this.memory.stuckRecoveries * 0.06;
    const crashPenalty = 1 + this.memory.crashesLearned * 0.28;
    const experience = clamp(positiveExperience / crashPenalty / 4, 0, 1);
    const speedConf = clamp((this.memory.mapSpeedGain[mapId] - 0.5) / 0.65, 0, 1);
    const confidencePct = Math.round(
      clamp(30 + experience * 52 + speedConf * 18 - (this.avoidAlert > 0.4 ? 5 : 0), 10, 99)
    );
    const speedLimitKmh = this.getSpeedLimitKmh(mapId, playerX);
    const setSpeedKmh = clamp(speedLimitKmh + this.speedOffsetKmh, 30, 220);

    return {
      enabled: this.enabled,
      intent: this.intent,
      episodes: this.memory.episodes,
      crashesLearned: this.memory.crashesLearned,
      nearMisses: this.memory.nearMisses,
      stuckRecoveries: this.memory.stuckRecoveries,
      hazardCells: Object.keys(this.memory.hazards).length,
      cleanKm: Math.round(this.memory.totalCleanMeters / 10) / 100,
      confidencePct,
      targetSpeedKmh: this.targetSpeedKmh,
      speedLimitKmh,
      speedOffsetKmh: this.speedOffsetKmh,
      setSpeedKmh,
      speedGainPct: Math.round(this.memory.mapSpeedGain[mapId] * 100),
      lastLesson: this.memory.lastLesson,
      surfaceCaution: this.lastSurfaceSample,
      lastDangerSource: this.lastDangerSource,
      lastDangerSpeedKmh: Math.round(this.lastDangerSpeed * 3.6),
      sessionCrashes: this.sessionCrashes,
    };
  }

  public dispose() {
    this.saveMemory(true);
    this.pathLine.geometry.dispose();
    this.pathMat.dispose();
  }
}
