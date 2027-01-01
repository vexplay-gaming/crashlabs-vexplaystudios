import type {
  FsdDecisionLogEntry,
  FsdDiagnosticsSnapshot,
  FsdIntent,
  FsdProfile,
  FsdRiskLogEntry,
  MapId,
  SurfaceType,
} from '../types';
import {
  clamp,
  finiteNumber,
  FSD4_ARENA_CELL_SIZE,
  FSD4_MAX_HAZARD_CELLS,
  FSD4_MEMORY_VERSION,
  FSD4_MW_Z_CELL_SIZE,
  FSD4_STORAGE_KEY,
  type Fsd4MemoryData,
  type FsdCrashParams,
  type HazardCell4,
} from './types';

const DECISION_LOG_CAP = 24;
const RISK_LOG_CAP = 16;

function defaultMemory(): Fsd4MemoryData {
  return {
    version: FSD4_MEMORY_VERSION,
    episodes: 1,
    crashesLearned: 0,
    nearMisses: 0,
    stuckRecoveries: 0,
    totalCleanMeters: 0,
    safetyMargin: 2.2,
    wallMargin: 1.9,
    brakingLead: 1.55,
    dodgeAggression: 1.2,
    mapSpeedGain: {
      desert: 0.86,
      grid: 0.84,
      motorway: 0.90,
    },
    surfaceGripTrust: {
      tarmac: 1.0,
      steel: 0.90,
      wet: 0.72,
      gravel: 0.68,
      sand: 0.64,
      ice: 0.46,
    },
    roleCaution: {
      rammer: 1.30,
      cutoff: 1.28,
      brakechecker: 1.40,
      swerver: 1.26,
      tailgater: 1.18,
      blocker: 1.18,
      weaver: 1.22,
      wrongway: 1.60,
    },
    hazards: {},
    humanDemo: {
      totalMeters: 0,
      lessons: 0,
      smoothnessPct: 78,
      cornerPacePct: 85,
      lastLesson: 'Drive manually to teach FSD 4.0',
    },
    lastLesson: 'FSD 4.0 rule-based policy ready',
  };
}

/**
 * Diagnostics, fixed-size ring-buffer logging, performance telemetry,
 * and isolated v4 rule-based adaptation memory (localStorage).
 *
 * NOTE: This uses deterministic online rule-based parameter adaptation —
 * it does NOT use machine learning or neural networks.
 */
export class Fsd4Diagnostics {
  public memory: Fsd4MemoryData;

  private lastSaveMs = 0;
  private lastCrashAtMs = 0;
  private lastNearMissAtMs = 0;
  private lastRiskLogAtMs = 0;
  private lastLoggedIntent: FsdIntent = 'off';
  private lastLoggedReason = '';

  // Performance counters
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
  private lastDemoLessonAtMs = 0;
  private lastDemoPaceAtMs = 0;
  private lastDemoBrakeAtMs = 0;
  private lastDemoPassAtMs = 0;
  private lastDemoWallAtMs = 0;
  private lastDemoSurfaceAtMs = 0;
  private lastDemoEvadeAtMs = 0;
  private lastDemoSmoothAtMs = 0;
  private lastDemoCornerAtMs = 0;

  // Cached latest values for HUD diagnostics snapshot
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

  // Pre-allocated fixed-capacity ring buffers
  private decisionBuf: FsdDecisionLogEntry[];
  private decisionHead = 0;
  private decisionCount = 0;

  private riskBuf: FsdRiskLogEntry[];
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

  private loadMemory(): Fsd4MemoryData {
    try {
      const raw = localStorage.getItem(FSD4_STORAGE_KEY);
      if (!raw) return defaultMemory();
      const parsed = JSON.parse(raw) as Partial<Fsd4MemoryData>;
      if (!parsed || parsed.version !== FSD4_MEMORY_VERSION) return defaultMemory();
      const base = defaultMemory();

      const roleCaution: Record<string, number> = { ...base.roleCaution };
      if (parsed.roleCaution && typeof parsed.roleCaution === 'object') {
        for (const [role, val] of Object.entries(parsed.roleCaution)) {
          if (!role || role.length > 48) continue;
          roleCaution[role] = clamp(finiteNumber(val, 1.15), 1.0, 2.8);
        }
      }

      const hazards: Record<string, HazardCell4> = {};
      if (parsed.hazards && typeof parsed.hazards === 'object') {
        let count = 0;
        for (const [key, rawCell] of Object.entries(parsed.hazards)) {
          if (count >= FSD4_MAX_HAZARD_CELLS) break;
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
        version: FSD4_MEMORY_VERSION,
        episodes: Math.max(1, Math.floor(finiteNumber(parsed.episodes, 1))),
        crashesLearned: Math.max(0, Math.floor(finiteNumber(parsed.crashesLearned, 0))),
        nearMisses: Math.max(0, Math.floor(finiteNumber(parsed.nearMisses, 0))),
        stuckRecoveries: Math.max(0, Math.floor(finiteNumber(parsed.stuckRecoveries, 0))),
        totalCleanMeters: Math.max(0, finiteNumber(parsed.totalCleanMeters, 0)),
        safetyMargin: clamp(finiteNumber(parsed.safetyMargin, base.safetyMargin), 1.2, 5.0),
        wallMargin: clamp(finiteNumber(parsed.wallMargin, base.wallMargin), 1.1, 4.4),
        brakingLead: clamp(finiteNumber(parsed.brakingLead, base.brakingLead), 0.9, 3.0),
        dodgeAggression: clamp(finiteNumber(parsed.dodgeAggression, base.dodgeAggression), 0.7, 2.4),
        mapSpeedGain: {
          desert: clamp(finiteNumber(parsed.mapSpeedGain?.desert, base.mapSpeedGain.desert), 0.50, 1.16),
          grid: clamp(finiteNumber(parsed.mapSpeedGain?.grid, base.mapSpeedGain.grid), 0.50, 1.16),
          motorway: clamp(finiteNumber(parsed.mapSpeedGain?.motorway, base.mapSpeedGain.motorway), 0.50, 1.16),
        },
        surfaceGripTrust: {
          tarmac: clamp(finiteNumber(parsed.surfaceGripTrust?.tarmac, base.surfaceGripTrust.tarmac), 0.65, 1.08),
          steel: clamp(finiteNumber(parsed.surfaceGripTrust?.steel, base.surfaceGripTrust.steel), 0.55, 1.05),
          wet: clamp(finiteNumber(parsed.surfaceGripTrust?.wet, base.surfaceGripTrust.wet), 0.42, 0.98),
          gravel: clamp(finiteNumber(parsed.surfaceGripTrust?.gravel, base.surfaceGripTrust.gravel), 0.40, 0.96),
          sand: clamp(finiteNumber(parsed.surfaceGripTrust?.sand, base.surfaceGripTrust.sand), 0.38, 0.94),
          ice: clamp(finiteNumber(parsed.surfaceGripTrust?.ice, base.surfaceGripTrust.ice), 0.30, 0.85),
        },
        roleCaution,
        hazards,
        humanDemo: {
          totalMeters: Math.max(0, finiteNumber(parsed.humanDemo?.totalMeters, 0)),
          lessons: Math.max(0, Math.floor(finiteNumber(parsed.humanDemo?.lessons, 0))),
          smoothnessPct: clamp(finiteNumber(parsed.humanDemo?.smoothnessPct, 78), 25, 100),
          cornerPacePct: clamp(finiteNumber(parsed.humanDemo?.cornerPacePct, 85), 55, 125),
          lastLesson:
            typeof parsed.humanDemo?.lastLesson === 'string'
              ? parsed.humanDemo.lastLesson.slice(0, 64)
              : 'Drive manually to teach FSD 4.0',
        },
        lastLesson: typeof parsed.lastLesson === 'string'
          ? parsed.lastLesson.slice(0, 64)
          : base.lastLesson,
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
      if (keys.length > FSD4_MAX_HAZARD_CELLS) {
        keys.sort((a, b) => (this.memory.hazards[b]?.risk ?? 0) - (this.memory.hazards[a]?.risk ?? 0));
        const trimmed: Record<string, HazardCell4> = {};
        for (let i = 0; i < FSD4_MAX_HAZARD_CELLS; i++) {
          trimmed[keys[i]] = this.memory.hazards[keys[i]];
        }
        this.memory.hazards = trimmed;
      }
      localStorage.setItem(FSD4_STORAGE_KEY, JSON.stringify(this.memory));
    } catch {
      // ignore storage quota or privacy-mode errors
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
    this.stepCount += 1;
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

  public hazardKey(mapId: MapId, x: number, z: number): string {
    if (mapId === 'motorway') {
      const side = x < 0 ? 'S' : 'N';
      const onAccess = Math.abs(x) > 23.5;
      const laneIdx = onAccess
        ? 9
        : side === 'N'
          ? Math.round(clamp((x - 4.2) / 4.2, 0, 2))
          : Math.round(clamp((x + 12.6) / 4.2, 0, 2));
      const gz = Math.floor(z / FSD4_MW_Z_CELL_SIZE);
      return `mw:${side}:${laneIdx}:${gz}`;
    }
    const gx = Math.floor(x / FSD4_ARENA_CELL_SIZE);
    const gz = Math.floor(z / FSD4_ARENA_CELL_SIZE);
    return `${mapId}:${gx}:${gz}`;
  }

  public queryHazardRisk(mapId: MapId, x: number, z: number): number {
    const cell = this.memory.hazards[this.hazardKey(mapId, x, z)];
    return cell ? cell.risk : 0;
  }

  public addHazardRisk(mapId: MapId, x: number, z: number, amount: number, cause: string) {
    const key = this.hazardKey(mapId, x, z);
    const existing = this.memory.hazards[key];
    if (existing) {
      existing.risk = clamp(existing.risk + amount, 0, 1);
      existing.hits += 1;
      existing.lastCause = cause.slice(0, 48);
      existing.updatedAt = Date.now();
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
    this.addHazardRisk(params.mapId, params.x, params.z, 0.36 + sev * 0.44, causeLabel);

    if (params.source === 'wall') {
      this.memory.wallMargin = clamp(this.memory.wallMargin + 0.25 * sev, 1.1, 4.4);
      this.memory.mapSpeedGain[params.mapId] = clamp(
        this.memory.mapSpeedGain[params.mapId] - 0.05 * sev,
        0.50,
        1.16
      );
      this.memory.lastLesson = `Wider barrier margin (+${(0.25 * sev).toFixed(1)}m)`;
    } else if (params.zone === 'front') {
      this.memory.brakingLead = clamp(this.memory.brakingLead + 0.22 * sev, 0.9, 3.0);
      this.memory.safetyMargin = clamp(this.memory.safetyMargin + 0.22 * sev, 1.2, 5.0);
      this.memory.mapSpeedGain[params.mapId] = clamp(
        this.memory.mapSpeedGain[params.mapId] - 0.04 * sev,
        0.50,
        1.16
      );
      this.memory.lastLesson = `Earlier braking vs ${causeLabel}`;
    } else if (params.zone === 'left' || params.zone === 'right') {
      this.memory.dodgeAggression = clamp(this.memory.dodgeAggression + 0.16 * sev, 0.7, 2.4);
      this.memory.safetyMargin = clamp(this.memory.safetyMargin + 0.28 * sev, 1.2, 5.0);
      this.memory.lastLesson = `Extra lateral gap vs ${causeLabel}`;
    } else if (params.zone === 'rear') {
      this.memory.dodgeAggression = clamp(this.memory.dodgeAggression + 0.12 * sev, 0.7, 2.4);
      this.memory.lastLesson = `Faster clear-out vs ${causeLabel}`;
    } else {
      this.memory.mapSpeedGain[params.mapId] = clamp(
        this.memory.mapSpeedGain[params.mapId] - 0.045 * sev,
        0.50,
        1.16
      );
      this.memory.lastLesson = 'Reduced map speed after impact';
    }

    if (params.surface !== 'tarmac') {
      this.memory.surfaceGripTrust[params.surface] = clamp(
        this.memory.surfaceGripTrust[params.surface] - 0.065 * sev,
        0.30,
        0.98
      );
      this.memory.lastLesson = `Higher caution on ${params.surface}`;
    }

    if (params.otherAiRole) {
      const prev = this.memory.roleCaution[params.otherAiRole] ?? 1.15;
      this.memory.roleCaution[params.otherAiRole] = clamp(prev + 0.18 * sev, 1.0, 2.8);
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
      const prev = this.memory.roleCaution[aiRole] ?? 1.15;
      this.memory.roleCaution[aiRole] = clamp(prev + 0.03, 1.0, 2.8);
    }
    this.memory.lastLesson = aiRole ? `Clean pass vs ${aiRole}` : 'Clean hazard dodge';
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

    if (this.cleanStreakMeters >= 95) {
      this.cleanStreakMeters = 0;
      this.memory.mapSpeedGain[mapId] = clamp(this.memory.mapSpeedGain[mapId] + 0.016, 0.50, 1.14);
      if (surface !== 'tarmac') {
        this.memory.surfaceGripTrust[surface] = clamp(
          this.memory.surfaceGripTrust[surface] + 0.012,
          0.30,
          0.98
        );
      }
      this.memory.safetyMargin = clamp(this.memory.safetyMargin - 0.03, 1.65, 5.0);
      this.memory.wallMargin = clamp(this.memory.wallMargin - 0.025, 1.5, 4.4);
      const keys = Object.keys(this.memory.hazards);
      for (let i = 0; i < keys.length; i++) {
        const cell = this.memory.hazards[keys[i]];
        cell.risk *= 0.96;
        if (cell.risk < 0.04) delete this.memory.hazards[keys[i]];
      }
      this.saveMemory(false);
    }
  }

  private ensureHumanDemo() {
    if (!this.memory.humanDemo) {
      this.memory.humanDemo = {
        totalMeters: 0,
        lessons: 0,
        smoothnessPct: 78,
        cornerPacePct: 85,
        lastLesson: 'Drive manually to teach FSD 4.0',
      };
    }
    if (this.memory.humanDemo.smoothnessPct === undefined) {
      this.memory.humanDemo.smoothnessPct = 78;
    }
    if (this.memory.humanDemo.cornerPacePct === undefined) {
      this.memory.humanDemo.cornerPacePct = 85;
    }
    return this.memory.humanDemo;
  }

  private commitDemoLesson(label: string) {
    const demo = this.ensureHumanDemo();
    demo.lessons += 1;
    demo.lastLesson = label.slice(0, 64);
    this.memory.lastLesson = demo.lastLesson;
    this.sessionDemoLessons += 1;
    this.lastDemoLessonAtMs = performance.now();
    this.saveMemory(false);
  }

  public resetLearningSession() {
    this.sessionDemoMeters = 0;
    this.sessionDemoLessons = 0;
    this.lastDemoLessonAtMs = 0;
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
    const demo = this.ensureHumanDemo();
    demo.totalMeters += distM;
    this.sessionDemoMeters += distM;
    this.memory.totalCleanMeters += distM * 0.5;

    const now = performance.now();

    // Learn preferred cruising pace relative to road limit when cruising steadily
    if (
      surface === 'tarmac' &&
      speedMs > 7 &&
      speedLimitMs > 8 &&
      maxWheelSlip < 9 &&
      now - this.lastDemoPaceAtMs > 4200
    ) {
      this.lastDemoPaceAtMs = now;
      const ratio = clamp(speedMs / speedLimitMs, 0.50, 1.16);
      const prev = this.memory.mapSpeedGain[mapId];
      const next = clamp(prev * 0.86 + ratio * 0.14, 0.50, 1.16);
      if (Math.abs(next - prev) >= 0.008) {
        this.memory.mapSpeedGain[mapId] = next;
        this.commitDemoLesson(`Learned ${Math.round(next * 100)}% ${mapId} pace`);
      }
    }

    // Learn surface grip trust from real driving stability or heavy wheelspin
    if (surface !== 'tarmac' && speedMs > 5 && now - this.lastDemoSurfaceAtMs > 3800) {
      this.lastDemoSurfaceAtMs = now;
      const prev = this.memory.surfaceGripTrust[surface];
      if (maxWheelSlip > 16) {
        const next = clamp(prev - 0.035, 0.30, 0.98);
        this.memory.surfaceGripTrust[surface] = next;
        this.commitDemoLesson(`Lowered ${surface} trust after slip`);
      } else if (maxWheelSlip < 8) {
        const target = clamp((speedMs / Math.max(10, speedLimitMs)) * 0.95, 0.42, 0.98);
        const next = clamp(prev * 0.88 + target * 0.12, 0.30, 0.98);
        if (Math.abs(next - prev) >= 0.01) {
          this.memory.surfaceGripTrust[surface] = next;
          this.commitDemoLesson(`Adapted ${surface} grip (${Math.round(next * 100)}%)`);
        }
      }
    }
  }

  public recordDemoBrakingTtc(ttcSec: number, leadRole?: string) {
    const now = performance.now();
    if (now - this.lastDemoBrakeAtMs < 2400) return;
    if (!Number.isFinite(ttcSec) || ttcSec < 0.5 || ttcSec > 4.5) return;
    this.lastDemoBrakeAtMs = now;
    const clampedTtc = clamp(ttcSec, 0.9, 3.0);
    const prev = this.memory.brakingLead;
    const next = clamp(prev * 0.72 + clampedTtc * 0.28, 0.9, 3.0);
    this.memory.brakingLead = next;
    const tag = leadRole ? ` vs ${leadRole}` : '';
    this.commitDemoLesson(`Learned ${next.toFixed(1)}s brake lead${tag}`);
  }

  public recordDemoPass(lateralGapM: number, leadRole?: string) {
    const now = performance.now();
    if (now - this.lastDemoPassAtMs < 2600) return;
    if (!Number.isFinite(lateralGapM) || lateralGapM < 0.6 || lateralGapM > 5.5) return;
    this.lastDemoPassAtMs = now;
    const target = clamp(lateralGapM, 1.2, 5.0);
    const next = clamp(this.memory.safetyMargin * 0.76 + target * 0.24, 1.2, 5.0);
    this.memory.safetyMargin = next;
    const tag = leadRole ? ` vs ${leadRole}` : '';
    this.commitDemoLesson(`Learned ${next.toFixed(1)}m passing gap${tag}`);
  }

  public recordDemoWallClearance(clearanceM: number) {
    const now = performance.now();
    if (now - this.lastDemoWallAtMs < 4000) return;
    if (!Number.isFinite(clearanceM) || clearanceM < 0.6 || clearanceM > 4.8) return;
    this.lastDemoWallAtMs = now;
    const target = clamp(clearanceM, 1.1, 4.4);
    const next = clamp(this.memory.wallMargin * 0.80 + target * 0.20, 1.1, 4.4);
    this.memory.wallMargin = next;
    this.commitDemoLesson(`Learned ${next.toFixed(1)}m barrier gap`);
  }

  public recordDemoEvasion(kind: 'swerve' | 'brake', leadRole?: string) {
    const now = performance.now();
    if (now - this.lastDemoEvadeAtMs < 2400) return;
    this.lastDemoEvadeAtMs = now;
    const prev = this.memory.dodgeAggression;
    const next = kind === 'swerve'
      ? clamp(prev + 0.08, 0.7, 2.4)
      : clamp(prev - 0.05, 0.7, 2.4);
    this.memory.dodgeAggression = next;
    const tag = leadRole ? ` (${leadRole})` : '';
    this.commitDemoLesson(
      kind === 'swerve'
        ? `Learned swerve-first dodge${tag}`
        : `Learned brake-first style${tag}`
    );
  }

  public recordDemoCrash(label: string) {
    this.commitDemoLesson(`Mapped crash: ${label}`);
  }

  public recordDemoSmoothness(pedalRatePerSec: number) {
    const now = performance.now();
    if (now - this.lastDemoSmoothAtMs < 1400) return;
    if (!Number.isFinite(pedalRatePerSec) || pedalRatePerSec < 0) return;
    this.lastDemoSmoothAtMs = now;
    const demo = this.ensureHumanDemo();
    // 0.2/s = silky (~96%), 3.5/s+ = aggressive stomping (~42%)
    const sampleScore = clamp(100 - pedalRatePerSec * 16.5, 30, 100);
    const prev = demo.smoothnessPct ?? 78;
    demo.smoothnessPct = clamp(prev * 0.86 + sampleScore * 0.14, 25, 100);
    this.saveMemory(false);
  }

  public recordDemoCornerPace(latG: number) {
    const now = performance.now();
    if (now - this.lastDemoCornerAtMs < 1600) return;
    if (!Number.isFinite(latG) || latG < 0.18 || latG > 2.2) return;
    this.lastDemoCornerAtMs = now;
    const demo = this.ensureHumanDemo();
    // 0.25G = relaxed (~68%), 0.55G = normal (~88%), 0.90G+ = spirited (~116%)
    const targetPct = clamp(55 + (latG - 0.15) * 82, 55, 125);
    const prev = demo.cornerPacePct ?? 85;
    const next = clamp(prev * 0.84 + targetPct * 0.16, 55, 125);
    demo.cornerPacePct = next;
    if (Math.abs(next - prev) >= 2.2) {
      this.commitDemoLesson(`Corner pace ${Math.round(next)}% (${latG.toFixed(2)}G)`);
    }
  }

  public getSmoothnessPct(): number {
    return Math.round(this.memory.humanDemo?.smoothnessPct ?? 78);
  }

  public getCornerPacePct(): number {
    return Math.round(this.memory.humanDemo?.cornerPacePct ?? 85);
  }

  public getSuggestedProfile(): FsdProfile {
    const smooth = this.memory.humanDemo?.smoothnessPct ?? 78;
    const corner = this.memory.humanDemo?.cornerPacePct ?? 85;
    const pace = (this.memory.mapSpeedGain.desert + this.memory.mapSpeedGain.motorway) * 0.5;
    const brakeLead = this.memory.brakingLead;
    if (corner >= 98 || (pace >= 0.95 && brakeLead < 1.35)) return 'hurry';
    if (smooth >= 84 && corner <= 80 && brakeLead >= 1.55) return 'chill';
    return 'standard';
  }

  public getDemoLastLessonAgeMs(): number {
    return this.lastDemoLessonAtMs > 0 ? performance.now() - this.lastDemoLessonAtMs : Infinity;
  }

  public getHazardCount(): number {
    return Object.keys(this.memory.hazards).length;
  }

  public getConfidencePct(mapId: MapId, avoidAlert: number): number {
    const positive =
      this.memory.totalCleanMeters / 2200 +
      this.memory.nearMisses * 0.22 +
      this.memory.stuckRecoveries * 0.06;
    const penalty = 1 + this.memory.crashesLearned * 0.26;
    const exp = clamp(positive / penalty / 4, 0, 1);
    const spd = clamp((this.memory.mapSpeedGain[mapId] - 0.5) / 0.64, 0, 1);
    return Math.round(clamp(34 + exp * 48 + spd * 18 - (avoidAlert > 0.35 ? 6 : 0), 10, 99));
  }

  public getHudDiagnostics(): FsdDiagnosticsSnapshot {
    const decisionLogs: FsdDecisionLogEntry[] = [];
    for (let i = 0; i < Math.min(8, this.decisionCount); i++) {
      const idx = (this.decisionHead - 1 - i + DECISION_LOG_CAP) % DECISION_LOG_CAP;
      const e = this.decisionBuf[idx];
      decisionLogs.push({
        timeMs: e.timeMs,
        intent: e.intent,
        reason: e.reason,
        speedKmh: e.speedKmh,
      });
    }

    const riskLogs: FsdRiskLogEntry[] = [];
    for (let i = 0; i < Math.min(6, this.riskCount); i++) {
      const idx = (this.riskHead - 1 - i + RISK_LOG_CAP) % RISK_LOG_CAP;
      const e = this.riskBuf[idx];
      riskLogs.push({
        timeMs: e.timeMs,
        source: e.source,
        ttcSec: e.ttcSec,
        clearanceM: e.clearanceM,
      });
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
      brakingLeadSec: Math.round(this.memory.brakingLead * 100) / 100,
      dodgeAggression: Math.round(this.memory.dodgeAggression * 100) / 100,
      demoKm: Math.round((this.memory.humanDemo?.totalMeters ?? 0) / 10) / 100,
      demoLessons: this.memory.humanDemo?.lessons ?? 0,
      profile: this.activeProfile,
      signalState: this.signalState,
      smoothnessPct: this.getSmoothnessPct(),
      cornerPacePct: this.getCornerPacePct(),
      decisionLogs,
      riskLogs,
    };
  }
}
