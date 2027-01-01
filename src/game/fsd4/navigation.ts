import type { MapId } from '../types';
import {
  MOTORWAY_ACCESS_HALF_W,
  MOTORWAY_ACCESS_X,
  MOTORWAY_LANES_NORTH,
  MOTORWAY_LANES_SOUTH,
} from '../world';
import type { Fsd4Diagnostics } from './diagnostics';
import {
  clamp,
  type EgoState,
  type NavigationPlan,
  type RoadState,
  type TrackedTraffic,
} from './types';

// Perimeter-safe patrol loop for Desert and Grid Lab arenas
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

/**
 * Navigation subsystem:
 * - Route Planner: arena loop patrol or motorway longitudinal progression
 * - Intersection / Merge Planner: geometry-based ramp merge/yield caution
 *   (world.ts does NOT define traffic lights or signalized intersections)
 * - Lane Planner: continuous corridor scoring with hysteresis + driver blinker lane changes
 * - Stuck-route recovery: advances waypoint if blocked repeatedly on arena maps
 */
export class Fsd4Navigation {
  public readonly plan: NavigationPlan = {
    goalX: 0,
    goalZ: -50,
    targetLaneX: MOTORWAY_LANES_NORTH[1],
    laneChangeRequested: false,
    laneChangeDir: null,
    routeIdx: 0,
    intersectionCaution: 0,
    recommendedMaxSpeedFactor: 1.0,
    routeMode: 'arena-loop',
    laneReason: 'Following route',
  };

  private routeIdx = 0;
  private currentLaneTargetX: number = MOTORWAY_LANES_NORTH[1];
  private laneHoldTimer = 0;
  private requestedLaneTargetX: number | null = null;
  private requestedLaneDir: 'left' | 'right' | null = null;
  private laneChangeCompleted = false;
  private initializedForMap: MapId | null = null;

  public reset() {
    this.laneHoldTimer = 0;
    this.requestedLaneTargetX = null;
    this.requestedLaneDir = null;
    this.laneChangeCompleted = false;
    this.initializedForMap = null;
  }

  public requestLaneChange(dir: 'left' | 'right' | null, mapId: MapId, playerX: number) {
    if (!dir || mapId !== 'motorway') {
      this.requestedLaneTargetX = null;
      this.requestedLaneDir = null;
      this.laneChangeCompleted = false;
      return;
    }

    const mwSouth = playerX < -0.5;
    const onAccess = Math.abs(playerX) > 23.5;
    // Driver-perspective lateral direction: northbound (-Z) left = -X, southbound (+Z) left = +X
    const stepSign = mwSouth ? (dir === 'left' ? 1 : -1) : (dir === 'left' ? -1 : 1);

    if (onAccess) {
      const lo = mwSouth ? -MOTORWAY_ACCESS_X - MOTORWAY_ACCESS_HALF_W + 1.4 : MOTORWAY_ACCESS_X - MOTORWAY_ACCESS_HALF_W + 1.4;
      const hi = mwSouth ? -MOTORWAY_ACCESS_X + MOTORWAY_ACCESS_HALF_W - 1.4 : MOTORWAY_ACCESS_X + MOTORWAY_ACCESS_HALF_W - 1.4;
      this.requestedLaneTargetX = clamp(playerX + stepSign * 3.8, lo, hi);
      this.requestedLaneDir = dir;
      this.laneHoldTimer = 2.0;
      this.laneChangeCompleted = false;
      return;
    }

    const lanes = mwSouth ? MOTORWAY_LANES_SOUTH : MOTORWAY_LANES_NORTH;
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
    this.requestedLaneDir = dir;
    this.currentLaneTargetX = targetX;
    this.laneHoldTimer = 2.2;
    this.laneChangeCompleted = false;
  }

  public consumeLaneChangeCompleted(): boolean {
    if (!this.laneChangeCompleted) return false;
    this.laneChangeCompleted = false;
    return true;
  }

  public advanceArenaWaypointOnStuck() {
    this.routeIdx = (this.routeIdx + 1) % ARENA_ROUTE.length;
  }

  public setTargetLaneOverride(targetX: number, holdSec: number, reason: string) {
    this.currentLaneTargetX = targetX;
    this.laneHoldTimer = Math.max(this.laneHoldTimer, holdSec);
    this.plan.targetLaneX = targetX;
    this.plan.laneReason = reason;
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

  public update(
    dt: number,
    ego: EgoState,
    road: RoadState,
    trafficPool: TrackedTraffic[],
    diagnostics: Fsd4Diagnostics
  ): NavigationPlan {
    this.laneHoldTimer = Math.max(0, this.laneHoldTimer - dt);

    if (this.initializedForMap !== road.mapId) {
      this.initializedForMap = road.mapId;
      if (!road.isMotorway) {
        this.routeIdx = this.pickNearestArenaIdx(ego.x, ego.z);
      } else {
        this.currentLaneTargetX = clamp(ego.x, road.roadMinX + 0.8, road.roadMaxX - 0.8);
      }
    }

    const p = this.plan;
    p.laneChangeRequested = this.requestedLaneTargetX !== null;
    p.laneChangeDir = this.requestedLaneDir;
    p.intersectionCaution = 0;
    p.recommendedMaxSpeedFactor = 1.0;

    if (!road.isMotorway) {
      p.routeMode = 'arena-loop';
      const [gx, gz] = ARENA_ROUTE[this.routeIdx];
      if (Math.hypot(gx - ego.x, gz - ego.z) < 22) {
        this.routeIdx = (this.routeIdx + 1) % ARENA_ROUTE.length;
      }
      const [tx, tz] = ARENA_ROUTE[this.routeIdx];
      p.goalX = tx;
      p.goalZ = tz;
      p.targetLaneX = tx;
      p.routeIdx = this.routeIdx;
      p.laneReason = `Arena patrol wp ${this.routeIdx + 1}/${ARENA_ROUTE.length}`;
      return p;
    }

    // Motorway navigation with ramp merge / exit awareness
    const dirZ = road.headingSouth ? 1 : -1;
    p.goalZ = ego.z + dirZ * 60;
    p.routeIdx = 0;

    if (road.nearRampMerge) {
      p.routeMode = 'ramp-yield';
      p.intersectionCaution = road.activeRampKind === 'on' ? 0.55 : 0.30;
      p.recommendedMaxSpeedFactor = road.activeRampKind === 'on' ? 0.90 : 0.96;
    } else {
      p.routeMode = 'motorway-corridor';
    }

    const minX = road.roadMinX + 1.0;
    const maxX = road.roadMaxX - 1.0;

    // 1. Honor driver blinker lane change if clear
    if (this.requestedLaneTargetX !== null) {
      const desiredX = clamp(this.requestedLaneTargetX, minX, maxX);
      const blockedSide = this.isTargetXSideBlocked(ego, desiredX, trafficPool);
      if (!blockedSide) {
        this.currentLaneTargetX += (desiredX - this.currentLaneTargetX) * clamp(dt * 8, 0.08, 0.45);
        p.goalX = desiredX;
        p.targetLaneX = desiredX;
        p.laneReason = `Driver lane change ${this.requestedLaneDir || ''}`.trim();
        if (Math.abs(ego.x - desiredX) < 0.65) {
          this.requestedLaneTargetX = null;
          this.requestedLaneDir = null;
          this.laneChangeCompleted = true;
          p.laneChangeRequested = false;
          p.laneChangeDir = null;
          p.laneReason = 'Lane change complete';
        }
        return p;
      }
      // Hold current lane safely while adjacent car passes
      p.goalX = clamp(ego.x, minX, maxX);
      p.targetLaneX = p.goalX;
      p.laneReason = 'Waiting for safe gap to change lane';
      return p;
    }

    // 2. Continuous corridor scoring across carriageway with hysteresis
    const steps = 12;
    let bestX = clamp(this.currentLaneTargetX, minX, maxX);
    let bestCost = Infinity;
    let bestReason = 'Holding open corridor';

    for (let s = 0; s <= steps; s++) {
      const lx = minX + ((maxX - minX) * s) / steps;
      const holdWeight = this.laneHoldTimer > 0 ? 1.85 : 0.55;
      let cost = Math.abs(lx - ego.x) * 0.42 + Math.abs(lx - this.currentLaneTargetX) * holdWeight;

      // Gently nudge away from outer ramp merge lane when approaching an active on-ramp
      if (road.nearRampMerge && road.activeRampKind === 'on') {
        const mergeSideX = road.headingSouth ? -12.6 : 12.6;
        const distFromMerge = Math.abs(lx - mergeSideX);
        if (distFromMerge < 3.6) {
          cost += (3.6 - distFromMerge) * 6.5;
        }
      }

      for (let i = 0; i < trafficPool.length; i++) {
        const other = trafficPool[i];
        if (!other.active || !other.onSameRoadSide) continue;
        const dzAhead = (other.z - ego.z) * dirZ;
        if (dzAhead < -10 || dzAhead > 110) continue;
        const lat = Math.abs(other.x - lx);
        const roleMult = diagnostics.memory.roleCaution[other.aiRole] ?? 1.15;
        const safeLat = (ego.width + other.width) * 0.5 + 1.25;
        if (lat < safeLat) {
          const nearness = 1 - clamp(Math.max(0, dzAhead) / 110, 0, 1);
          const norm = (safeLat - lat) / safeLat;
          // Penalize slow or closing traffic even more
          const closingBoost = other.speed < ego.speed ? 1.25 : 0.9;
          cost += norm * norm * (38 + nearness * 96) * roleMult * closingBoost;
        }
      }

      cost += diagnostics.queryHazardRisk('motorway', lx, ego.z + dirZ * 30) * 28;

      if (cost < bestCost) {
        bestCost = cost;
        bestX = lx;
        if (Math.abs(lx - ego.x) > 2.4) {
          bestReason = road.nearRampMerge && road.activeRampKind === 'on'
            ? 'Yielding space for ramp merge'
            : 'Shifting to clearer corridor';
        }
      }
    }

    const blend = clamp(1 - Math.exp(-3.4 * dt), 0.04, 0.25);
    this.currentLaneTargetX += (bestX - this.currentLaneTargetX) * blend;
    if (Math.abs(bestX - ego.x) > 3.2) {
      this.laneHoldTimer = Math.max(this.laneHoldTimer, 0.55);
    }

    const finalX = clamp(this.currentLaneTargetX, minX, maxX);
    p.goalX = finalX;
    p.targetLaneX = finalX;
    p.laneReason = bestReason;
    return p;
  }

  private isTargetXSideBlocked(
    ego: EgoState,
    targetX: number,
    trafficPool: TrackedTraffic[]
  ): boolean {
    const dirSign = Math.sign(targetX - ego.x);
    if (dirSign === 0) return false;
    for (let i = 0; i < trafficPool.length; i++) {
      const o = trafficPool[i];
      if (!o.active || !o.onSameRoadSide) continue;
      const inTargetBand = Math.abs(o.x - targetX) < (ego.width + o.width) * 0.5 + 0.65;
      if (!inTargetBand) continue;
      const longGap = Math.abs(o.z - ego.z);
      const safeLong = (ego.length + o.length) * 0.5 + 2.2;
      if (longGap < safeLong) return true;
    }
    return false;
  }
}
