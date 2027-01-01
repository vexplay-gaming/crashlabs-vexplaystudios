import type { FsdDynamicProp, FsdVehicleSnapshot } from '../fsd';
import type { MapId, StaticBoxCollider } from '../types';
import {
  ARENA_HALF,
  getMotorwayRampCenterX,
  MOTORWAY_ACCESS_HALF_W,
  MOTORWAY_ACCESS_X,
  MOTORWAY_LANES_NORTH,
  MOTORWAY_LANES_SOUTH,
  MOTORWAY_RAMPS,
  querySurfaceInfo,
} from '../world';
import {
  clamp,
  type EgoState,
  type RoadState,
  type TrackedCollider,
  type TrackedProp,
  type TrackedTraffic,
} from './types';

const ACCESS_SPLIT_X = 23.5;
const WRAP_JUMP_THRESH_M = 280;
const STALE_TELEPORT_M = 45;
const MAX_ACCEL_MS2 = 18;
const MAX_TRAFFIC_POOL = 32;
const MAX_COLLIDER_POOL = 96;
const MAX_PROP_POOL = 64;

/**
 * Perception subsystem:
 * - Copies all mutable physics snapshot primitives into owned pooled buffers
 * - Estimates filtered acceleration for ego and traffic vehicles
 * - Detects motorway Z-wrap teleports & stale positions after manual override
 * - Filters opposite-carriageway & parallel-road vehicles on the divided motorway
 * - Detects road zone, carriageway bounds, nearby ramps, and ahead surface grip
 */
export class Fsd4Perception {
  public readonly ego: EgoState = {
    id: 'player',
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    ax: 0,
    az: 0,
    yaw: 0,
    yawRate: 0,
    fwdX: 0,
    fwdZ: -1,
    rightX: 1,
    rightZ: 0,
    vLong: 0,
    vLat: 0,
    speed: 0,
    width: 2,
    length: 4.5,
    maxSpeed: 60,
    cgHeight: 0.5,
    surface: 'tarmac',
    engineStalled: false,
    flipped: false,
    damageEngine: 0,
  };

  public readonly road: RoadState = {
    mapId: 'desert',
    zone: 'arena',
    isMotorway: false,
    headingSouth: false,
    onAccessRoad: false,
    roadMinX: -ARENA_HALF,
    roadMaxX: ARENA_HALF,
    laneCenters: [],
    nearestLaneIdx: -1,
    speedLimitKmh: 65,
    aheadSurface: 'tarmac',
    aheadFriction: 1.18,
    farAheadSurface: 'tarmac',
    farAheadFriction: 1.18,
    activeRampId: null,
    activeRampKind: null,
    nearRampMerge: false,
    nearRampCenterX: 0,
    nearRampHalfW: 4.3,
    rampTargetX: 0,
    onRampTransition: false,
  };

  public readonly trafficPool: TrackedTraffic[] = [];
  public trafficCount = 0;

  public readonly nearbyColliders: TrackedCollider[] = [];
  public colliderCount = 0;

  public readonly nearbyProps: TrackedProp[] = [];
  public propCount = 0;

  public wrapDetectedThisStep = false;
  public stepDistanceM = 0;
  private hasPrevEgo = false;
  private prevEgoX = 0;
  private prevEgoZ = 0;
  private prevEgoVx = 0;
  private prevEgoVz = 0;
  private seq = 0;
  private pendingWrapDeltaZ = 0;
  private lastMapId: MapId | null = null;
  private lastActiveAtMs = 0;

  constructor() {
    for (let i = 0; i < MAX_TRAFFIC_POOL; i++) {
      this.trafficPool.push({
        active: false,
        id: '',
        x: 0,
        y: 0,
        z: 0,
        prevX: 0,
        prevZ: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        prevVx: 0,
        prevVz: 0,
        ax: 0,
        az: 0,
        yaw: 0,
        yawRate: 0,
        speed: 0,
        width: 2,
        length: 4.5,
        cgHeight: 0.5,
        surface: 'tarmac',
        engineStalled: false,
        flipped: false,
        damageEngine: 0,
        aiRole: '',
        onSameRoadSide: true,
        oppositeDirection: false,
        lastSeenSeq: -1,
        hasHistory: false,
        distSqToEgo: 0,
        distToEgo: 0,
        dx: 0,
        dz: 0,
        fwdProj: 0,
        latProj: 0,
        laneIdx: -1,
      });
    }

    for (let i = 0; i < MAX_COLLIDER_POOL; i++) {
      this.nearbyColliders.push({
        cx: 0,
        cy: 0,
        cz: 0,
        hx: 0,
        hy: 0,
        hz: 0,
        rotY: 0,
        isCircle: false,
        kind: 'barrier',
        roughRadius: 0,
        distSqToEgo: 0,
      });
    }

    for (let i = 0; i < MAX_PROP_POOL; i++) {
      this.nearbyProps.push({
        x: 0,
        z: 0,
        radius: 0.4,
        distSqToEgo: 0,
      });
    }
  }

  public reset() {
    this.hasPrevEgo = false;
    this.pendingWrapDeltaZ = 0;
    this.wrapDetectedThisStep = false;
    this.stepDistanceM = 0;
    this.trafficCount = 0;
    this.colliderCount = 0;
    this.propCount = 0;
    this.lastActiveAtMs = 0;
    for (let i = 0; i < this.trafficPool.length; i++) {
      this.trafficPool[i].active = false;
      this.trafficPool[i].hasHistory = false;
    }
  }

  public notifyWrap(deltaZ: number) {
    this.pendingWrapDeltaZ += deltaZ;
  }

  public notifyStale() {
    this.hasPrevEgo = false;
    for (let i = 0; i < this.trafficPool.length; i++) {
      this.trafficPool[i].hasHistory = false;
    }
  }

  private findOrAllocateSlot(id: string): TrackedTraffic | null {
    // 1. Existing active track with matching id
    for (let i = 0; i < this.trafficPool.length; i++) {
      const slot = this.trafficPool[i];
      if (slot.active && slot.id === id) return slot;
    }
    // 2. First inactive slot
    for (let i = 0; i < this.trafficPool.length; i++) {
      const slot = this.trafficPool[i];
      if (!slot.active) {
        slot.active = true;
        slot.id = id;
        slot.hasHistory = false;
        slot.ax = 0;
        slot.az = 0;
        return slot;
      }
    }
    return null;
  }

  public update(
    dt: number,
    mapId: MapId,
    player: FsdVehicleSnapshot,
    traffic: FsdVehicleSnapshot[],
    colliders: StaticBoxCollider[],
    props: FsdDynamicProp[]
  ) {
    this.seq += 1;
    this.wrapDetectedThisStep = false;
    this.stepDistanceM = 0;

    const nowMs = performance.now();
    // Detect pause / manual-override gap so trackers never compute spike accelerations
    if (this.lastActiveAtMs > 0 && nowMs - this.lastActiveAtMs > 250) {
      this.notifyStale();
    }
    this.lastActiveAtMs = nowMs;

    if (this.lastMapId !== null && this.lastMapId !== mapId) {
      this.reset();
    }
    this.lastMapId = mapId;

    // 1. Copy ego snapshot primitives
    const e = this.ego;
    e.id = player.id;
    e.x = player.x;
    e.y = player.y;
    e.z = player.z;
    e.vx = player.vx;
    e.vy = player.vy;
    e.vz = player.vz;
    e.yaw = player.yaw;
    e.yawRate = clamp(player.yawRate, -4.5, 4.5);
    e.width = player.width;
    e.length = player.length;
    e.maxSpeed = player.maxSpeed;
    e.cgHeight = player.cgHeight;
    e.surface = player.surface;
    e.engineStalled = player.engineStalled;
    e.flipped = player.flipped;
    e.damageEngine = player.damageEngine;

    const cosY = Math.cos(e.yaw);
    const sinY = Math.sin(e.yaw);
    e.fwdX = -sinY;
    e.fwdZ = -cosY;
    e.rightX = cosY;
    e.rightZ = -sinY;
    e.vLong = e.vx * e.fwdX + e.vz * e.fwdZ;
    e.vLat = e.vx * e.rightX + e.vz * e.rightZ;
    e.speed = Math.hypot(e.vx, e.vz);

    let detectedWrapDeltaZ = this.pendingWrapDeltaZ;
    this.pendingWrapDeltaZ = 0;

    if (this.hasPrevEgo && dt > 1e-4) {
      const dzRaw = e.z - this.prevEgoZ;
      if (detectedWrapDeltaZ === 0 && mapId === 'motorway' && Math.abs(dzRaw) > WRAP_JUMP_THRESH_M) {
        detectedWrapDeltaZ = dzRaw > 0 ? 680 : -680;
      }
      if (detectedWrapDeltaZ !== 0) {
        this.wrapDetectedThisStep = true;
        this.prevEgoZ += detectedWrapDeltaZ;
      }
      const stepD = Math.hypot(e.x - this.prevEgoX, e.z - this.prevEgoZ);
      if (stepD > STALE_TELEPORT_M) {
        // Vehicle respawn/teleport: reset derivatives cleanly
        e.ax = 0;
        e.az = 0;
        this.notifyStale();
      } else {
        this.stepDistanceM = stepD;
        const rawAx = clamp((e.vx - this.prevEgoVx) / dt, -MAX_ACCEL_MS2, MAX_ACCEL_MS2);
        const rawAz = clamp((e.vz - this.prevEgoVz) / dt, -MAX_ACCEL_MS2, MAX_ACCEL_MS2);
        const alpha = 1 - Math.exp(-8 * dt);
        e.ax += (rawAx - e.ax) * alpha;
        e.az += (rawAz - e.az) * alpha;
      }
    } else {
      e.ax = 0;
      e.az = 0;
    }

    this.prevEgoX = e.x;
    this.prevEgoZ = e.z;
    this.prevEgoVx = e.vx;
    this.prevEgoVz = e.vz;
    this.hasPrevEgo = true;

    // 2. Road & surface detection
    this.updateRoadState(mapId);

    // 3. Track nearby traffic vehicles (copied primitives, filtered)
    const isMw = this.road.isMotorway;
    const mwSouth = this.road.headingSouth;
    const onAccess = this.road.onAccessRoad;
    const accelAlpha = dt > 1e-4 ? 1 - Math.exp(-6.5 * dt) : 0;

    let activeCount = 0;
    for (let i = 0; i < traffic.length; i++) {
      const snap = traffic[i];
      if (!snap || snap.id === e.id) continue;

      const slot = this.findOrAllocateSlot(snap.id);
      if (!slot) break;

      if (detectedWrapDeltaZ !== 0 && slot.hasHistory) {
        slot.prevZ += detectedWrapDeltaZ;
      }

      if (slot.hasHistory && dt > 1e-4) {
        const jumpD = Math.hypot(snap.x - slot.prevX, snap.z - slot.prevZ);
        if (jumpD > STALE_TELEPORT_M) {
          // Traffic car recycled ahead/behind on motorway
          slot.ax = 0;
          slot.az = 0;
        } else {
          const rawAx = clamp((snap.vx - slot.prevVx) / dt, -MAX_ACCEL_MS2, MAX_ACCEL_MS2);
          const rawAz = clamp((snap.vz - slot.prevVz) / dt, -MAX_ACCEL_MS2, MAX_ACCEL_MS2);
          slot.ax += (rawAx - slot.ax) * accelAlpha;
          slot.az += (rawAz - slot.az) * accelAlpha;
        }
      } else {
        slot.ax = 0;
        slot.az = 0;
      }

      slot.prevX = snap.x;
      slot.prevZ = snap.z;
      slot.prevVx = snap.vx;
      slot.prevVz = snap.vz;
      slot.hasHistory = true;
      slot.lastSeenSeq = this.seq;

      slot.x = snap.x;
      slot.y = snap.y;
      slot.z = snap.z;
      slot.vx = snap.vx;
      slot.vy = snap.vy;
      slot.vz = snap.vz;
      slot.yaw = snap.yaw;
      slot.yawRate = clamp(snap.yawRate, -3.2, 3.2);
      slot.speed = Math.hypot(snap.vx, snap.vz);
      slot.width = snap.width;
      slot.length = snap.length;
      slot.cgHeight = snap.cgHeight;
      slot.surface = snap.surface;
      slot.engineStalled = snap.engineStalled;
      slot.flipped = snap.flipped;
      slot.damageEngine = snap.damageEngine;
      slot.aiRole = snap.aiRole || '';

      slot.dx = slot.x - e.x;
      slot.dz = slot.z - e.z;
      slot.distSqToEgo = slot.dx * slot.dx + slot.dz * slot.dz;
      slot.distToEgo = Math.sqrt(slot.distSqToEgo);
      slot.fwdProj = slot.dx * e.fwdX + slot.dz * e.fwdZ;
      slot.latProj = slot.dx * e.rightX + slot.dz * e.rightZ;

      if (isMw) {
        const otherSouth = slot.x < 0;
        const otherAccess = Math.abs(slot.x) > ACCESS_SPLIT_X;
        slot.onSameRoadSide = otherSouth === mwSouth && otherAccess === onAccess;
        // Relative heading check catches wrong-way vehicles even on same carriageway
        const oFwdX = -Math.sin(slot.yaw);
        const oFwdZ = -Math.cos(slot.yaw);
        const dirDot = oFwdX * e.fwdX + oFwdZ * e.fwdZ;
        slot.oppositeDirection = otherSouth !== mwSouth || dirDot < -0.35;

        if (otherAccess) {
          slot.laneIdx = -1;
        } else {
          const lanes = otherSouth ? MOTORWAY_LANES_SOUTH : MOTORWAY_LANES_NORTH;
          let bestIdx = 0;
          let bestD = Infinity;
          for (let li = 0; li < lanes.length; li++) {
            const d = Math.abs(slot.x - lanes[li]);
            if (d < bestD) {
              bestD = d;
              bestIdx = li;
            }
          }
          slot.laneIdx = bestIdx;
        }
      } else {
        slot.onSameRoadSide = true;
        const oFwdX = -Math.sin(slot.yaw);
        const oFwdZ = -Math.cos(slot.yaw);
        slot.oppositeDirection = slot.speed > 3 && oFwdX * e.fwdX + oFwdZ * e.fwdZ < -0.45;
        slot.laneIdx = -1;
      }

      activeCount++;
    }

    // Expire tracks that despawned
    for (let i = 0; i < this.trafficPool.length; i++) {
      const slot = this.trafficPool[i];
      if (slot.active && slot.lastSeenSeq !== this.seq) {
        slot.active = false;
        slot.hasHistory = false;
        slot.id = '';
      }
    }
    this.trafficCount = activeCount;

    // 4. Filter static colliders near ego
    const colRange = Math.max(52, e.speed * 3.1 + 18);
    let cCount = 0;
    for (let i = 0; i < colliders.length && cCount < MAX_COLLIDER_POOL; i++) {
      const c = colliders[i];
      if (e.y - e.cgHeight > c.cy + c.hy + 0.25) continue;
      const dx = c.cx - e.x;
      const dz = c.cz - e.z;
      const roughR = Math.hypot(c.hx, c.hz);
      const maxD = colRange + roughR;
      const dSq = dx * dx + dz * dz;
      if (dSq > maxD * maxD) continue;

      const out = this.nearbyColliders[cCount++];
      out.cx = c.cx;
      out.cy = c.cy;
      out.cz = c.cz;
      out.hx = c.hx;
      out.hy = c.hy;
      out.hz = c.hz;
      out.rotY = c.rotY;
      out.isCircle = c.kind === 'pillar' || c.kind === 'bollard';
      out.kind = c.kind;
      out.roughRadius = roughR;
      out.distSqToEgo = dSq;
    }
    this.colliderCount = cCount;

    // 5. Filter dynamic props near ego
    const propRange = Math.max(28, e.speed * 1.45 + 10);
    const propRangeSq = propRange * propRange;
    let pCount = 0;
    for (let i = 0; i < props.length && pCount < MAX_PROP_POOL; i++) {
      const pr = props[i];
      const dx = pr.x - e.x;
      const dz = pr.z - e.z;
      const dSq = dx * dx + dz * dz;
      if (dSq > propRangeSq) continue;
      const out = this.nearbyProps[pCount++];
      out.x = pr.x;
      out.z = pr.z;
      out.radius = pr.radius;
      out.distSqToEgo = dSq;
    }
    this.propCount = pCount;
  }

  private updateRoadState(mapId: MapId) {
    const e = this.ego;
    const r = this.road;
    r.mapId = mapId;
    r.isMotorway = mapId === 'motorway';
    r.activeRampId = null;
    r.activeRampKind = null;
    r.nearRampMerge = false;
    r.nearRampCenterX = 0;
    r.nearRampHalfW = 4.3;
    r.rampTargetX = e.x;
    r.onRampTransition = false;

    if (r.isMotorway) {
      const south = e.x < -0.5;
      const ax = Math.abs(e.x);
      const onAccess = ax > ACCESS_SPLIT_X;
      r.headingSouth = south;
      r.onAccessRoad = onAccess;

      // Check real motorway ramp definitions from world.ts
      let activeRampRef: (typeof MOTORWAY_RAMPS)[number] | null = null;
      for (let i = 0; i < MOTORWAY_RAMPS.length; i++) {
        const ramp = MOTORWAY_RAMPS[i];
        const sideMatches = (ramp.side === 1 && !south) || (ramp.side === -1 && south);
        if (!sideMatches) continue;
        if (e.z >= ramp.zStart - 22 && e.z <= ramp.zEnd + 22) {
          const rcx = getMotorwayRampCenterX(ramp, e.z);
          if (Math.abs(e.x - rcx) <= ramp.halfWidth + 2.8 && ax > 13.5 && ax < MOTORWAY_ACCESS_X + 2.0) {
            r.activeRampId = ramp.id;
            r.activeRampKind = ramp.kind;
            r.nearRampCenterX = rcx;
            r.nearRampHalfW = ramp.halfWidth;
            r.rampTargetX = rcx;
            r.onRampTransition = true;
            activeRampRef = ramp;
          } else if (ax >= 10 && ax <= 20 && e.z >= ramp.railGapStart - 16 && e.z <= ramp.railGapEnd + 16) {
            r.nearRampMerge = true;
            r.activeRampId = ramp.id;
            r.activeRampKind = ramp.kind;
            r.nearRampCenterX = rcx;
            r.nearRampHalfW = ramp.halfWidth;
            r.rampTargetX = rcx;
            activeRampRef = ramp;
          }
          break;
        }
      }

      if (r.onRampTransition && activeRampRef) {
        r.zone = 'ramp';
        // Dynamically encompass the actual ramp curve so FSD can smoothly exit/merge!
        const rLo = r.nearRampCenterX - activeRampRef.halfWidth + 0.5;
        const rHi = r.nearRampCenterX + activeRampRef.halfWidth - 0.5;
        r.roadMinX = Math.min(rLo, onAccess ? (south ? -MOTORWAY_ACCESS_X - 4.0 : MOTORWAY_ACCESS_X - 4.0) : (south ? -15.8 : 1.8));
        r.roadMaxX = Math.max(rHi, onAccess ? (south ? -MOTORWAY_ACCESS_X + 4.0 : MOTORWAY_ACCESS_X + 4.0) : (south ? -1.8 : 15.8));
        r.laneCenters = [r.nearRampCenterX];
        r.speedLimitKmh = 65;
      } else if (onAccess) {
        r.zone = south ? 'access-west' : 'access-east';
        const minAcc = MOTORWAY_ACCESS_X - MOTORWAY_ACCESS_HALF_W + 0.6;
        const maxAcc = MOTORWAY_ACCESS_X + MOTORWAY_ACCESS_HALF_W - 0.6;
        r.roadMinX = south ? -maxAcc : minAcc;
        r.roadMaxX = south ? -minAcc : maxAcc;
        r.laneCenters = south
          ? [-MOTORWAY_ACCESS_X - 1.9, -MOTORWAY_ACCESS_X + 1.9]
          : [MOTORWAY_ACCESS_X - 1.9, MOTORWAY_ACCESS_X + 1.9];
        r.speedLimitKmh = 65;
      } else {
        r.zone = south ? 'main-south' : 'main-north';
        r.roadMinX = south ? -15.8 : 1.8;
        r.roadMaxX = south ? -1.8 : 15.8;
        r.laneCenters = south ? MOTORWAY_LANES_SOUTH : MOTORWAY_LANES_NORTH;
        r.speedLimitKmh = 110;
      }

      // If near a motorway ramp gap while on the outer lane, widen that edge slightly so exits aren't blocked by roadMinX/roadMaxX
      if (!r.onRampTransition && activeRampRef && e.z >= activeRampRef.railGapStart && e.z <= activeRampRef.railGapEnd) {
        if (activeRampRef.side === 1) {
          r.roadMaxX = Math.max(r.roadMaxX, r.nearRampCenterX + activeRampRef.halfWidth - 0.5);
        } else {
          r.roadMinX = Math.min(r.roadMinX, r.nearRampCenterX - activeRampRef.halfWidth + 0.5);
        }
      }

      let bestIdx = 0;
      let bestD = Infinity;
      for (let i = 0; i < r.laneCenters.length; i++) {
        const d = Math.abs(e.x - r.laneCenters[i]);
        if (d < bestD) {
          bestD = d;
          bestIdx = i;
        }
      }
      r.nearestLaneIdx = bestIdx;
    } else {
      r.headingSouth = false;
      r.onAccessRoad = false;
      r.roadMinX = -ARENA_HALF + 8;
      r.roadMaxX = ARENA_HALF - 8;
      r.laneCenters = [];
      r.nearestLaneIdx = -1;
      r.speedLimitKmh = 65;
      r.zone = Math.max(Math.abs(e.x), Math.abs(e.z)) <= ARENA_HALF ? 'arena' : 'offroad';
    }

    const lookNear = clamp(e.speed * 0.65, 8, 22);
    const lookFar = clamp(e.speed * 1.35, 16, 40);
    const sNear = querySurfaceInfo(e.x + e.fwdX * lookNear, e.z + e.fwdZ * lookNear, mapId);
    const sFar = querySurfaceInfo(e.x + e.fwdX * lookFar, e.z + e.fwdZ * lookFar, mapId);
    r.aheadSurface = sNear.surface;
    r.aheadFriction = sNear.friction;
    r.farAheadSurface = sFar.surface;
    r.farAheadFriction = sFar.friction;
  }
}
