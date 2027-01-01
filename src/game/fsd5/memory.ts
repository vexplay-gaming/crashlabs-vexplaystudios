import type {
  FsdDecisionLogEntry,
  FsdDiagnosticsSnapshot,
  FsdIntent,
  FsdProfile,
  FsdRiskLogEntry,
  MapId,
  SurfaceType,
} from '../types';
import { clamp, finiteNumber, type FsdCrashParams, type HazardCell4 } from '../fsd4/types';

export const FSD5_STORAGE_KEY = 'crashlab_fsd_memory_v5';
export const FSD5_MEMORY_VERSION = 5;
const MAX_HAZARD_CELLS = 200;
const ARENA_CELL = 10;
const MW_Z_CELL = 24;
const DECISION_LOG_CAP = 24;
const RISK_LOG_CAP = 16;

export interface Fsd5MemoryData {
  version: number;
  episodes: number;
  crashesLearned: number;
  nearMisses: number;
  stuckRecoveries: number;
  totalCleanMeters: number;
  timeHeadwaySec: number; // IDM T headway
  safetyMargin: number;
  wallMargin: number;
  comfortLatG: number;
  mapSpeedGain: Record<MapId, number>;
  surfaceGripTrust: Record<SurfaceType, number>;
  roleCaution: Record<string, number>;
  hazards: Record<string, HazardCell4>;
  humanDemo: {
    totalMeters: number;
    lessons: number;
    smoothnessPct: number;
    cornerPacePct: number;
    lastLesson: string;
  };
  lastLesson: string;
}

function defaultMemory(): Fsd5MemoryData {
  return {
    version: FSD5_MEMORY_VERSION,
    episodes: 1,
    crashesLearned: 0,
    nearMisses: 0,
    stuckRecoveries: 0,
    totalCleanMeters: 0,
    timeHeadwaySec: 1.45,
    safetyMargin: 2.1,
    wallMargin: 1.85,
    comfortLatG: 0.48,
    mapSpeedGain: {
      desert: 0.88,
      grid: 0.86,
      motorway: 0.94,
      gauntlet: 0.84,
    },
    surfaceGripTrust: {
      tarmac: 1.0,
      steel: 0.92,
      wet: 0.72,
      gravel: 0.68,
      sand: 0.64,
      ice: 0.44,
    },
    roleCaution: {
      rammer: 1.38,
      cutoff: 1.35,
      brakechecker: 1.45,
      swerver: 1.32,
      tailgater: 1.22,
      blocker: 1.20,
      weaver: 1.28,
      wrongway: 1.70,
    },
    hazards: {},
    humanDemo: {
      totalMeters: 0,
      lessons: 0,
      smoothnessPct: 82,
      cornerPacePct: 86,
      lastLesson: 'Drive manually to teach FSD 5.0',
    },
    lastLesson: 'FSD 5.0 quintic spline planner ready',
  };
}

/**
 * Isolated persistent memory, ring-buffered decision/risk logs,
 * and Driving DNA tracking for CrashLab FSD 5.0.
 */
export class Fsd5Memory {
  public memory: Fsd5MemoryData;

  private lastSaveMs = 0;
  private lastCrashAtMs = 0;
  private lastNearMissAtMs = 0;
  private lastRiskLogAtMs = 0;
  private lastLoggedIntent: FsdIntent = 'off';
  private lastLoggedReason = '';

  // Perf telemetry
  private avgUpdateMs = 0;
  private peakUpdateMs = 0;
  private lastUpdateMs = 0;
  private stepCount = 0;

  // Session counters
  public sessionCrashes = 0;
  public cleanStreakMeters = 0;
  public sessionDemoMeters = 0;
  public sessionDemoLessons = 0;
  public lastDangerSource = '';
  public lastDangerSpeed = 0;
  public wrapEventsDetected = 0;

  private lastDemoPaceAtMs = 0;
  private lastDemoBrakeAtMs = 0;
  private lastDemoPassAtMs = 0;
  private lastDemoWallAtMs = 0;
  private lastDemoSurfaceAtMs = 0;
  private lastDemoSmoothAtMs = 0;
  private lastDemoCornerAtMs = 0;

  // Cached latest telemetry for HUD
  public activeProfile: FsdProfile = 'standard';
  public signalState: 'none' | 'green' | 'amber' | 'red' = 'none';
  public trackedTraffic = 0;
  public nearbyObstacles = 0;
  public roadZone = 'arena';
  public activeRampId: string | null = null;
  public laneTargetX = 0;
  public overtakeState = 'none';
  public minTtcSec = Infinity;
  public threatCount = 0;
  public threatSource = '';
  public decisionReason = 'Standby';
  public decisionConfidencePct = 0;
  public reverseGuardActive = false;
  public plannerMode = 'quintic-lattice';
  public cutInRisk = false;
  public idmAccelMs2 = 0;
  public latGBudget = 0.48;
  public candidatesEvaluated = 0;
  public selectedOffsetM = 0;

  private readonly decisionBuf: FsdDecisionLogEntry[];
  private decisionHead = 0;
  private decisionCount = 0;

  private readonly riskBuf: FsdRiskLogEntry[];
  private riskHead = 0;
  private riskCount = 0;

  constructor() {
    this.memory = this.loadMemory();
    this.decisionBuf = new Array(DECISION_LOG_CAP);
    for (let i = 0; i < DECISION_LOG_CAP; i++) {
      this.decisionBuf[i] = { timeMs: 0, intent: 'off', reason: '', speedKmh: 0 };
    }
    this.riskBuf = new Array(RISK_LOG_CAP);
    for (let i = 0; i < RISK_LOG_CAP; i++) {
      this.riskBuf[i] = { timeMs: 0, source: '', ttcSec: 0, clearanceM: 0 };
    }
  }

  private loadMemory(): Fsd5MemoryData {
    try {
      const raw = localStorage.getItem(FSD5_STORAGE_KEY);
      if (!raw) return defaultMemory();
      const parsed = JSON.parse(raw) as Partial<Fsd5MemoryData>;
      if (!parsed || parsed.version !== FSD5_MEMORY_VERSION) return defaultMemory();
      const base = defaultMemory();

      const roleCaution: Record<string, number> = { ...base.roleCaution };
      if (parsed.roleCaution && typeof parsed.roleCaution === 'object') {
        for (const [role, val] of Object.entries(parsed.roleCaution)) {
          if (!role || role.length > 48) continue;
          roleCaution[role] = clamp(finiteNumber(val, 1.2), 1.0, 2.8);
        }
      }

      const hazards: Record<string, HazardCell4> = {};
      if (parsed.hazards && typeof parsed.hazards === 'object') {
        let count = 0;
        for (const [key, rawCell] of Object.entries(parsed.hazards)) {
          if (count >= MAX_HAZARD_CELLS) break;
          if (!rawCell || typeof rawCell !== 'object' || key.length > 64) continue;
          const c = rawCell as Partial<HazardCell4>;
          const risk = finiteNumber(c.risk, NaN);
          const hits = finiteNumber(c.hits, NaN);
          if (!Number.isFinite(risk) || !Number.isFinite(hits) || hits < 0) continue;
          hazards[key] = {
            risk: clamp(risk, 0, 1),
            hits: Math.max(0, Math.floor(hits)),
            lastCause: typeof c.lastCause === 'string' ? c.lastCause.slice(0, 48) : 'unknown',
            updatedAt: Math.max(0, finiteNumber(c.updatedAt, 0)),
          };
          count++;
        }
      }

      return {
        version: FSD5_MEMORY_VERSION,
        episodes: Math.max(1, Math.floor(finiteNumber(parsed.episodes, 1))),
        crashesLearned: Math.max(0, Math.floor(finiteNumber(parsed.crashesLearned, 0))),
        nearMisses: Math.max(0, Math.floor(finiteNumber(parsed.nearMisses, 0))),
        stuckRecoveries: Math.max(0, Math.floor(finiteNumber(parsed.stuckRecoveries, 0))),
        totalCleanMeters: Math.max(0, finiteNumber(parsed.totalCleanMeters, 0)),
        timeHeadwaySec: clamp(finiteNumber(parsed.timeHeadwaySec, base.timeHeadwaySec), 0.9, 2.6),
        safetyMargin: clamp(finiteNumber(parsed.safetyMargin, base.safetyMargin), 1.2, 4.8),
        wallMargin: clamp(finiteNumber(parsed.wallMargin, base.wallMargin), 1.1, 4.2),
        comfortLatG: clamp(finiteNumber(parsed.comfortLatG, base.comfortLatG), 0.30, 0.82),
        mapSpeedGain: {
          desert: clamp(finiteNumber(parsed.mapSpeedGain?.desert, base.mapSpeedGain.desert), 0.55, 1.16),
          grid: clamp(finiteNumber(parsed.mapSpeedGain?.grid, base.mapSpeedGain.grid), 0.55, 1.16),
          motorway: clamp(finiteNumber(parsed.mapSpeedGain?.motorway, base.mapSpeedGain.motorway), 0.55, 1.16),
        },
        surfaceGripTrust: {
          tarmac: clamp(finiteNumber(parsed.surfaceGripTrust?.tarmac, base.surfaceGripTrust.tarmac), 0.65, 1.08),
          steel: clamp(finiteNumber(parsed.surfaceGripTrust?.steel, base.surfaceGripTrust.steel), 0.55, 1.05),
          wet: clamp(finiteNumber(parsed.surfaceGripTrust?.wet, base.surfaceGripTrust.wet), 0.42, 0.98),
          gravel: clamp(finiteNumber(parsed.surfaceGripTrust?.gravel, base.surfaceGripTrust.gravel), 0.40, 0.96),
          sand: clamp(finiteNumber(parsed.surfaceGripTrust?.sand, base.surfaceGripTrust.sand), 0.38, 0.94),
          ice: clamp(finiteNumber(parsed.surfaceGripTrust?.ice, base.surfaceGripTrust.ice), 0.28, 0.82),
        },
        roleCaution,
        hazards,
        humanDemo: {
          totalMeters: Math.max(0, finiteNumber(parsed.humanDemo?.totalMeters, 0)),
          lessons: Math.max(0, Math.floor(finiteNumber(parsed.humanDemo?.lessons, 0))),
          smoothnessPct: clamp(finiteNumber(parsed.humanDemo?.smoothnessPct, 82), 25, 100),
          cornerPacePct: clamp(finiteNumber(parsed.humanDemo?.cornerPacePct, 86), 55, 125),
          lastLesson:
            typeof parsed.humanDemo?.lastLesson === 'string'
              ? parsed.humanDemo.lastLesson.slice(0, 64)
              : 'Drive manually to teach FSD 5.0',
        },
        lastLesson: typeof parsed.lastLesson === 'string' ? parsed.lastLesson.slice(0, 64) : base.lastLesson,
      };
    } catch {
      return defaultMemory();
    }
  }

  public saveMemory(force = false) {
    const now = performance.now();
    if (!force && now - this.lastSaveMs < 2500) return;
    this.lastSaveMs = now;
    try {
      const keys = Object.keys(this.memory.hazards);
      if (keys.length > MAX_HAZARD_CELLS) {
        keys.sort((a, b) => (this.memory.hazards[b]?.risk ?? 0) - (this.memory.hazards[a]?.risk ?? 0));
        const trimmed: Record<string, HazardCell4> = {};
        for (let i = 0; i < MAX_HAZARD_CELLS; i++) {
          trimmed[keys[i]] = this.memory.hazards[keys[i]];
        }
        this.memory.hazards = trimmed;
      }
      localStorage.setItem(FSD5_STORAGE_KEY, JSON.stringify(this.memory));
    } catch {
      // ignore quota/privacy errors
    }
  }

  public resetMemory() {
    this.memory = defaultMemory();
    this.sessionCrashes = 0;
    this.cleanStreakMeters = 0;
    this.sessionDemoMeters = 0;
    this.sessionDemoLessons = 0;
    this.lastDangerSource = '';
    this.lastDangerSpeed = 0;
    this.decisionHead = 0;
    this.decisionCount = 0;
    this.riskHead = 0;
    this.riskCount = 0;
    this.lastLoggedIntent = 'off';
    this.lastLoggedReason = '';
    this.saveMemory(true);
  }

  public resetPerfCounters() {
    this.avgUpdateMs = 0;
    this.peakUpdateMs = 0;
    this.lastUpdateMs = 0;
    this.stepCount = 0;
    this.wrapEventsDetected = 0;
  }

  public recordStepTime(elapsedMs: number) {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return;
    this.lastUpdateMs = elapsedMs;
    this.stepCount++;
    if (this.stepCount === 1) {
      this.avgUpdateMs = elapsedMs;
      this.peakUpdateMs = elapsedMs;
    } else {
      this.avgUpdateMs = this.avgUpdateMs * 0.94 + elapsedMs * 0.06;
      if (elapsedMs > this.peakUpdateMs) this.peakUpdateMs = elapsedMs;
      else this.peakUpdateMs *= 0.998;
    }
  }

  public logDecision(intent: FsdIntent, reason: string, speedMs: number) {
    if (intent === this.lastLoggedIntent && reason === this.lastLoggedReason) return;
    this.lastLoggedIntent = intent;
    this.lastLoggedReason = reason;
    const slot = this.decisionBuf[this.decisionHead];
    slot.timeMs = Math.round(performance.now());
    slot.intent = intent;
    slot.reason = reason;
    slot.speedKmh = Math.round(speedMs * 3.6);
    this.decisionHead = (this.decisionHead + 1) % DECISION_LOG_CAP;
    if (this.decisionCount < DECISION_LOG_CAP) this.decisionCount++;
  }

  public logRisk(source: string, ttcSec: number, clearanceM: number) {
    const now = performance.now();
    if (now - this.lastRiskLogAtMs < 420) return;
    this.lastRiskLogAtMs = now;
    const slot = this.riskBuf[this.riskHead];
    slot.timeMs = Math.round(now);
    slot.source = source;
    slot.ttcSec = Number.isFinite(ttcSec) ? Math.round(ttcSec * 100) / 100 : 99;
    slot.clearanceM = Math.round(clearanceM * 10) / 10;
    this.riskHead = (this.riskHead + 1) % RISK_LOG_CAP;
    if (this.riskCount < RISK_LOG_CAP) this.riskCount++;
  }

  private hazardKey(mapId: MapId, x: number, z: number): string {
    if (mapId === 'motorway') {
      const side = x < 0 ? 'S' : 'N';
      const onAccess = Math.abs(x) > 23.5;
      const laneIdx = onAccess
        ? 9
        : side === 'N'
          ? Math.round(clamp((x - 4.2) / 4.2, 0, 2))
          : Math.round(clamp((x + 12.6) / 4.2, 0, 2));
      return `mw5:${side}:${laneIdx}:${Math.floor(z / MW_Z_CELL)}`;
    }
    return `${mapId}5:${Math.floor(x / ARENA_CELL)}:${Math.floor(z / ARENA_CELL)}`;
  }

  public queryHazardRisk(mapId: MapId, x: number, z: number): number {
    const cell = this.memory.hazards[this.hazardKey(mapId, x, z)];
    return cell ? cell.risk : 0;
  }

  public addHazardRisk(mapId: MapId, x: number, z: number, amount: number, cause: string) {
    const key = this.hazardKey(mapId, x, z);
    const ex = this.memory.hazards[key];
    if (ex) {
      ex.risk = clamp(ex.risk + amount, 0, 1);
      ex.hits += 1;
      ex.lastCause = cause.slice(0, 48);
      ex.updatedAt = Date.now();
    } else {
      this.memory.hazards[key] = {
        risk: clamp(amount, 0, 1),
        hits: 1,
        lastCause: cause.slice(0, 48),
        updatedAt: Date.now(),
      };
    }
  }

  public recordCrash(params: FsdCrashParams): boolean {
    const now = performance.now();
    if (now - this.lastCrashAtMs < 650) return false;
    this.lastCrashAtMs = now;

    const sev = clamp(params.impactSpeedMs / 18, 0.2, 1.0);
    this.memory.crashesLearned += 1;
    this.sessionCrashes += 1;
    this.cleanStreakMeters = 0;

    const causeLabel = params.source === 'wall' ? 'barrier' : params.otherAiRole || 'traffic';
    this.addHazardRisk(params.mapId, params.x, params.z, 0.38 + sev * 0.44, causeLabel);

    if (params.source === 'wall') {
      this.memory.wallMargin = clamp(this.memory.wallMargin + 0.24 * sev, 1.1, 4.2);
      this.memory.comfortLatG = clamp(this.memory.comfortLatG - 0.03 * sev, 0.30, 0.82);
      this.memory.lastLesson = `Tighter corner G-limit & wall gap`;
    } else if (params.zone === 'front') {
      this.memory.timeHeadwaySec = clamp(this.memory.timeHeadwaySec + 0.20 * sev, 0.9, 2.6);
      this.memory.safetyMargin = clamp(this.memory.safetyMargin + 0.22 * sev, 1.2, 4.8);
      this.memory.lastLesson = `Longer IDM headway vs ${causeLabel}`;
    } else {
      this.memory.safetyMargin = clamp(this.memory.safetyMargin + 0.22 * sev, 1.2, 4.8);
      this.memory.lastLesson = `Expanded buffer vs ${causeLabel}`;
    }

    if (params.surface !== 'tarmac') {
      this.memory.surfaceGripTrust[params.surface] = clamp(
        this.memory.surfaceGripTrust[params.surface] - 0.06 * sev,
        0.28,
        0.98
      );
    }
    if (params.otherAiRole) {
      const prev = this.memory.roleCaution[params.otherAiRole] ?? 1.2;
      this.memory.roleCaution[params.otherAiRole] = clamp(prev + 0.16 * sev, 1.0, 2.8);
    }

    this.lastDangerSource = causeLabel;
    this.lastDangerSpeed = params.impactSpeedMs;
    this.logRisk(`impact:${causeLabel}`, 0, 0);
    this.logDecision('evading', `Crash recorded (${causeLabel})`, params.speedMs);
    this.saveMemory(true);
    return params.speedMs < 3.5 && params.zone === 'front';
  }

  public recordNearMiss(aiRole?: string) {
    const now = performance.now();
    if (now - this.lastNearMissAtMs < 900) return;
    this.lastNearMissAtMs = now;
    this.memory.nearMisses += 1;
    if (aiRole) {
      this.memory.roleCaution[aiRole] = clamp((this.memory.roleCaution[aiRole] ?? 1.2) + 0.03, 1.0, 2.8);
    }
    this.memory.lastLesson = aiRole ? `Clean predictive pass vs ${aiRole}` : 'Clean spline dodge';
    this.saveMemory(false);
  }

  public recordStuckRecovery(mapId: MapId, x: number, z: number) {
    this.memory.stuckRecoveries += 1;
    this.addHazardRisk(mapId, x, z, 0.30, 'blocked');
    this.memory.lastLesson = 'Mapped blocked corridor';
    this.saveMemory(false);
  }

  public rewardCleanDriving(distM: number, mapId: MapId, surface: SurfaceType) {
    if (distM <= 0 || distM > 20) return;
    this.memory.totalCleanMeters += distM;
    this.cleanStreakMeters += distM;
    if (this.cleanStreakMeters >= 110) {
      this.cleanStreakMeters = 0;
      this.memory.mapSpeedGain[mapId] = clamp(this.memory.mapSpeedGain[mapId] + 0.015, 0.55, 1.16);
      if (surface !== 'tarmac') {
        this.memory.surfaceGripTrust[surface] = clamp(this.memory.surfaceGripTrust[surface] + 0.01, 0.28, 0.98);
      }
      const keys = Object.keys(this.memory.hazards);
      for (let i = 0; i < keys.length; i++) {
        this.memory.hazards[keys[i]].risk *= 0.95;
        if (this.memory.hazards[keys[i]].risk < 0.04) delete this.memory.hazards[keys[i]];
      }
      this.saveMemory(false);
    }
  }

  public resetLearningSession() {
    this.sessionDemoMeters = 0;
    this.sessionDemoLessons = 0;
  }

  private commitDemoLesson(label: string) {
    this.memory.humanDemo.lessons += 1;
    this.memory.humanDemo.lastLesson = label.slice(0, 64);
    this.memory.lastLesson = this.memory.humanDemo.lastLesson;
    this.sessionDemoLessons += 1;
    this.saveMemory(false);
  }

  public recordDemoDistance(
    distM: number,
    mapId: MapId,
    speedMs: number,
    speedLimitMs: number,
    surface: SurfaceType,
    maxWheelSlip: number
  ) {
    if (distM <= 0 || distM > 20) return;
    this.memory.humanDemo.totalMeters += distM;
    this.sessionDemoMeters += distM;
    this.memory.totalCleanMeters += distM * 0.5;
    const now = performance.now();

    if (surface === 'tarmac' && speedMs > 7 && speedLimitMs > 8 && maxWheelSlip < 9 && now - this.lastDemoPaceAtMs > 4000) {
      this.lastDemoPaceAtMs = now;
      const ratio = clamp(speedMs / speedLimitMs, 0.55, 1.16);
      const prev = this.memory.mapSpeedGain[mapId];
      const next = clamp(prev * 0.86 + ratio * 0.14, 0.55, 1.16);
      if (Math.abs(next - prev) >= 0.008) {
        this.memory.mapSpeedGain[mapId] = next;
        this.commitDemoLesson(`Learned ${Math.round(next * 100)}% ${mapId} pace`);
      }
    }

    if (surface !== 'tarmac' && speedMs > 5 && now - this.lastDemoSurfaceAtMs > 3800) {
      this.lastDemoSurfaceAtMs = now;
      const prev = this.memory.surfaceGripTrust[surface];
      if (maxWheelSlip > 16) {
        this.memory.surfaceGripTrust[surface] = clamp(prev - 0.035, 0.28, 0.98);
        this.commitDemoLesson(`Lowered ${surface} trust after slip`);
      }
    }
  }

  public recordDemoBrakingTtc(ttcSec: number, leadRole?: string) {
    const now = performance.now();
    if (now - this.lastDemoBrakeAtMs < 2400) return;
    if (!Number.isFinite(ttcSec) || ttcSec < 0.6 || ttcSec > 4.2) return;
    this.lastDemoBrakeAtMs = now;
    const target = clamp(ttcSec * 0.82, 0.9, 2.6);
    this.memory.timeHeadwaySec = clamp(this.memory.timeHeadwaySec * 0.75 + target * 0.25, 0.9, 2.6);
    this.commitDemoLesson(`Learned ${this.memory.timeHeadwaySec.toFixed(2)}s IDM headway${leadRole ? ` vs ${leadRole}` : ''}`);
  }

  public recordDemoPass(lateralGapM: number, leadRole?: string) {
    const now = performance.now();
    if (now - this.lastDemoPassAtMs < 2600) return;
    if (!Number.isFinite(lateralGapM) || lateralGapM < 0.6 || lateralGapM > 5.2) return;
    this.lastDemoPassAtMs = now;
    this.memory.safetyMargin = clamp(this.memory.safetyMargin * 0.78 + clamp(lateralGapM, 1.2, 4.8) * 0.22, 1.2, 4.8);
    this.commitDemoLesson(`Learned ${this.memory.safetyMargin.toFixed(1)}m pass gap${leadRole ? ` vs ${leadRole}` : ''}`);
  }

  public recordDemoWallClearance(clearanceM: number) {
    const now = performance.now();
    if (now - this.lastDemoWallAtMs < 4000) return;
    if (!Number.isFinite(clearanceM) || clearanceM < 0.6 || clearanceM > 4.6) return;
    this.lastDemoWallAtMs = now;
    this.memory.wallMargin = clamp(this.memory.wallMargin * 0.80 + clamp(clearanceM, 1.1, 4.2) * 0.20, 1.1, 4.2);
    this.commitDemoLesson(`Learned ${this.memory.wallMargin.toFixed(1)}m wall gap`);
  }

  public recordDemoSmoothness(pedalRatePerSec: number) {
    const now = performance.now();
    if (now - this.lastDemoSmoothAtMs < 1400) return;
    if (!Number.isFinite(pedalRatePerSec) || pedalRatePerSec < 0) return;
    this.lastDemoSmoothAtMs = now;
    const score = clamp(100 - pedalRatePerSec * 16, 30, 100);
    this.memory.humanDemo.smoothnessPct = clamp(this.memory.humanDemo.smoothnessPct * 0.86 + score * 0.14, 25, 100);
    this.saveMemory(false);
  }

  public recordDemoCornerPace(latG: number) {
    const now = performance.now();
    if (now - this.lastDemoCornerAtMs < 1600) return;
    if (!Number.isFinite(latG) || latG < 0.18 || latG > 2.0) return;
    this.lastDemoCornerAtMs = now;
    this.memory.comfortLatG = clamp(this.memory.comfortLatG * 0.84 + clamp(latG, 0.30, 0.82) * 0.16, 0.30, 0.82);
    const targetPct = clamp(55 + (latG - 0.15) * 82, 55, 125);
    const prev = this.memory.humanDemo.cornerPacePct;
    const next = clamp(prev * 0.84 + targetPct * 0.16, 55, 125);
    this.memory.humanDemo.cornerPacePct = next;
    if (Math.abs(next - prev) >= 2.2) {
      this.commitDemoLesson(`Comfort ${this.memory.comfortLatG.toFixed(2)}G cornering`);
    }
  }

  public recordDemoCrash(label: string) {
    this.commitDemoLesson(`Mapped crash: ${label}`);
  }

  public getSuggestedProfile(): FsdProfile {
    const smooth = this.memory.humanDemo.smoothnessPct;
    const corner = this.memory.humanDemo.cornerPacePct;
    const pace = (this.memory.mapSpeedGain.desert + this.memory.mapSpeedGain.motorway) * 0.5;
    if (corner >= 98 || (pace >= 0.96 && this.memory.timeHeadwaySec < 1.3)) return 'hurry';
    if (smooth >= 84 && corner <= 80 && this.memory.timeHeadwaySec >= 1.5) return 'chill';
    return 'standard';
  }

  public getHazardCount(): number {
    return Object.keys(this.memory.hazards).length;
  }

  public getConfidencePct(mapId: MapId): number {
    const positive = this.memory.totalCleanMeters / 2000 + this.memory.nearMisses * 0.25;
    const penalty = 1 + this.memory.crashesLearned * 0.24;
    const exp = clamp(positive / penalty / 4, 0, 1);
    const spd = clamp((this.memory.mapSpeedGain[mapId] - 0.55) / 0.61, 0, 1);
    return Math.round(clamp(42 + exp * 42 + spd * 16 - (this.cutInRisk ? 5 : 0), 15, 99));
  }

  public getHudDiagnostics(): FsdDiagnosticsSnapshot {
    const decisionLogs: FsdDecisionLogEntry[] = [];
    for (let i = 0; i < Math.min(8, this.decisionCount); i++) {
      const idx = (this.decisionHead - 1 - i + DECISION_LOG_CAP) % DECISION_LOG_CAP;
      const e = this.decisionBuf[idx];
      decisionLogs.push({ timeMs: e.timeMs, intent: e.intent, reason: e.reason, speedKmh: e.speedKmh });
    }
    const riskLogs: FsdRiskLogEntry[] = [];
    for (let i = 0; i < Math.min(6, this.riskCount); i++) {
      const idx = (this.riskHead - 1 - i + RISK_LOG_CAP) % RISK_LOG_CAP;
      const e = this.riskBuf[idx];
      riskLogs.push({ timeMs: e.timeMs, source: e.source, ttcSec: e.ttcSec, clearanceM: e.clearanceM });
    }

    return {
      avgUpdateMs: Math.round(this.avgUpdateMs * 1000) / 1000,
      peakUpdateMs: Math.round(this.peakUpdateMs * 1000) / 1000,
      lastUpdateMs: Math.round(this.lastUpdateMs * 1000) / 1000,
      trackedTraffic: this.trackedTraffic,
      nearbyObstacles: this.nearbyObstacles,
      roadZone: this.roadZone,
      activeRampId: this.activeRampId,
      laneTargetX: Math.round(this.laneTargetX * 10) / 10,
      overtakeState: this.overtakeState,
      minTtcSec: Number.isFinite(this.minTtcSec) ? Math.round(this.minTtcSec * 100) / 100 : null,
      threatCount: this.threatCount,
      threatSource: this.threatSource,
      decisionReason: this.decisionReason,
      decisionConfidencePct: this.decisionConfidencePct,
      reverseGuardActive: this.reverseGuardActive,
      wrapEventsDetected: this.wrapEventsDetected,
      hazardMemoryCount: this.getHazardCount(),
      safetyMarginM: Math.round(this.memory.safetyMargin * 10) / 10,
      wallMarginM: Math.round(this.memory.wallMargin * 10) / 10,
      brakingLeadSec: Math.round(this.memory.timeHeadwaySec * 100) / 100,
      dodgeAggression: Math.round(this.memory.comfortLatG * 100) / 100,
      demoKm: Math.round(this.memory.humanDemo.totalMeters / 10) / 100,
      demoLessons: this.memory.humanDemo.lessons,
      profile: this.activeProfile,
      signalState: this.signalState,
      smoothnessPct: Math.round(this.memory.humanDemo.smoothnessPct),
      cornerPacePct: Math.round(this.memory.humanDemo.cornerPacePct),
      plannerMode: this.plannerMode,
      cutInRisk: this.cutInRisk,
      idmAccelMs2: Math.round(this.idmAccelMs2 * 100) / 100,
      latGBudget: Math.round(this.latGBudget * 100) / 100,
      candidatesEvaluated: this.candidatesEvaluated,
      selectedOffsetM: Math.round(this.selectedOffsetM * 100) / 100,
      decisionLogs,
      riskLogs,
    };
  }
}
