import * as THREE from 'three';
import type { FsdDynamicProp, FsdVehicleSnapshot } from './fsd';
import type {
  ControlInput,
  FsdDiagnosticsSnapshot,
  FsdHudState,
  FsdIntent,
  FsdLearningHudState,
  FsdProfile,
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
  pointToObbDist,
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
  private learningMode = false;
  private profile: FsdProfile = 'standard';
  private simTimeSec = 0;
  private autoSignal: 'off' | 'left' | 'right' = 'off';
  private learnSampleAccum = 0;
  private learnDistAccum = 0;
  private lastDemoThrottle = 0;
  private lastDemoBrake = 0;
  private lastDemoYaw = 0;
  private hasLastDemoYaw = false;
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

  // Glowing tapered 3D path ribbon + crisp center spine + pooled wireframe threat boxes
  public readonly pathGroup = new THREE.Group();
  private readonly pathSegments = 14;
  private readonly ribbonMesh: THREE.Mesh;
  private readonly ribbonPositions: Float32Array;
  private readonly ribbonMat: THREE.MeshBasicMaterial;
  private readonly pathLine: THREE.Line;
  private readonly pathPositions: Float32Array;
  private readonly pathMat: THREE.LineBasicMaterial;
  private readonly pathColor = new THREE.Color(0x38bdf8);
  private readonly spineColor = new THREE.Color(0xe0f2fe);
  private readonly threatBoxGeo: THREE.EdgesGeometry;
  private readonly threatBoxPool: Array<{ mesh: THREE.LineSegments; mat: THREE.LineBasicMaterial }> = [];
  private readonly threatMaxPool = 8;
  private readonly threatPickedIdx: Int16Array;
  private readonly threatPickedDist: Float32Array;
  private lastPathUpdateMs = 0;

  constructor() {
    // Center spine line
    this.pathPositions = new Float32Array((this.pathSegments + 1) * 3);
    const spineGeo = new THREE.BufferGeometry();
    spineGeo.setAttribute('position', new THREE.BufferAttribute(this.pathPositions, 3));
    this.pathMat = new THREE.LineBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.pathLine = new THREE.Line(spineGeo, this.pathMat);
    this.pathLine.frustumCulled = false;
    this.pathGroup.add(this.pathLine);

    // Tapered glowing triangle-strip path ribbon
    this.ribbonPositions = new Float32Array((this.pathSegments + 1) * 2 * 3);
    const indices = new Uint16Array(this.pathSegments * 6);
    for (let i = 0; i < this.pathSegments; i++) {
      const v0 = i * 2;
      const v1 = v0 + 1;
      const v2 = v0 + 2;
      const v3 = v0 + 3;
      indices[i * 6] = v0;
      indices[i * 6 + 1] = v2;
      indices[i * 6 + 2] = v1;
      indices[i * 6 + 3] = v1;
      indices[i * 6 + 4] = v2;
      indices[i * 6 + 5] = v3;
    }
    const ribbonGeo = new THREE.BufferGeometry();
    ribbonGeo.setAttribute('position', new THREE.BufferAttribute(this.ribbonPositions, 3));
    ribbonGeo.setIndex(new THREE.BufferAttribute(indices, 1));
    this.ribbonMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.ribbonMesh = new THREE.Mesh(ribbonGeo, this.ribbonMat);
    this.ribbonMesh.frustumCulled = false;
    this.pathGroup.add(this.ribbonMesh);

    // Fixed pool of wireframe 3D threat boxes around nearby traffic
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.threatBoxGeo = new THREE.EdgesGeometry(unitBox);
    unitBox.dispose();
    this.threatPickedIdx = new Int16Array(this.threatMaxPool);
    this.threatPickedDist = new Float32Array(this.threatMaxPool);
    for (let i = 0; i < this.threatMaxPool; i++) {
      const mat = new THREE.LineBasicMaterial({
        color: 0xe2e8f0,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      const mesh = new THREE.LineSegments(this.threatBoxGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.threatBoxPool.push({ mesh, mat });
      this.pathGroup.add(mesh);
    }

    this.pathGroup.visible = false;
  }

  public setExtendedContext(ctx: Fsd4ExtendedContext) {
    this.extendedCtx = ctx;
  }

  public setProfile(profile: FsdProfile) {
    this.profile = profile;
    this.diagnostics.activeProfile = profile;
  }

  public getProfile(): FsdProfile {
    return this.profile;
  }

  public setSimTimeSec(t: number) {
    if (Number.isFinite(t)) this.simTimeSec = t;
  }

  public getAutoSignal(): 'off' | 'left' | 'right' {
    return this.enabled ? this.autoSignal : 'off';
  }

  public notifyMotorwayWrap(deltaZ: number) {
    this.perception.notifyWrap(deltaZ);
  }

  public notifyManualOverride() {
    this.perception.notifyStale();
    this.control.reset();
  }

  public setNavDestination(destId: string | null) {
    this.navigation.setNavDestination(destId);
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public isLearningMode(): boolean {
    return this.learningMode;
  }

  public setLearningMode(active: boolean) {
    if (this.learningMode === active) return;
    this.learningMode = active;
    this.learnSampleAccum = 0;
    this.learnDistAccum = 0;
    if (active) {
      this.diagnostics.resetLearningSession();
      this.perception.reset();
      this.hasLastDemoYaw = false;
      this.lastDemoThrottle = 0;
      this.lastDemoBrake = 0;
      this.diagnostics.logDecision('off', 'Learning mode started (watching you drive)', 0);
    } else {
      this.diagnostics.saveMemory(true);
      this.diagnostics.logDecision(
        this.enabled ? this.intent : 'off',
        'Learning mode finished',
        0
      );
    }
  }

  public setEnabled(enabled: boolean) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.pathGroup.visible = enabled;
    if (enabled) {
      if (this.learningMode) {
        this.learningMode = false;
      }
      this.diagnostics.memory.episodes += 1;
      this.resetRuntimeState();
      this.intent = 'cruising';
      this.diagnostics.logDecision('cruising', 'FSD 4.0 engaged', 0);
      this.diagnostics.saveMemory(true);
    } else {
      this.intent = 'off';
      this.autoSignal = 'off';
      for (let i = 0; i < this.threatBoxPool.length; i++) {
        this.threatBoxPool[i].mesh.visible = false;
      }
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
    this.autoSignal = 'off';
    this.diagnostics.signalState = 'none';
    this.hasLastDemoYaw = false;
    this.lastDemoThrottle = 0;
    this.lastDemoBrake = 0;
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
    if (!this.enabled && !this.learningMode) return;
    const shouldBackUp = this.diagnostics.recordCrash(params);
    if (this.learningMode) {
      const label = params.source === 'wall' ? 'barrier' : params.otherAiRole || 'traffic';
      this.diagnostics.recordDemoCrash(label);
    } else if (shouldBackUp) {
      this.decision.triggerCrashBackup();
    }
  }

  /**
   * Observes the human player's driving during Learning Mode and adapts
   * FSD 4.0's persistent behavioral memory (crashlab_fsd_memory_v4).
   * Throttled internally to ~10 Hz with zero hot-loop allocations.
   */
  public observeManualDrive(
    dt: number,
    mapId: MapId,
    player: FsdVehicleSnapshot,
    traffic: FsdVehicleSnapshot[],
    colliders: StaticBoxCollider[],
    props: FsdDynamicProp[],
    ctrl: ControlInput,
    maxWheelSlip: number
  ) {
    if (!this.learningMode || player.engineStalled || player.flipped) return;
    dt = clamp(finiteNumber(dt, 0), 0, 0.05);
    this.learnSampleAccum += dt;
    const stepSpeed = Math.hypot(player.vx, player.vz);
    this.learnDistAccum += stepSpeed * dt;
    if (this.learnSampleAccum < 0.1) return;

    const sampleDt = this.learnSampleAccum;
    const sampleDist = this.learnDistAccum;
    this.learnSampleAccum = 0;
    this.learnDistAccum = 0;

    this.perception.update(sampleDt, mapId, player, traffic, colliders, props);
    const ego = this.perception.ego;
    const road = this.perception.road;
    const speedLimitMs = Math.max(10, road.speedLimitKmh / 3.6);

    if (sampleDist > 0.05 && sampleDist < 18 && ego.speed > 4) {
      this.diagnostics.recordDemoDistance(
        sampleDist,
        mapId,
        ego.speed,
        speedLimitMs,
        ego.surface,
        maxWheelSlip
      );

      // Driving DNA: pedal smoothness (lower rate of throttle/brake change = smoother driver)
      const pedalRate =
        (Math.abs(ctrl.throttle - this.lastDemoThrottle) + Math.abs(ctrl.brake - this.lastDemoBrake)) /
        Math.max(0.08, sampleDt);
      this.diagnostics.recordDemoSmoothness(pedalRate);

      // Driving DNA: cornering pace from yaw rate × speed (approx lateral G)
      if (this.hasLastDemoYaw && ego.speed > 6.5 && Math.abs(ctrl.steer) > 0.16) {
        let dy = ego.yaw - this.lastDemoYaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        const approxLatG = (Math.abs(dy) / Math.max(0.08, sampleDt)) * ego.speed / 9.81;
        this.diagnostics.recordDemoCornerPace(approxLatG);
      }
    }
    this.lastDemoThrottle = ctrl.throttle;
    this.lastDemoBrake = ctrl.brake;
    this.lastDemoYaw = ego.yaw;
    this.hasLastDemoYaw = true;

    // Observe nearest closing traffic car ahead and clean side passes
    const pool = this.perception.trafficPool;
    let bestLeadTtc = Infinity;
    let bestLeadDist = Infinity;
    let bestLeadRole = '';
    for (let i = 0; i < pool.length; i++) {
      const o = pool[i];
      if (!o.active || o.oppositeDirection) continue;
      const sumW = (ego.width + o.width) * 0.5;
      const sumL = (ego.length + o.length) * 0.5;

      // Forward braking / evasive action check
      if (o.fwdProj > sumL * 0.4 && o.fwdProj < 48 && Math.abs(o.latProj) < sumW + 1.8) {
        const relVx = ego.vx - o.vx;
        const relVz = ego.vz - o.vz;
        const closingSpeed = relVx * ego.fwdX + relVz * ego.fwdZ;
        if (closingSpeed > 1.8) {
          const gap = Math.max(0.2, o.fwdProj - sumL);
          const ttc = gap / closingSpeed;
          if (ttc < bestLeadTtc) {
            bestLeadTtc = ttc;
            bestLeadDist = gap;
            bestLeadRole = o.aiRole || '';
          }
        }
      }

      // Clean lateral passing gap observation
      if (
        ego.speed > 6 &&
        Math.abs(o.fwdProj) < sumL * 0.6 &&
        Math.abs(o.latProj) > sumW + 0.55 &&
        Math.abs(o.latProj) < sumW + 5.0
      ) {
        const edgeGap = Math.abs(o.latProj) - sumW;
        this.diagnostics.recordDemoPass(edgeGap, o.aiRole || undefined);
      }
    }

    // Human braking onset TTC learning
    if (ctrl.brake > 0.25 && ego.vLong > 5 && bestLeadTtc < 4.5) {
      this.diagnostics.recordDemoBrakingTtc(bestLeadTtc, bestLeadRole || undefined);
    }

    // Human swerve-vs-brake preference near obstacles ahead
    if (bestLeadDist < 22 && ego.speed > 6) {
      if (Math.abs(ctrl.steer) > 0.42 && ctrl.brake < 0.25) {
        this.diagnostics.recordDemoEvasion('swerve', bestLeadRole || undefined);
      } else if (ctrl.brake > 0.45 && Math.abs(ctrl.steer) < 0.18) {
        this.diagnostics.recordDemoEvasion('brake', bestLeadRole || undefined);
      }
    }

    // Human barrier / wall clearance observation
    if (ego.speed > 6 && this.perception.colliderCount > 0) {
      const halfW = ego.width * 0.5;
      let minWallGap = Infinity;
      for (let i = 0; i < this.perception.colliderCount; i++) {
        const c = this.perception.nearbyColliders[i];
        const dist = pointToObbDist(ego.x, ego.z, c.cx, c.cz, c.hx, c.hz, c.rotY, c.isCircle) - halfW;
        if (dist > 0.55 && dist < minWallGap) {
          minWallGap = dist;
        }
      }
      if (minWallGap < 4.6) {
        this.diagnostics.recordDemoWallClearance(minWallGap);
      }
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
      this.profile,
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
      this.profile,
      this.simTimeSec,
      this.prediction,
      this.navigation,
      this.perception.nearbyColliders,
      this.perception.colliderCount,
      this.perception.trafficPool,
      this.diagnostics
    );

    // 5. Control (with profile jerk limits, reverse-safety guard & damage compensation)
    const out = this.control.compute(
      dt,
      ego,
      decision,
      road.isMotorway,
      gripTrust,
      this.profile,
      this.extendedCtx,
      this.controlOut
    );

    this.intent = decision.intent;
    this.autoSignal = decision.autoSignal;
    this.targetSpeedKmh = Math.round(decision.targetSpeedMs * 3.6);

    // 6. Visual ribbon, threat boxes & diagnostics
    this.prediction.computeDisplayArc(ego, out.steer);
    this.updatePathVisual(ego, out.steer, out.brake, mapId, decision.reversing, threats.leadVehicleIdx, threats.crossingRisk);

    const d = this.diagnostics;
    d.activeProfile = this.profile;
    d.signalState = decision.signalState;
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
    ego: { x: number; y: number; z: number; fwdX: number; fwdZ: number; rightX: number; rightZ: number; length: number; cgHeight: number },
    steer: number,
    brake: number,
    mapId: MapId,
    reversing: boolean,
    leadVehicleIdx: number,
    crossingRisk: boolean
  ) {
    const now = performance.now();
    if (now - this.lastPathUpdateMs < 33) return;
    this.lastPathUpdateMs = now;
    this.pathGroup.visible = this.enabled;
    if (!this.enabled) return;

    const spineAttr = this.pathLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    const ribbonAttr = this.ribbonMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = this.pathPositions;
    const rib = this.ribbonPositions;
    const baseY = ego.y - ego.cgHeight + 0.17;
    arr[0] = ego.x + ego.fwdX * (reversing ? -ego.length * 0.48 : ego.length * 0.48);
    arr[1] = baseY;
    arr[2] = ego.z + ego.fwdZ * (reversing ? -ego.length * 0.48 : ego.length * 0.48);

    if (reversing) {
      for (let i = 1; i <= this.pathSegments; i++) {
        const d = i * 0.9;
        const lat = Math.sin(steer) * d * 0.25;
        const px = arr[0] - ego.fwdX * d + ego.rightX * lat;
        const pz = arr[2] - ego.fwdZ * d + ego.rightZ * lat;
        arr[i * 3] = px;
        arr[i * 3 + 1] = querySurfaceInfo(px, pz, mapId).height + 0.19;
        arr[i * 3 + 2] = pz;
      }
      this.pathColor.setHex(0xf59e0b);
      this.spineColor.setHex(0xfef3c7);
    } else {
      const xs = this.prediction.arc.bestArcXs;
      const zs = this.prediction.arc.bestArcZs;
      for (let i = 1; i <= this.pathSegments; i++) {
        const px = xs[i];
        const pz = zs[i];
        arr[i * 3] = px;
        arr[i * 3 + 1] = querySurfaceInfo(px, pz, mapId).height + 0.19;
        arr[i * 3 + 2] = pz;
      }
      if (this.intent === 'stopped') {
        this.pathColor.setHex(0x10b981); // emerald when cleanly holding at red light / arrived
        this.spineColor.setHex(0xd1fae5);
      } else if (brake > 0.25 || this.intent === 'braking') {
        this.pathColor.setHex(0xef4444);
        this.spineColor.setHex(0xfee2e2);
      } else if (this.intent === 'evading' || this.intent === 'lane-change') {
        this.pathColor.setHex(0xf59e0b);
        this.spineColor.setHex(0xfef3c7);
      } else {
        this.pathColor.setHex(0x38bdf8); // signature FSD cyan ribbon
        this.spineColor.setHex(0xe0f2fe);
      }
    }

    // Build tapered ribbon quads perpendicular to the local path tangent
    const n = this.pathSegments;
    for (let i = 0; i <= n; i++) {
      const px = arr[i * 3];
      const py = arr[i * 3 + 1] - 0.03;
      const pz = arr[i * 3 + 2];
      let tx: number;
      let tz: number;
      if (i < n) {
        tx = arr[(i + 1) * 3] - px;
        tz = arr[(i + 1) * 3 + 2] - pz;
      } else {
        tx = px - arr[(i - 1) * 3];
        tz = pz - arr[(i - 1) * 3 + 2];
      }
      const len = Math.hypot(tx, tz);
      const rx = len > 0.001 ? -tz / len : ego.rightX;
      const rz = len > 0.001 ? tx / len : ego.rightZ;
      const t = i / n;
      const halfW = 0.92 * (1 - t * 0.78); // wide near bumper, sleek taper toward horizon
      const base = i * 6;
      rib[base] = px - rx * halfW;
      rib[base + 1] = py;
      rib[base + 2] = pz - rz * halfW;
      rib[base + 3] = px + rx * halfW;
      rib[base + 4] = py;
      rib[base + 5] = pz + rz * halfW;
    }

    this.ribbonMat.color.copy(this.pathColor);
    this.pathMat.color.copy(this.spineColor);
    spineAttr.needsUpdate = true;
    ribbonAttr.needsUpdate = true;

    // Update fixed pool of 3D threat boxes around closest tracked traffic
    const pool = this.perception.trafficPool;
    const pickedIdx = this.threatPickedIdx;
    const pickedDist = this.threatPickedDist;
    let pickedCount = 0;
    for (let i = 0; i < this.threatMaxPool; i++) {
      pickedIdx[i] = -1;
      pickedDist[i] = 68;
    }
    for (let i = 0; i < pool.length; i++) {
      const o = pool[i];
      if (!o.active || o.distToEgo > 68) continue;
      let slot = -1;
      if (pickedCount < this.threatMaxPool) {
        slot = pickedCount++;
      } else {
        let worst = 0;
        for (let j = 1; j < this.threatMaxPool; j++) {
          if (pickedDist[j] > pickedDist[worst]) worst = j;
        }
        if (o.distToEgo < pickedDist[worst]) slot = worst;
      }
      if (slot >= 0) {
        pickedIdx[slot] = i;
        pickedDist[slot] = o.distToEgo;
      }
    }

    for (let i = 0; i < this.threatMaxPool; i++) {
      const entry = this.threatBoxPool[i];
      const idx = pickedIdx[i];
      if (idx < 0) {
        entry.mesh.visible = false;
        continue;
      }
      const o = pool[idx];
      entry.mesh.visible = true;
      const boxH = Math.max(1.45, o.cgHeight * 2.45);
      entry.mesh.position.set(o.x, o.y - o.cgHeight + boxH * 0.5 + 0.08, o.z);
      entry.mesh.rotation.set(0, o.yaw, 0);
      entry.mesh.scale.set(o.width + 0.35, boxH, o.length + 0.35);

      const isBrakingLead = idx === leadVehicleIdx && (brake > 0.16 || this.intent === 'braking' || this.intent === 'stopped');
      const isYielding = idx === leadVehicleIdx || (crossingRisk && o.distToEgo < 32) || (o.fwdProj > -2 && o.fwdProj < 22 && Math.abs(o.latProj) < 4.5);
      if (isBrakingLead) {
        entry.mat.color.setHex(0xef4444);
        entry.mat.opacity = 0.92;
      } else if (isYielding) {
        entry.mat.color.setHex(0xf59e0b);
        entry.mat.opacity = 0.82;
      } else {
        entry.mat.color.setHex(0xe2e8f0);
        entry.mat.opacity = 0.45;
      }
    }
  }

  public getDiagnosticsSnapshot(): FsdDiagnosticsSnapshot {
    return this.diagnostics.getHudDiagnostics();
  }

  public getLearningHudState(mapId: MapId): FsdLearningHudState {
    const m = this.diagnostics.memory;
    const demo = m.humanDemo;
    return {
      active: this.learningMode,
      demoKm: Math.round((demo?.totalMeters ?? 0) / 10) / 100,
      sessionMeters: Math.round(this.diagnostics.sessionDemoMeters),
      lessonsLearned: demo?.lessons ?? 0,
      sessionLessons: this.diagnostics.sessionDemoLessons,
      brakingLeadSec: Math.round(m.brakingLead * 100) / 100,
      safetyMarginM: Math.round(m.safetyMargin * 10) / 10,
      wallMarginM: Math.round(m.wallMargin * 10) / 10,
      dodgeAggression: Math.round(m.dodgeAggression * 100) / 100,
      pacePct: Math.round(m.mapSpeedGain[mapId] * 100),
      smoothnessPct: this.diagnostics.getSmoothnessPct(),
      cornerPacePct: this.diagnostics.getCornerPacePct(),
      suggestedProfile: this.diagnostics.getSuggestedProfile(),
      lastLesson: demo?.lastLesson ?? 'Drive manually to teach FSD 4.0',
    };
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
    this.ribbonMesh.geometry.dispose();
    this.ribbonMat.dispose();
    this.threatBoxGeo.dispose();
    for (let i = 0; i < this.threatBoxPool.length; i++) {
      this.threatBoxPool[i].mat.dispose();
    }
  }
}
