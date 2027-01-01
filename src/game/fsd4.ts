import * as THREE from 'three';
import type { FsdDynamicProp, FsdVehicleSnapshot } from './fsd';
import type {
  ControlInput,
  FsdDiagnosticsSnapshot,
  FsdHudState,
  FsdIntent,
  MapId,
  StaticBoxCollider,
} from './types';
import { querySurfaceInfo } from './world';
import { Fsd4Control } from './fsd4/control';
import { Fsd4Decision } from './fsd4/decision';
import { Fsd4Diagnostics } from './fsd4/diagnostics';
import { Fsd4Navigation } from './fsd4/navigation';
import { Fsd4Perception } from './fsd4/perception';
import { Fsd4Prediction } from './fsd4/prediction';
import {
  clamp,
  finiteNumber,
  type Fsd4ExtendedContext,
  type FsdCrashParams,
  type FsdDriver,
} from './fsd4/types';

/**
 * CrashLab FSD 4.0 — Experimental Modular Vehicle AI Controller
 *
 * Separate experimental controller alongside stable FSD 3.0 (src/game/fsd.ts).
 * Uses modular perception, navigation, acceleration-aware prediction,
 * hysteresis-based decision planning, reverse-safe control, and ring-buffered
 * diagnostics with isolated rule-based adaptation memory (crashlab_fsd_memory_v4).
 */
export class Fsd4Controller implements FsdDriver {
  private readonly perception = new Fsd4Perception();
  private readonly navigation = new Fsd4Navigation();
  private readonly prediction = new Fsd4Prediction();
  private readonly decision = new Fsd4Decision();
  private readonly control = new Fsd4Control();
  private readonly diagnostics = new Fsd4Diagnostics();

  private enabled = false;
  private intent: FsdIntent = 'off';
  private speedOffsetKmh = 0;
  private targetSpeedKmh = 0;
  private extendedCtx: Fsd4ExtendedContext | null = null;

  // Reusable control output object (zero allocation in hot loop)
  private readonly controlOut: ControlInput = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  };

  // Distinct cyan/teal 3D planned-path visualization for FSD 4.0
  public readonly pathGroup = new THREE.Group();
  private readonly pathLine: THREE.Line;
  private readonly pathPositions: Float32Array;
  private readonly pathMat: THREE.LineBasicMaterial;
  private readonly pathColor = new THREE.Color(0x38bdf8);
  private readonly pathSegments = 14;
  private lastPathUpdateMs = 0;

  constructor() {
    this.pathPositions = new Float32Array((this.pathSegments + 1) * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pathPositions, 3));
    this.pathMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.pathLine = new THREE.Line(geo, this.pathMat);
    this.pathLine.frustumCulled = false;
    this.pathGroup.add(this.pathLine);
    this.pathGroup.visible = false;
  }

  public setExtendedContext(ctx: Fsd4ExtendedContext) {
    this.extendedCtx = ctx;
  }

  public notifyMotorwayWrap(deltaZ: number) {
    this.perception.notifyWrap(deltaZ);
  }

  public notifyManualOverride() {
    this.perception.notifyStale();
    this.control.reset();
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.pathGroup.visible = enabled;
    if (enabled) {
      this.diagnostics.memory.episodes += 1;
      this.resetRuntimeState();
      this.intent = 'cruising';
      this.diagnostics.logDecision('cruising', 'FSD 4.0 engaged', 0);
      this.diagnostics.saveMemory(true);
    } else {
      this.intent = 'off';
      this.diagnostics.logDecision('off', 'FSD 4.0 disengaged', 0);
      this.diagnostics.saveMemory(true);
    }
  }

  public resetRuntimeState() {
    this.perception.reset();
    this.navigation.reset();
    this.prediction.reset();
    this.decision.reset();
    this.control.reset();
    this.diagnostics.resetPerfCounters();
    this.targetSpeedKmh = 0;
  }

  public resetMemory() {
    this.diagnostics.resetMemory();
    this.resetRuntimeState();
  }

  public getSpeedLimitKmh(mapId: MapId, playerX: number): number {
    if (mapId === 'motorway') {
      return Math.abs(playerX) > 23.5 ? 65 : 110;
    }
    return 65;
  }

  public adjustSpeedOffset(deltaKmh: number) {
    this.speedOffsetKmh = clamp(Math.round((this.speedOffsetKmh + deltaKmh) / 5) * 5, -50, 90);
    this.diagnostics.saveMemory(false);
  }

  public resetSpeedOffset() {
    this.speedOffsetKmh = 0;
  }

  public requestLaneChange(dir: 'left' | 'right' | null, mapId: MapId, playerX: number) {
    this.navigation.requestLaneChange(dir, mapId, playerX);
  }

  public consumeLaneChangeCompleted(): boolean {
    return this.navigation.consumeLaneChangeCompleted();
  }

  public recordCrash(params: FsdCrashParams) {
    if (!this.enabled) return;
    const shouldBackUp = this.diagnostics.recordCrash(params);
    if (shouldBackUp) {
      this.decision.triggerCrashBackup();
    }
  }

  public computeControl(
    dt: number,
    mapId: MapId,
    player: FsdVehicleSnapshot,
    traffic: FsdVehicleSnapshot[],
    colliders: StaticBoxCollider[],
    props: FsdDynamicProp[]
  ): ControlInput {
    const startMs = performance.now();
    dt = clamp(finiteNumber(dt, 0), 0, 0.05);

    if (!this.enabled || player.engineStalled || player.flipped) {
      this.intent = !this.enabled ? 'off' : 'stopped';
      this.pathGroup.visible = false;
      this.controlOut.throttle = 0;
      this.controlOut.brake = 0;
      this.controlOut.steer = 0;
      this.controlOut.handbrake = player.engineStalled || player.flipped;
      this.diagnostics.reverseGuardActive = player.engineStalled || player.flipped;
      return this.controlOut;
    }

    // 1. Perception
    this.perception.update(dt, mapId, player, traffic, colliders, props);
    const ego = this.perception.ego;
    const road = this.perception.road;

    if (this.perception.wrapDetectedThisStep) {
      this.diagnostics.wrapEventsDetected += 1;
    }

    // Reward clean driving distance
    if (this.perception.stepDistanceM > 0 && this.perception.stepDistanceM < 15 && ego.speed > 4) {
      this.diagnostics.rewardCleanDriving(this.perception.stepDistanceM, mapId, ego.surface);
    }

    // 2. Navigation
    const nav = this.navigation.update(
      dt,
      ego,
      road,
      this.perception.trafficPool,
      this.diagnostics
    );

    // 3. Prediction — Threat analysis + speed budget + arc scoring
    const threats = this.prediction.analyzeThreats(
      ego,
      road,
      this.perception.trafficPool,
      this.diagnostics
    );
    const { desiredSpeedMs, gripTrust } = this.decision.computeDesiredSpeed(
      ego,
      road,
      nav,
      this.speedOffsetKmh,
      this.diagnostics
    );
    const arc = this.prediction.predictBestArc(
      ego,
      road,
      nav,
      desiredSpeedMs,
      this.control.prevSteer,
      this.perception.trafficPool,
      this.perception.nearbyColliders,
      this.perception.colliderCount,
      this.perception.nearbyProps,
      this.perception.propCount,
      this.diagnostics
    );

    // 4. Decision
    const decision = this.decision.update(
      dt,
      this.control.prevThrottle,
      ego,
      road,
      nav,
      threats,
      arc,
      desiredSpeedMs,
      gripTrust,
      this.prediction,
      this.navigation,
      this.perception.nearbyColliders,
      this.perception.colliderCount,
      this.perception.trafficPool,
      this.diagnostics
    );

    // 5. Control (with reverse-safety guard & damage compensation)
    const out = this.control.compute(
      dt,
      ego,
      decision,
      road.isMotorway,
      gripTrust,
      this.extendedCtx,
      this.controlOut
    );

    this.intent = decision.intent;
    this.targetSpeedKmh = Math.round(decision.targetSpeedMs * 3.6);

    // 6. Visual arc & diagnostics
    this.prediction.computeDisplayArc(ego, out.steer);
    this.updatePathVisual(ego, out.steer, out.brake, mapId, decision.reversing);

    const d = this.diagnostics;
    d.trackedTraffic = this.perception.trafficCount;
    d.nearbyObstacles = this.perception.colliderCount + this.perception.propCount;
    d.roadZone = road.zone;
    d.activeRampId = road.activeRampId;
    d.laneTargetX = nav.targetLaneX;
    d.overtakeState = decision.overtakeState;
    d.minTtcSec = threats.minTtcSec;
    d.threatCount = threats.threatCount;
    d.threatSource = threats.crossingSource || threats.leadRole || '';
    d.decisionReason = decision.reason;
    d.decisionConfidencePct = decision.confidencePct;
    d.reverseGuardActive = this.control.reverseGuardActive;
    d.logDecision(decision.intent, decision.reason, ego.speed);
    d.recordStepTime(performance.now() - startMs);

    return out;
  }

  private updatePathVisual(
    ego: { x: number; y: number; z: number; fwdX: number; fwdZ: number; length: number; cgHeight: number },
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
    const baseY = ego.y - ego.cgHeight + 0.16;
    arr[0] = ego.x + ego.fwdX * (reversing ? -ego.length * 0.45 : ego.length * 0.45);
    arr[1] = baseY;
    arr[2] = ego.z + ego.fwdZ * (reversing ? -ego.length * 0.45 : ego.length * 0.45);

    if (reversing) {
      for (let i = 1; i <= this.pathSegments; i++) {
        const d = i * 0.9;
        const px = arr[0] - ego.fwdX * d + Math.sin(steer) * d * 0.25;
        const pz = arr[2] - ego.fwdZ * d;
        arr[i * 3] = px;
        arr[i * 3 + 1] = querySurfaceInfo(px, pz, mapId).height + 0.18;
        arr[i * 3 + 2] = pz;
      }
      this.pathColor.setHex(0xf59e0b);
    } else {
      const xs = this.prediction.arc.bestArcXs;
      const zs = this.prediction.arc.bestArcZs;
      for (let i = 1; i <= this.pathSegments; i++) {
        const px = xs[i];
        const pz = zs[i];
        arr[i * 3] = px;
        arr[i * 3 + 1] = querySurfaceInfo(px, pz, mapId).height + 0.18;
        arr[i * 3 + 2] = pz;
      }
      if (brake > 0.35 || this.intent === 'braking') this.pathColor.setHex(0xef4444);
      else if (this.intent === 'evading' || this.intent === 'lane-change') this.pathColor.setHex(0xf59e0b);
      else this.pathColor.setHex(0x38bdf8); // FSD 4.0 signature cyan line
    }

    this.pathMat.color.copy(this.pathColor);
    attr.needsUpdate = true;
  }

  public getDiagnosticsSnapshot(): FsdDiagnosticsSnapshot {
    return this.diagnostics.getHudDiagnostics();
  }

  public getHudState(mapId: MapId, playerX = 0): FsdHudState {
    const speedLimitKmh = this.getSpeedLimitKmh(mapId, playerX);
    const setSpeedKmh = clamp(speedLimitKmh + this.speedOffsetKmh, 30, 220);

    return {
      enabled: this.enabled,
      intent: this.intent,
      episodes: this.diagnostics.memory.episodes,
      crashesLearned: this.diagnostics.memory.crashesLearned,
      nearMisses: this.diagnostics.memory.nearMisses,
      stuckRecoveries: this.diagnostics.memory.stuckRecoveries,
      hazardCells: this.diagnostics.getHazardCount(),
      cleanKm: Math.round(this.diagnostics.memory.totalCleanMeters / 10) / 100,
      confidencePct: this.diagnostics.getConfidencePct(mapId, this.decision.avoidAlert),
      targetSpeedKmh: this.targetSpeedKmh,
      speedLimitKmh,
      speedOffsetKmh: this.speedOffsetKmh,
      setSpeedKmh,
      speedGainPct: Math.round(this.diagnostics.memory.mapSpeedGain[mapId] * 100),
      lastLesson: this.diagnostics.memory.lastLesson,
      surfaceCaution: this.perception.road.aheadSurface,
      lastDangerSource: this.diagnostics.lastDangerSource,
      lastDangerSpeedKmh: Math.round(this.diagnostics.lastDangerSpeed * 3.6),
      sessionCrashes: this.diagnostics.sessionCrashes,
    };
  }

  public dispose() {
    this.diagnostics.saveMemory(true);
    this.pathLine.geometry.dispose();
    this.pathMat.dispose();
  }
}
