import * as THREE from 'three';
import type { FsdDynamicProp, FsdVehicleSnapshot } from './fsd';
import { Fsd4Perception } from './fsd4/perception';
import {
  clamp,
  finiteNumber,
  pointToObbDist,
  type Fsd4ExtendedContext,
  type FsdCrashParams,
  type FsdDriver,
} from './fsd4/types';
import { Fsd5Memory } from './fsd5/memory';
import { FSD5_CANDIDATE_COUNT, FSD5_SAMPLES, Fsd5Planner } from './fsd5/planner';
import { match2k19Situation } from '../vision/videoLearner';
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

const VISUAL_BOX_POOL = 8;

/**
 * CrashLab FSD 5.0 — Next-Gen Quintic Spline Trajectory & Multi-Agent Controller
 *
 * Completely independent alongside FSD 3.0 (src/game/fsd.ts) and FSD 4.0 (src/game/fsd4.ts).
 * Uses a Frenet-style 5th-order trajectory lattice, 4-second multi-agent cut-in prediction,
 * Intelligent Driver Model (IDM) longitudinal control, lateral-G comfort limits,
 * Pure-Pursuit + yaw-rate damping, and isolated crashlab_fsd_memory_v5 storage.
 */
export class Fsd5Controller implements FsdDriver {
  private readonly perception = new Fsd4Perception();
  private readonly planner = new Fsd5Planner();
  private readonly mem = new Fsd5Memory();

  private enabled = false;
  private learningMode = false;
  private profile: FsdProfile = 'standard';
  private simTimeSec = 0;
  private navDestId: string | null = null;
  private speedOffsetKmh = 0;
  private intent: FsdIntent = 'off';
  private autoSignal: 'off' | 'left' | 'right' = 'off';
  private targetSpeedKmh = 0;
  private extendedCtx: Fsd4ExtendedContext | null = null;

  // Smooth actuator state
  private prevSteer = 0;
  private prevThrottle = 0;
  private prevBrake = 0;
  private speedIntegral = 0;
  private reverseGuardActive = false;

  // Learning Mode throttling & DNA state
  private learnSampleAccum = 0;
  private learnDistAccum = 0;
  private lastDemoThrottle = 0;
  private lastDemoBrake = 0;
  private lastDemoYaw = 0;
  private hasLastDemoYaw = false;

  private readonly controlOut: ControlInput = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  };

  // Next-gen 3D FSD visualization group
  public readonly pathGroup = new THREE.Group();
  private readonly ribbonMesh: THREE.Mesh;
  private readonly ribbonPositions: Float32Array;
  private readonly ribbonMat: THREE.MeshBasicMaterial;
  private readonly spineLine: THREE.Line;
  private readonly spinePositions: Float32Array;
  private readonly spineMat: THREE.LineBasicMaterial;
  private readonly candLines: Array<{ line: THREE.Line; positions: Float32Array; mat: THREE.LineBasicMaterial }> = [];
  private readonly trailLines: Array<{ line: THREE.Line; positions: Float32Array; mat: THREE.LineBasicMaterial }> = [];
  private readonly threatBoxGeo: THREE.EdgesGeometry;
  private readonly threatBoxes: Array<{ mesh: THREE.LineSegments; mat: THREE.LineBasicMaterial }> = [];
  private readonly pickedIdx = new Int16Array(VISUAL_BOX_POOL);
  private readonly pickedDist = new Float32Array(VISUAL_BOX_POOL);
  private readonly pathColor = new THREE.Color(0x818cf8);
  private readonly spineColor = new THREE.Color(0xe0e7ff);
  private lastVisualMs = 0;

  constructor() {
    // 1. Candidate "thought-tree" ghost spline fan
    for (let i = 0; i < FSD5_CANDIDATE_COUNT; i++) {
      const positions = new Float32Array((FSD5_SAMPLES + 1) * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.visible = false;
      line.frustumCulled = false;
      this.candLines.push({ line, positions, mat });
      this.pathGroup.add(line);
    }

    // 2. Chosen glowing tapered spline ribbon
    this.ribbonPositions = new Float32Array((FSD5_SAMPLES + 1) * 2 * 3);
    const indices = new Uint16Array(FSD5_SAMPLES * 6);
    for (let i = 0; i < FSD5_SAMPLES; i++) {
      const v0 = i * 2;
      indices[i * 6] = v0;
      indices[i * 6 + 1] = v0 + 2;
      indices[i * 6 + 2] = v0 + 1;
      indices[i * 6 + 3] = v0 + 1;
      indices[i * 6 + 4] = v0 + 2;
      indices[i * 6 + 5] = v0 + 3;
    }
    const ribbonGeo = new THREE.BufferGeometry();
    ribbonGeo.setAttribute('position', new THREE.BufferAttribute(this.ribbonPositions, 3));
    ribbonGeo.setIndex(new THREE.BufferAttribute(indices, 1));
    this.ribbonMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.ribbonMesh = new THREE.Mesh(ribbonGeo, this.ribbonMat);
    this.ribbonMesh.frustumCulled = false;
    this.pathGroup.add(this.ribbonMesh);

    // 3. Bright center spine along chosen trajectory
    this.spinePositions = new Float32Array((FSD5_SAMPLES + 1) * 3);
    const spineGeo = new THREE.BufferGeometry();
    spineGeo.setAttribute('position', new THREE.BufferAttribute(this.spinePositions, 3));
    this.spineMat = new THREE.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
    });
    this.spineLine = new THREE.Line(spineGeo, this.spineMat);
    this.spineLine.frustumCulled = false;
    this.pathGroup.add(this.spineLine);

    // 4. Pooled wireframe threat boxes + predicted traffic motion trail vectors
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.threatBoxGeo = new THREE.EdgesGeometry(unitBox);
    unitBox.dispose();

    for (let i = 0; i < VISUAL_BOX_POOL; i++) {
      const bMat = new THREE.LineBasicMaterial({
        color: 0xe2e8f0,
        transparent: true,
        opacity: 0.6,
        depthWrite: false,
      });
      const bMesh = new THREE.LineSegments(this.threatBoxGeo, bMat);
      bMesh.visible = false;
      bMesh.frustumCulled = false;
      this.threatBoxes.push({ mesh: bMesh, mat: bMat });
      this.pathGroup.add(bMesh);

      const tPos = new Float32Array(6);
      const tGeo = new THREE.BufferGeometry();
      tGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3));
      const tMat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      const tLine = new THREE.Line(tGeo, tMat);
      tLine.visible = false;
      tLine.frustumCulled = false;
      this.trailLines.push({ line: tLine, positions: tPos, mat: tMat });
      this.pathGroup.add(tLine);
    }

    this.pathGroup.visible = false;
  }

  public setExtendedContext(ctx: Fsd4ExtendedContext) {
    this.extendedCtx = ctx;
  }

  public setProfile(profile: FsdProfile) {
    this.profile = profile;
    this.mem.activeProfile = profile;
  }

  public getProfile(): FsdProfile {
    return this.profile;
  }

  public setSimTimeSec(t: number) {
    if (Number.isFinite(t)) this.simTimeSec = t;
  }

  private lastLeadDistM: number | null = null;

  public getAutoSignal(): 'off' | 'left' | 'right' {
    return this.enabled ? this.autoSignal : 'off';
  }

  public setNavDestination(destId: string | null) {
    this.navDestId = destId;
  }

  public notifyMotorwayWrap(deltaZ: number) {
    this.perception.notifyWrap(deltaZ);
  }

  public notifyManualOverride() {
    this.perception.notifyStale();
    this.prevSteer = 0;
    this.prevThrottle = 0;
    this.prevBrake = 0;
    this.speedIntegral = 0;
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
      this.mem.resetLearningSession();
      this.perception.reset();
      this.hasLastDemoYaw = false;
      this.lastDemoThrottle = 0;
      this.lastDemoBrake = 0;
      this.mem.logDecision('off', 'FSD 5.0 Learning started', 0);
    } else {
      this.mem.saveMemory(true);
      this.mem.logDecision(this.enabled ? this.intent : 'off', 'FSD 5.0 Learning saved', 0);
    }
  }

  public setEnabled(enabled: boolean) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.pathGroup.visible = enabled;
    if (enabled) {
      if (this.learningMode) this.learningMode = false;
      this.mem.memory.episodes += 1;
      this.resetRuntimeState();
      this.intent = 'cruising';
      this.mem.logDecision('cruising', 'FSD 5.0 engaged', 0);
      this.mem.saveMemory(true);
    } else {
      this.intent = 'off';
      this.autoSignal = 'off';
      for (let i = 0; i < this.candLines.length; i++) this.candLines[i].line.visible = false;
      for (let i = 0; i < this.threatBoxes.length; i++) {
        this.threatBoxes[i].mesh.visible = false;
        this.trailLines[i].line.visible = false;
      }
      this.mem.logDecision('off', 'FSD 5.0 disengaged', 0);
      this.mem.saveMemory(true);
    }
  }

  public resetRuntimeState() {
    this.perception.reset();
    this.planner.reset();
    this.mem.resetPerfCounters();
    this.prevSteer = 0;
    this.prevThrottle = 0;
    this.prevBrake = 0;
    this.speedIntegral = 0;
    this.reverseGuardActive = false;
    this.autoSignal = 'off';
    this.targetSpeedKmh = 0;
    this.mem.signalState = 'none';
    this.hasLastDemoYaw = false;
    this.lastDemoThrottle = 0;
    this.lastDemoBrake = 0;
  }

  public resetMemory() {
    this.mem.resetMemory();
    this.resetRuntimeState();
  }

  public getSpeedLimitKmh(mapId: MapId, playerX: number): number {
    if (mapId === 'motorway') return Math.abs(playerX) > 23.5 ? 65 : 110;
    return 65;
  }

  public adjustSpeedOffset(deltaKmh: number) {
    this.speedOffsetKmh = clamp(Math.round((this.speedOffsetKmh + deltaKmh) / 5) * 5, -50, 90);
    this.mem.saveMemory(false);
  }

  public resetSpeedOffset() {
    this.speedOffsetKmh = 0;
  }

  public requestLaneChange(dir: 'left' | 'right' | null, mapId: MapId, playerX: number) {
    this.planner.requestLaneChange(dir, mapId, playerX);
  }

  public consumeLaneChangeCompleted(): boolean {
    return this.planner.consumeLaneChangeCompleted();
  }

  public recordCrash(params: FsdCrashParams) {
    if (!this.enabled && !this.learningMode) return;
    const shouldBackUp = this.mem.recordCrash(params);
    if (this.learningMode) {
      this.mem.recordDemoCrash(params.source === 'wall' ? 'barrier' : params.otherAiRole || 'traffic');
    } else if (shouldBackUp) {
      this.planner.triggerCrashBackup();
    }
  }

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
    this.learnDistAccum += Math.hypot(player.vx, player.vz) * dt;
    if (this.learnSampleAccum < 0.1) return;

    const sampleDt = this.learnSampleAccum;
    const sampleDist = this.learnDistAccum;
    this.learnSampleAccum = 0;
    this.learnDistAccum = 0;

    this.perception.update(sampleDt, mapId, player, traffic, colliders, props);
    const ego = this.perception.ego;
    const speedLimitMs = Math.max(10, this.perception.road.speedLimitKmh / 3.6);

    if (sampleDist > 0.05 && sampleDist < 18 && ego.speed > 4) {
      this.mem.recordDemoDistance(sampleDist, mapId, ego.speed, speedLimitMs, ego.surface, maxWheelSlip);
      const pedalRate = (Math.abs(ctrl.throttle - this.lastDemoThrottle) + Math.abs(ctrl.brake - this.lastDemoBrake)) / Math.max(0.08, sampleDt);
      this.mem.recordDemoSmoothness(pedalRate);
      if (this.hasLastDemoYaw && ego.speed > 6.5 && Math.abs(ctrl.steer) > 0.16) {
        let dy = ego.yaw - this.lastDemoYaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        this.mem.recordDemoCornerPace((Math.abs(dy) / Math.max(0.08, sampleDt)) * ego.speed / 9.81);
      }
    }
    this.lastDemoThrottle = ctrl.throttle;
    this.lastDemoBrake = ctrl.brake;
    this.lastDemoYaw = ego.yaw;
    this.hasLastDemoYaw = true;

    // Observe braking onset TTC & side passing gaps
    const pool = this.perception.trafficPool;
    let bestTtc = Infinity;
    let bestRole = '';
    for (let i = 0; i < pool.length; i++) {
      const o = pool[i];
      if (!o.active || o.oppositeDirection) continue;
      const sumW = (ego.width + o.width) * 0.5;
      const sumL = (ego.length + o.length) * 0.5;
      if (o.fwdProj > sumL * 0.4 && o.fwdProj < 48 && Math.abs(o.latProj) < sumW + 1.8) {
        const closing = (ego.vx - o.vx) * ego.fwdX + (ego.vz - o.vz) * ego.fwdZ;
        if (closing > 1.8) {
          const ttc = Math.max(0.2, o.fwdProj - sumL) / closing;
          if (ttc < bestTtc) { bestTtc = ttc; bestRole = o.aiRole || ''; }
        }
      }
      if (ego.speed > 6 && Math.abs(o.fwdProj) < sumL * 0.6 && Math.abs(o.latProj) > sumW + 0.55 && Math.abs(o.latProj) < sumW + 5.0) {
        this.mem.recordDemoPass(Math.abs(o.latProj) - sumW, o.aiRole || undefined);
      }
    }
    if (ctrl.brake > 0.25 && ego.vLong > 5 && bestTtc < 4.2) {
      this.mem.recordDemoBrakingTtc(bestTtc, bestRole || undefined);
    }
    if (ego.speed > 6 && this.perception.colliderCount > 0) {
      const halfW = ego.width * 0.5;
      let minWall = Infinity;
      for (let i = 0; i < this.perception.colliderCount; i++) {
        const c = this.perception.nearbyColliders[i];
        const d = pointToObbDist(ego.x, ego.z, c.cx, c.cz, c.hx, c.hz, c.rotY, c.isCircle) - halfW;
        if (d > 0.55 && d < minWall) minWall = d;
      }
      if (minWall < 4.6) this.mem.recordDemoWallClearance(minWall);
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
      this.reverseGuardActive = player.engineStalled || player.flipped;
      return this.controlOut;
    }

    // 1. Perception
    this.perception.update(dt, mapId, player, traffic, colliders, props);
    const ego = this.perception.ego;
    const road = this.perception.road;
    if (this.perception.wrapDetectedThisStep) this.mem.wrapEventsDetected += 1;
    if (this.perception.stepDistanceM > 0 && this.perception.stepDistanceM < 15 && ego.speed > 4) {
      this.mem.rewardCleanDriving(this.perception.stepDistanceM, mapId, ego.surface);
    }

    // 1b. Match surrounding against learned 2k19 video events and adapt FSD 5.0 behavior
    let leadDistM: number | null = null;
    for (let i = 0; i < this.perception.trafficPool.length; i++) {
      const a = this.perception.trafficPool[i];
      if (!a.active) continue;
      if (a.relForwardM > 2 && a.relForwardM < 70 && Math.abs(a.relLateralM) < 2.2) {
        if (leadDistM === null || a.relForwardM < leadDistM) {
          leadDistM = a.relForwardM;
        }
      }
    }
    const leadClosingMs =
      leadDistM !== null && this.lastLeadDistM !== null && dt > 0
        ? (this.lastLeadDistM - leadDistM) / dt
        : 0;
    this.lastLeadDistM = leadDistM;

    const absCurv = Math.abs(ego.yawRate) / Math.max(3, ego.speed);
    const match2k19 = match2k19Situation(leadDistM, absCurv);
    if (match2k19) {
      const blend = Math.min(0.08, dt * 0.6);
      const surfaceHeadwayBonus = ego.surface === 'ice' ? 0.85 : ego.surface === 'wet' ? 0.35 : 0;
      const closingBonus = leadClosingMs > 4.5 ? 0.35 : 0;
      const targetHeadway = match2k19.headwaySec + surfaceHeadwayBonus + closingBonus;
      const targetLatG = ego.surface === 'ice' ? Math.min(match2k19.comfortLatG, 0.22) : ego.surface === 'wet' ? Math.min(match2k19.comfortLatG, 0.34) : match2k19.comfortLatG;
      this.mem.memory.timeHeadwaySec += (targetHeadway - this.mem.memory.timeHeadwaySec) * blend;
      this.mem.memory.comfortLatG += (targetLatG - this.mem.memory.comfortLatG) * blend;
      const targetPace = Math.max(0.75, Math.min(1.12, match2k19.paceGain));
      this.mem.memory.mapSpeedGain[mapId] += (targetPace - this.mem.memory.mapSpeedGain[mapId]) * (blend * 0.5);
      this.mem.memory.lastLesson =
        surfaceHeadwayBonus > 0
          ? `${match2k19.summary} (+${ego.surface} margin)`
          : match2k19.summary;
    }

    // 2. Quintic Spline + Multi-Agent + IDM Planning
    const plan = this.planner.plan(
      dt,
      ego,
      road,
      this.perception.trafficPool,
      this.perception.nearbyColliders,
      this.perception.colliderCount,
      this.perception.nearbyProps,
      this.perception.propCount,
      this.navDestId,
      this.speedOffsetKmh,
      this.profile,
      this.simTimeSec,
      this.mem
    );

    // 3. Comfort Jerk-Limited Actuator Control + Reverse-Safety Guard
    this.reverseGuardActive = false;
    const ext = this.extendedCtx;
    const manualGb = ext !== null && ext.manualGearbox;

    let throttle = 0;
    let brake = 0;
    let steer = 0;
    let handbrake = false;

    if (plan.reversing) {
      steer = clamp(plan.reverseSteer, -1, 1);
      throttle = manualGb && ext.gearIdx === -1 ? 0.65 : 0;
      brake = manualGb && ext.gearIdx === -1 ? 0 : 0.72;
      this.speedIntegral = 0;
    } else if (plan.holdStationary) {
      this.reverseGuardActive = true;
      steer = clamp(this.prevSteer * 0.9, -1, 1);
      handbrake = true;
      this.speedIntegral = 0;
    } else {
      const profCap = this.profile === 'chill' ? 0.56 : this.profile === 'hurry' ? 0.86 : 0.72;
      const profThrotJerk = this.profile === 'chill' ? 1.0 : this.profile === 'hurry' ? 2.2 : 1.45;
      const profBrakeJerk = this.profile === 'chill' ? 1.7 : this.profile === 'hurry' ? 3.4 : 2.45;
      const dmgComp = ext ? clamp((ext.wheelDamageFR - ext.wheelDamageFL) * 0.075, -0.09, 0.09) : 0;

      const targetSteer = clamp(plan.targetSteer + dmgComp, -1, 1);
      const smoothRate = plan.intent === 'evading' ? 8.8 : road.isMotorway ? 7.6 : 7.8;
      const rawSteer = this.prevSteer + (targetSteer - this.prevSteer) * (1 - Math.exp(-smoothRate * dt));
      const maxSteerStep = (plan.intent === 'evading' ? 2.3 : clamp(1.8 - ego.speed * 0.03, 0.72, 1.75)) * dt;
      steer = this.prevSteer + clamp(rawSteer - this.prevSteer, -maxSteerStep, maxSteerStep);

      if (plan.requestBrake) {
        this.speedIntegral = 0;
        brake = clamp(plan.brakeStrength, 0.12, 0.94);
        throttle = 0;
      } else {
        const err = plan.targetSpeedMs - ego.vLong;
        if (Math.abs(err) < 4.5) this.speedIntegral = clamp(this.speedIntegral + err * dt, -2.0, 2.0);
        else this.speedIntegral *= 0.9;
        // Blend IDM acceleration directly into pedal mapping for buttery tracking
        if (plan.idmAccelMs2 > 0.15 || err > 0.8) {
          throttle = clamp(0.14 + plan.idmAccelMs2 * 0.16 + err * 0.04 + this.speedIntegral * 0.025, 0.1, profCap);
        } else if (plan.idmAccelMs2 < -0.55 || err < -2.0) {
          brake = clamp(Math.max(-plan.idmAccelMs2 * 0.12, (-err - 1.8) * 0.05), 0.08, 0.6);
        } else {
          throttle = clamp(0.13 + err * 0.05 + this.speedIntegral * 0.02, 0, 0.34);
        }
      }

      if (!manualGb && brake > 0.08 && ego.vLong < 2.2) {
        this.reverseGuardActive = true;
        brake = 0;
        throttle = 0;
        handbrake = true;
      }

      // Hard jerk limit
      const sThrot = this.prevThrottle + (throttle - this.prevThrottle) * (1 - Math.exp(-5.0 * dt));
      throttle = this.prevThrottle + clamp(sThrot - this.prevThrottle, -profThrotJerk * 1.4 * dt, profThrotJerk * dt);
      if (!handbrake) {
        const urgent = plan.brakeStrength > 0.68;
        const sBrake = this.prevBrake + (brake - this.prevBrake) * (1 - Math.exp(-(urgent ? 8.5 : 5.4) * dt));
        const bJerk = urgent ? 6.8 : profBrakeJerk;
        brake = this.prevBrake + clamp(sBrake - this.prevBrake, -bJerk * 1.3 * dt, bJerk * dt);
      }
    }

    throttle = clamp(throttle, 0, 1);
    brake = clamp(brake, 0, 1);
    steer = clamp(steer, -1, 1);
    this.prevSteer = steer;
    this.prevThrottle = throttle;
    this.prevBrake = brake;

    this.controlOut.throttle = throttle;
    this.controlOut.brake = brake;
    this.controlOut.steer = steer;
    this.controlOut.handbrake = handbrake;

    this.intent = plan.intent;
    this.autoSignal = plan.autoSignal;
    this.targetSpeedKmh = Math.round(plan.targetSpeedMs * 3.6);

    // 4. Next-Gen 3D Visuals
    this.updateVisuals(ego, mapId, plan.selectedIdx, brake, plan.reversing);

    // 5. Diagnostics
    const m = this.mem;
    m.activeProfile = this.profile;
    m.signalState = plan.signalState;
    m.trackedTraffic = this.perception.trafficCount;
    m.nearbyObstacles = this.perception.colliderCount + this.perception.propCount;
    m.roadZone = road.zone;
    m.activeRampId = road.activeRampId;
    m.laneTargetX = plan.targetLaneX;
    m.overtakeState = plan.overtakeState;
    m.minTtcSec = plan.minTtcSec;
    m.threatCount = plan.threatCount;
    m.threatSource = plan.cutInSource;
    m.decisionReason = plan.reason;
    m.decisionConfidencePct = m.getConfidencePct(mapId);
    m.reverseGuardActive = this.reverseGuardActive;
    m.plannerMode = plan.plannerMode;
    m.cutInRisk = plan.cutInRisk;
    m.idmAccelMs2 = plan.idmAccelMs2;
    m.latGBudget = plan.latGBudget;
    m.candidatesEvaluated = plan.candidatesEvaluated;
    m.selectedOffsetM = plan.selectedOffsetM;
    m.logDecision(plan.intent, plan.reason, ego.speed);
    m.recordStepTime(performance.now() - startMs);

    return this.controlOut;
  }

  private updateVisuals(
    ego: { x: number; y: number; z: number; fwdX: number; fwdZ: number; rightX: number; rightZ: number; length: number; cgHeight: number },
    mapId: MapId,
    selectedIdx: number,
    brake: number,
    reversing: boolean
  ) {
    const now = performance.now();
    if (now - this.lastVisualMs < 33) return;
    this.lastVisualMs = now;
    this.pathGroup.visible = this.enabled;
    if (!this.enabled) return;

    // A. Candidate ghost "thought-tree" fan
    const cands = this.planner.candidates;
    for (let ci = 0; ci < FSD5_CANDIDATE_COUNT; ci++) {
      const c = cands[ci];
      const entry = this.candLines[ci];
      if (!c.active || ci === selectedIdx || reversing) {
        entry.line.visible = false;
        continue;
      }
      entry.line.visible = true;
      const arr = entry.positions;
      for (let s = 0; s <= FSD5_SAMPLES; s++) {
        const px = c.xs[s];
        const pz = c.zs[s];
        arr[s * 3] = px;
        arr[s * 3 + 1] = querySurfaceInfo(px, pz, mapId).height + 0.14;
        arr[s * 3 + 2] = pz;
      }
      entry.mat.color.setHex(c.hitHazard ? 0xf87171 : 0x94a3b8);
      entry.mat.opacity = c.hitHazard ? 0.28 : 0.2;
      (entry.line.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    }

    // B. Glowing chosen spline ribbon + crisp center spine
    const spineArr = this.spinePositions;
    const ribArr = this.ribbonPositions;
    if (reversing) {
      const baseY = ego.y - ego.cgHeight + 0.18;
      spineArr[0] = ego.x - ego.fwdX * ego.length * 0.48;
      spineArr[1] = baseY;
      spineArr[2] = ego.z - ego.fwdZ * ego.length * 0.48;
      for (let s = 1; s <= FSD5_SAMPLES; s++) {
        const d = s * 0.75;
        const lat = Math.sin(this.prevSteer) * d * 0.25;
        const px = spineArr[0] - ego.fwdX * d + ego.rightX * lat;
        const pz = spineArr[2] - ego.fwdZ * d + ego.rightZ * lat;
        spineArr[s * 3] = px;
        spineArr[s * 3 + 1] = querySurfaceInfo(px, pz, mapId).height + 0.18;
        spineArr[s * 3 + 2] = pz;
      }
      this.pathColor.setHex(0xf59e0b);
      this.spineColor.setHex(0xfef3c7);
    } else {
      const chosen = cands[selectedIdx];
      for (let s = 0; s <= FSD5_SAMPLES; s++) {
        const px = chosen.xs[s];
        const pz = chosen.zs[s];
        spineArr[s * 3] = px;
        spineArr[s * 3 + 1] = querySurfaceInfo(px, pz, mapId).height + 0.19;
        spineArr[s * 3 + 2] = pz;
      }
      if (this.intent === 'stopped') {
        this.pathColor.setHex(0x10b981);
        this.spineColor.setHex(0xd1fae5);
      } else if (brake > 0.22 || this.intent === 'braking') {
        this.pathColor.setHex(0xef4444);
        this.spineColor.setHex(0xfee2e2);
      } else if (this.intent === 'lane-change' || this.intent === 'evading') {
        this.pathColor.setHex(0xf59e0b);
        this.spineColor.setHex(0xfef3c7);
      } else {
        this.pathColor.setHex(0x818cf8); // Signature FSD 5.0 indigo-violet ribbon
        this.spineColor.setHex(0x22d3ee); // Razor-sharp electric cyan spine
      }
    }

    for (let s = 0; s <= FSD5_SAMPLES; s++) {
      const px = spineArr[s * 3];
      const py = spineArr[s * 3 + 1] - 0.03;
      const pz = spineArr[s * 3 + 2];
      const tx = s < FSD5_SAMPLES ? spineArr[(s + 1) * 3] - px : px - spineArr[(s - 1) * 3];
      const tz = s < FSD5_SAMPLES ? spineArr[(s + 1) * 3 + 2] - pz : pz - spineArr[(s - 1) * 3 + 2];
      const len = Math.hypot(tx, tz);
      const rx = len > 0.001 ? -tz / len : ego.rightX;
      const rz = len > 0.001 ? tx / len : ego.rightZ;
      const halfW = 1.65 * (1 - (s / FSD5_SAMPLES) * 0.55);
      const b = s * 6;
      ribArr[b] = px - rx * halfW;
      ribArr[b + 1] = py;
      ribArr[b + 2] = pz - rz * halfW;
      ribArr[b + 3] = px + rx * halfW;
      ribArr[b + 4] = py;
      ribArr[b + 5] = pz + rz * halfW;
    }
    this.ribbonMat.color.copy(this.pathColor);
    this.spineMat.color.copy(this.spineColor);
    (this.spineLine.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.ribbonMesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;

    // C. Threat boxes + predicted 1.85s traffic motion trail vectors
    const pool = this.perception.trafficPool;
    const preds = this.planner.agentPreds;
    let picked = 0;
    for (let i = 0; i < VISUAL_BOX_POOL; i++) {
      this.pickedIdx[i] = -1;
      this.pickedDist[i] = 74;
    }
    for (let i = 0; i < pool.length; i++) {
      const o = pool[i];
      if (!o.active || o.distToEgo > 74) continue;
      let slot = -1;
      if (picked < VISUAL_BOX_POOL) slot = picked++;
      else {
        let worst = 0;
        for (let j = 1; j < VISUAL_BOX_POOL; j++) {
          if (this.pickedDist[j] > this.pickedDist[worst]) worst = j;
        }
        if (o.distToEgo < this.pickedDist[worst]) slot = worst;
      }
      if (slot >= 0) {
        this.pickedIdx[slot] = i;
        this.pickedDist[slot] = o.distToEgo;
      }
    }

    for (let i = 0; i < VISUAL_BOX_POOL; i++) {
      const b = this.threatBoxes[i];
      const tl = this.trailLines[i];
      const idx = this.pickedIdx[i];
      if (idx < 0) {
        b.mesh.visible = false;
        tl.line.visible = false;
        continue;
      }
      const o = pool[idx];
      const pr = preds[idx];
      const boxH = Math.max(1.45, o.cgHeight * 2.45);
      b.mesh.visible = true;
      b.mesh.position.set(o.x, o.y - o.cgHeight + boxH * 0.5 + 0.08, o.z);
      b.mesh.rotation.set(0, o.yaw, 0);
      b.mesh.scale.set(o.width + 0.35, boxH, o.length + 0.35);

      const risk = pr && pr.active ? pr.riskLevel : 0;
      const colorHex = risk === 2 ? 0xef4444 : risk === 1 || (pr && pr.cutInRisk) ? 0xf59e0b : 0xe2e8f0;
      b.mat.color.setHex(colorHex);
      b.mat.opacity = risk === 2 ? 0.94 : risk === 1 ? 0.84 : 0.44;

      if (pr && pr.active && o.speed > 2.0) {
        tl.line.visible = true;
        tl.positions[0] = o.x;
        tl.positions[1] = o.y - o.cgHeight + 0.42;
        tl.positions[2] = o.z;
        tl.positions[3] = pr.predEndX;
        tl.positions[4] = querySurfaceInfo(pr.predEndX, pr.predEndZ, mapId).height + 0.42;
        tl.positions[5] = pr.predEndZ;
        tl.mat.color.setHex(pr.cutInRisk ? 0xf59e0b : pr.brakingHard ? 0xef4444 : 0x38bdf8);
        tl.mat.opacity = pr.cutInRisk || pr.brakingHard ? 0.92 : 0.52;
        (tl.line.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      } else {
        tl.line.visible = false;
      }
    }
  }

  public getDiagnosticsSnapshot(): FsdDiagnosticsSnapshot {
    return this.mem.getHudDiagnostics();
  }

  public getLearningHudState(mapId: MapId): FsdLearningHudState {
    const m = this.mem.memory;
    return {
      active: this.learningMode,
      demoKm: Math.round(m.humanDemo.totalMeters / 10) / 100,
      sessionMeters: Math.round(this.mem.sessionDemoMeters),
      lessonsLearned: m.humanDemo.lessons,
      sessionLessons: this.mem.sessionDemoLessons,
      brakingLeadSec: Math.round(m.timeHeadwaySec * 100) / 100,
      safetyMarginM: Math.round(m.safetyMargin * 10) / 10,
      wallMarginM: Math.round(m.wallMargin * 10) / 10,
      dodgeAggression: Math.round(m.comfortLatG * 100) / 100,
      pacePct: Math.round(m.mapSpeedGain[mapId] * 100),
      smoothnessPct: Math.round(m.humanDemo.smoothnessPct),
      cornerPacePct: Math.round(m.humanDemo.cornerPacePct),
      suggestedProfile: this.mem.getSuggestedProfile(),
      lastLesson: m.humanDemo.lastLesson,
    };
  }

  public getHudState(mapId: MapId, playerX = 0): FsdHudState {
    const speedLimitKmh = this.getSpeedLimitKmh(mapId, playerX);
    const setSpeedKmh = clamp(speedLimitKmh + this.speedOffsetKmh, 30, 220);
    return {
      enabled: this.enabled,
      intent: this.intent,
      episodes: this.mem.memory.episodes,
      crashesLearned: this.mem.memory.crashesLearned,
      nearMisses: this.mem.memory.nearMisses,
      stuckRecoveries: this.mem.memory.stuckRecoveries,
      hazardCells: this.mem.getHazardCount(),
      cleanKm: Math.round(this.mem.memory.totalCleanMeters / 10) / 100,
      confidencePct: this.mem.getConfidencePct(mapId),
      targetSpeedKmh: this.targetSpeedKmh,
      speedLimitKmh,
      speedOffsetKmh: this.speedOffsetKmh,
      setSpeedKmh,
      speedGainPct: Math.round(this.mem.memory.mapSpeedGain[mapId] * 100),
      lastLesson: this.mem.memory.lastLesson,
      surfaceCaution: this.perception.road.aheadSurface,
      lastDangerSource: this.mem.lastDangerSource,
      lastDangerSpeedKmh: Math.round(this.mem.lastDangerSpeed * 3.6),
      sessionCrashes: this.mem.sessionCrashes,
    };
  }

  public dispose() {
    this.mem.saveMemory(true);
    this.ribbonMesh.geometry.dispose();
    this.ribbonMat.dispose();
    this.spineLine.geometry.dispose();
    this.spineMat.dispose();
    this.threatBoxGeo.dispose();
    for (let i = 0; i < this.candLines.length; i++) {
      this.candLines[i].line.geometry.dispose();
      this.candLines[i].mat.dispose();
    }
    for (let i = 0; i < this.threatBoxes.length; i++) {
      this.threatBoxes[i].mat.dispose();
      this.trailLines[i].line.geometry.dispose();
      this.trailLines[i].mat.dispose();
    }
  }
}
