import * as THREE from 'three';
import { ProceduralTextures } from './textures';
import { DamageZones, VehicleSpec } from './types';

export interface CarVisual {
  root: THREE.Group;
  bodyGroup: THREE.Group; // tilts/rolls/pitches with chassis
  bodyMesh: THREE.Mesh;
  bodyBasePos: Float32Array;
  bodyDeform: Float32Array; // accumulated permanent plastic vertex displacement
  bodyElastic: Float32Array; // transient spring-damper ringing displacement
  bodyElasticVel: Float32Array; // transient spring-damper velocity
  bodyBaseColors: Float32Array;
  windshieldMesh: THREE.Mesh;
  rearWindowMesh: THREE.Mesh;
  sideWinMesh: THREE.Mesh;
  hoodMesh: THREE.Mesh;
  trunkMesh: THREE.Mesh;
  doorLMesh: THREE.Mesh;
  doorRMesh: THREE.Mesh;
  frontBumperMesh: THREE.Mesh;
  rearBumperMesh: THREE.Mesh;
  spoilerMesh: THREE.Mesh | null;
  engineBlockGroup: THREE.Group;
  steeringWheelMesh: THREE.Mesh;
  headlightMats: THREE.MeshStandardMaterial[];
  taillightMats: THREE.MeshStandardMaterial[];
  blinkerMats: THREE.MeshStandardMaterial[];
  headlightBeam: THREE.SpotLight;
  wheelGroups: THREE.Group[]; // steer + suspension mount (FL, FR, RL, RR)
  wheelSpinGroups: THREE.Group[]; // spinning tire+rim
  extraRearSpinGroups: THREE.Group[]; // semi tandem axle visual wheels
  wheelDetached: [boolean, boolean, boolean, boolean];
  shadowMesh: THREE.Mesh;
  fireLight: THREE.PointLight;
  beamLines: THREE.LineSegments;
  detachedFlags: {
    hood: boolean;
    trunk: boolean;
    doorL: boolean;
    doorR: boolean;
    frontBumper: boolean;
    rearBumper: boolean;
    spoiler: boolean;
    wheels: [boolean, boolean, boolean, boolean];
  };
  deformVertexImpact: (
    localPoint: THREE.Vector3,
    localDir: THREE.Vector3,
    strength: number,
    radius: number,
    zone: keyof DamageZones | null,
    localTangent?: THREE.Vector3,
    tangentStrength?: number
  ) => void;
  updateSoftBody: (dt: number) => void;
  getChassisFlexPct: () => number;
  scorchFront: (amount: number) => void;
  setBrakeLights: (braking: boolean, reversing: boolean) => void;
  setHazardLights: (on: boolean) => void;
  setNightLights: (isNight: boolean) => void;
  setShowBeams: (show: boolean) => void;
  resetVisual: () => void;
  dispose: () => void;
}

interface BeamEdge {
  vA: number;
  vB: number;
  restLen: number;
}

function findNearestVertexIndex(basePos: Float32Array, tx: number, ty: number, tz: number): number {
  let bestIdx = 0;
  let bestD = Infinity;
  const count = basePos.length / 3;
  for (let i = 0; i < count; i++) {
    const dx = basePos[i * 3] - tx;
    const dy = basePos[i * 3 + 1] - ty;
    const dz = basePos[i * 3 + 2] - tz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Generates a subdivided sculpted car body shell matching all 10 vehicle classes
 * whose vertices deform permanently + elastically into sharp crumple creases.
 */
function buildDeformableBodyGeometry(spec: VehicleSpec): {
  geo: THREE.BufferGeometry;
  basePos: Float32Array;
  baseColors: Float32Array;
} {
  const hw = spec.width * 0.5;
  const hl = spec.length * 0.5;
  const bottomY = -spec.cgHeight + spec.clearance;
  const beltY = spec.beltHeight;
  const roofY = spec.roofHeight;
  const bs = spec.bodyStyle;

  const isHeavyLong = bs === 'bus' || bs === 'semi';
  const segX = isHeavyLong ? 10 : 12;
  const segY = isHeavyLong ? 6 : 8;
  const segZ = bs === 'bus' ? 28 : 22;
  const geo = new THREE.BoxGeometry(spec.width, 1.0, spec.length, segX, segY, segZ);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const paintColor = new THREE.Color(spec.paintColor);
  const stripeColor = new THREE.Color(bs === 'muscle' ? 0x16181d : bs === 'rally' ? 0xe3b127 : 0xf4f6f8);

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    const yn = pos.getY(i) + 0.5; // 0 (bottom) .. 1 (top)
    let z = pos.getZ(i);

    const nx = x / hw;
    const nz = z / hl;

    // Profile height curve from front (-hl) to rear (+hl)
    let topY = beltY;
    if (bs === 'bus') {
      topY = roofY;
      if (nz < -0.94) {
        topY = roofY - ((-nz - 0.94) / 0.06) * 0.22;
      } else if (nz > 0.95) {
        topY = roofY - ((nz - 0.95) / 0.05) * 0.16;
      }
    } else if (bs === 'van') {
      if (z < spec.cabinStart) {
        const t = (z - -hl) / Math.max(0.1, spec.cabinStart - -hl);
        topY = beltY * 0.8 + t * (roofY - beltY * 0.8) * 0.22;
      } else {
        const cLen = spec.cabinEnd - spec.cabinStart;
        const t = (z - spec.cabinStart) / Math.max(0.1, cLen);
        if (t < 0.18) {
          const k = t / 0.18;
          topY = beltY * 0.98 + k * k * (3 - 2 * k) * (roofY - beltY * 0.98);
        } else {
          topY = roofY;
        }
      }
    } else if (bs === 'semi') {
      if (z < spec.cabinStart) {
        // Tall long flat-top tractor hood
        const t = (z - -hl) / Math.max(0.1, spec.cabinStart - -hl);
        topY = beltY * 0.92 + Math.pow(Math.max(0, Math.min(1, t)), 0.45) * 0.18;
      } else if (z <= spec.cabinEnd) {
        // High square sleeper cab
        const t = (z - spec.cabinStart) / Math.max(0.1, spec.cabinEnd - spec.cabinStart);
        if (t < 0.16) {
          const k = t / 0.16;
          topY = beltY + 0.16 + k * (roofY - (beltY + 0.16));
        } else {
          topY = roofY;
        }
      } else {
        // Low rear frame deck over dual axles
        topY = bottomY + 0.42;
      }
    } else if (z < spec.cabinStart) {
      // Hood sloping smoothly toward nose
      const t = (z - -hl) / Math.max(0.1, spec.cabinStart - -hl);
      const hoodCurve = Math.pow(Math.max(0, Math.min(1, t)), bs === 'muscle' ? 0.35 : 0.55);
      topY = bottomY + (beltY - bottomY) * 0.65 + hoodCurve * (beltY - (bottomY + (beltY - bottomY) * 0.65)) + 0.04;
      if (bs === 'coupe') {
        topY -= (1 - t) * 0.14;
      }
    } else if (z <= spec.cabinEnd) {
      const cLen = spec.cabinEnd - spec.cabinStart;
      const t = (z - spec.cabinStart) / Math.max(0.1, cLen);
      const frontSlopeEnd = bs === 'suv' || bs === 'hatch' ? 0.22 : 0.28;
      const rearSlopeStart = bs === 'truck' ? 0.88 : bs === 'hatch' || bs === 'suv' ? 0.86 : 0.72;
      if (t < frontSlopeEnd) {
        const k = t / frontSlopeEnd;
        const ease = k * k * (3 - 2 * k);
        topY = beltY + ease * (roofY - beltY);
      } else if (t > rearSlopeStart) {
        const k = (1 - t) / Math.max(0.01, 1 - rearSlopeStart);
        const ease = k * k * (3 - 2 * k);
        if (bs === 'truck') {
          topY = roofY - (1 - ease) * (roofY - beltY) * 0.15;
        } else if (bs === 'hatch' || bs === 'suv') {
          topY = beltY + ease * (roofY - beltY) * 0.92;
        } else {
          topY = beltY + ease * (roofY - beltY);
        }
      } else {
        topY = roofY;
      }
    } else {
      // Rear trunk deck or truck bed
      if (bs === 'truck') {
        topY = beltY + 0.02;
      } else {
        const t = (z - spec.cabinEnd) / Math.max(0.1, hl - spec.cabinEnd);
        topY = beltY - t * (bs === 'muscle' ? 0.03 : 0.07);
      }
    }

    // Subtle planform taper (wide, normal, planted stance!)
    let widthScale = 1.0;
    if (bs !== 'bus' && bs !== 'van' && bs !== 'semi') {
      if (nz < -0.78) {
        const k = (-nz - 0.78) / 0.22;
        widthScale *= 1 - k * k * 0.05;
      } else if (nz > 0.82) {
        const k = (nz - 0.82) / 0.18;
        widthScale *= 1 - k * k * 0.04;
      }
    } else if (bs === 'semi' && z < spec.cabinStart - 0.2) {
      // Slightly narrower tractor nose revealing front fenders
      widthScale *= 0.84;
    }

    // Gentle tumblehome above beltline (boxy vehicles stay vertical)
    const y = bottomY + yn * (topY - bottomY);
    if (y > beltY + 0.02 && bs !== 'bus' && bs !== 'van') {
      const gh = (y - beltY) / Math.max(0.1, roofY - beltY);
      const tumble = bs === 'truck' || bs === 'suv' || bs === 'semi' ? 0.05 : 0.095;
      widthScale *= 1 - gh * tumble;
    }

    if (yn < 0.22) {
      widthScale *= 0.98 + yn * 0.09;
    }

    // Carve wheel arch flares along sides
    const frontAxleZ = -spec.wheelBase * 0.5;
    const rearAxleZ = spec.wheelBase * 0.5;
    const distFA = Math.abs(z - frontAxleZ);
    const distRA = Math.abs(z - rearAxleZ);
    const archR = spec.wheelRadius + 0.12;
    let finalY = y;
    if (Math.abs(nx) > 0.8 && yn < 0.52) {
      const dArch = Math.min(distFA, distRA);
      if (dArch < archR) {
        const lift = Math.sqrt(Math.max(0, archR * archR - dArch * dArch)) * 0.65;
        if (y < bottomY + lift) {
          finalY = bottomY + lift;
          widthScale *= 1.04;
        }
      }
    }

    x = nx * hw * widthScale;
    if (bs !== 'bus' && bs !== 'semi') {
      z -= Math.pow(Math.abs(nx), 2.5) * (nz < -0.8 ? -0.10 : nz > 0.8 ? 0.08 : 0);
    }

    pos.setXYZ(i, x, finalY, z);

    // Base vertex paint + slight class livery (muscle stripes / bus white roof band)
    let r = paintColor.r;
    let g = paintColor.g;
    let b = paintColor.b;
    if (bs === 'muscle' && Math.abs(x) > 0.06 && Math.abs(x) < 0.30 && yn > 0.62) {
      r = stripeColor.r;
      g = stripeColor.g;
      b = stripeColor.b;
    } else if (bs === 'bus' && yn > 0.72) {
      r = 0.92;
      g = 0.93;
      b = 0.95;
    } else if (bs === 'rally' && Math.abs(nx) > 0.85 && yn < 0.35 && nz > -0.2 && nz < 0.6) {
      r = stripeColor.r;
      g = stripeColor.g;
      b = stripeColor.b;
    }
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  return {
    geo,
    basePos: new Float32Array(geo.attributes.position.array),
    baseColors: new Float32Array(colors),
  };
}

function buildWheelMesh(spec: VehicleSpec, textures: ProceduralTextures): {
  mount: THREE.Group;
  spin: THREE.Group;
  disposables: Array<{ dispose: () => void }>;
} {
  const disposables: Array<{ dispose: () => void }> = [];
  const mount = new THREE.Group();
  const spin = new THREE.Group();
  mount.add(spin);

  const tireGeo = new THREE.CylinderGeometry(spec.wheelRadius, spec.wheelRadius, spec.wheelWidth, 20);
  tireGeo.rotateZ(Math.PI / 2);
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x17191c,
    map: textures.tireTreadMap,
    roughness: 0.86,
    metalness: 0.08,
  });
  const tire = new THREE.Mesh(tireGeo, tireMat);
  tire.castShadow = true;
  tire.receiveShadow = true;
  spin.add(tire);
  disposables.push(tireGeo, tireMat);

  const rimColor = spec.bodyStyle === 'rally' ? 0xd4a124 : spec.bodyStyle === 'semi' ? 0xdbe2e8 : 0xb8bec6;
  const rimGeo = new THREE.CylinderGeometry(spec.wheelRadius * 0.62, spec.wheelRadius * 0.62, spec.wheelWidth + 0.02, 12);
  rimGeo.rotateZ(Math.PI / 2);
  const rimMat = new THREE.MeshStandardMaterial({
    color: rimColor,
    roughness: 0.24,
    metalness: 0.86,
  });
  const rim = new THREE.Mesh(rimGeo, rimMat);
  spin.add(rim);
  disposables.push(rimGeo, rimMat);

  const spokeGeo = new THREE.BoxGeometry(spec.wheelWidth + 0.036, spec.wheelRadius * 1.12, 0.06);
  const spokeMat = new THREE.MeshStandardMaterial({
    color: spec.bodyStyle === 'rally' ? 0xe8b930 : 0x3b414a,
    roughness: 0.35,
    metalness: 0.78,
  });
  for (let s = 0; s < 3; s++) {
    const spoke = new THREE.Mesh(spokeGeo, spokeMat);
    spoke.rotation.x = (s * Math.PI) / 3;
    spin.add(spoke);
  }
  disposables.push(spokeGeo, spokeMat);

  const brakeGeo = new THREE.CylinderGeometry(spec.wheelRadius * 0.44, spec.wheelRadius * 0.44, 0.05, 12);
  brakeGeo.rotateZ(Math.PI / 2);
  const brakeMat = new THREE.MeshStandardMaterial({ color: 0x626770, roughness: 0.4, metalness: 0.9 });
  const brake = new THREE.Mesh(brakeGeo, brakeMat);
  spin.add(brake);
  disposables.push(brakeGeo, brakeMat);

  return { mount, spin, disposables };
}

export function createCarVisual(
  spec: VehicleSpec,
  textures: ProceduralTextures,
  overrideColor?: number
): CarVisual {
  const effectiveSpec = overrideColor ? { ...spec, paintColor: overrideColor } : spec;
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  // 1. Deformable painted body shell
  const { geo: bodyGeo, basePos: bodyBasePos, baseColors: bodyBaseColors } = buildDeformableBodyGeometry(effectiveSpec);
  const bodyDeform = new Float32Array(bodyBasePos.length);
  const bodyElastic = new Float32Array(bodyBasePos.length);
  const bodyElasticVel = new Float32Array(bodyBasePos.length);
  let bodyNeedsElasticStep = false;
  let totalDeformEnergy = 0;
  track(bodyGeo);

  const bodyMat = track(
    new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      roughness: spec.bodyStyle === 'van' || spec.bodyStyle === 'bus' ? 0.36 : 0.24,
      metalness: spec.bodyStyle === 'van' ? 0.35 : 0.60,
      clearcoat: 1.0,
      clearcoatRoughness: 0.09,
    })
  );
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyGroup.add(bodyMesh);

  // Underbody dark steel floor pan
  const panGeo = track(new THREE.BoxGeometry(spec.width * 0.88, 0.08, spec.length * 0.90));
  const panMat = track(new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.82, metalness: 0.5 }));
  const panMesh = new THREE.Mesh(panGeo, panMat);
  panMesh.position.y = -spec.cgHeight + spec.clearance + 0.02;
  bodyGroup.add(panMesh);

  // Internal Engine Block & Radiator Core (exposed when hood pops up or rips off!)
  const engineBlockGroup = new THREE.Group();
  const engMat = track(new THREE.MeshStandardMaterial({ color: 0x3b4047, roughness: 0.62, metalness: 0.82 }));
  const radMat = track(new THREE.MeshStandardMaterial({ color: 0x22262b, roughness: 0.55, metalness: 0.65 }));
  const capMat = track(new THREE.MeshStandardMaterial({ color: 0xbe3429, roughness: 0.42, metalness: 0.45 }));
  const engBlock = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.42, 0.42, spec.hoodLength * 0.55)), engMat);
  engBlock.position.set(0, spec.beltHeight - 0.26, spec.cabinStart - spec.hoodLength * 0.46);
  const valveCover = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.28, 0.08, spec.hoodLength * 0.42)), capMat);
  valveCover.position.set(0, spec.beltHeight - 0.04, spec.cabinStart - spec.hoodLength * 0.46);
  const radiator = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.56, 0.38, 0.12)), radMat);
  radiator.position.set(0, spec.beltHeight - 0.26, -spec.length * 0.5 + 0.22);
  engineBlockGroup.add(engBlock, valveCover, radiator);
  bodyGroup.add(engineBlockGroup);

  // 2. Interior Dashboard & Steering Wheel (visible through glass & in Cockpit Camera!)
  const dashMat = track(new THREE.MeshStandardMaterial({ color: 0x1a1e24, roughness: 0.85 }));
  const dashMesh = new THREE.Mesh(
    track(new THREE.BoxGeometry(spec.width * 0.80, 0.26, 0.42)),
    dashMat
  );
  dashMesh.position.set(0, spec.beltHeight - 0.06, spec.cabinStart + 0.36);
  bodyGroup.add(dashMesh);
  const steerGeo = track(new THREE.TorusGeometry(0.16, 0.025, 8, 18));
  const steerMat = track(new THREE.MeshStandardMaterial({ color: 0x111317, roughness: 0.65 }));
  const steeringWheelMesh = new THREE.Mesh(steerGeo, steerMat);
  steeringWheelMesh.position.set(-spec.width * 0.22, spec.beltHeight + 0.05, spec.cabinStart + 0.58);
  steeringWheelMesh.rotation.x = 0.28;
  bodyGroup.add(steeringWheelMesh);

  // 3. Glass panes (windshield, rear, side strip)
  const glassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x1b2b3b,
      roughness: 0.06,
      metalness: 0.25,
      transparent: true,
      opacity: 0.72,
      clearcoat: 1.0,
    })
  );
  const crackedMat = track(
    new THREE.MeshPhysicalMaterial({
      map: textures.crackedGlassMap,
      color: 0xcbe0ee,
      roughness: 0.25,
      metalness: 0.15,
      transparent: true,
      opacity: 0.78,
      clearcoat: 0.6,
    })
  );

  const cLen = Math.max(0.6, spec.cabinEnd - spec.cabinStart);
  const wsH = spec.roofHeight - spec.beltHeight;
  const wsFrontDepth = spec.bodyStyle === 'bus' ? 0.15 : spec.bodyStyle === 'semi' ? 0.26 : cLen * 0.24;
  const wsGeo = track(new THREE.PlaneGeometry(spec.width * 0.88, Math.hypot(wsFrontDepth, wsH) * 0.94, 6, 4));
  const windshieldMesh = new THREE.Mesh(wsGeo, glassMat);
  const wsBasePos = new Float32Array(wsGeo.attributes.position.array);
  const wsDeform = new Float32Array(wsBasePos.length);
  const wsSlope = Math.atan2(wsH, wsFrontDepth);
  windshieldMesh.position.set(
    0,
    spec.beltHeight + wsH * 0.5,
    spec.cabinStart + (spec.bodyStyle === 'bus' ? -0.14 : wsFrontDepth * 0.5 - 0.05)
  );
  windshieldMesh.rotation.x = -(Math.PI * 0.5 - wsSlope);
  bodyGroup.add(windshieldMesh);

  const rwGeo = track(
    new THREE.PlaneGeometry(spec.width * 0.84, (spec.bodyStyle === 'truck' || spec.bodyStyle === 'semi' || spec.bodyStyle === 'bus' ? wsH : Math.hypot(cLen * 0.26, wsH)) * 0.90)
  );
  const rearWindowMesh = new THREE.Mesh(rwGeo, glassMat);
  if (spec.bodyStyle === 'truck' || spec.bodyStyle === 'semi' || spec.bodyStyle === 'bus') {
    rearWindowMesh.position.set(0, spec.beltHeight + wsH * 0.5, spec.cabinEnd + 0.02);
    rearWindowMesh.rotation.y = Math.PI;
  } else {
    rearWindowMesh.position.set(0, spec.beltHeight + wsH * 0.5, spec.cabinEnd - cLen * 0.12 + 0.04);
    rearWindowMesh.rotation.x = Math.PI * 0.5 - wsSlope;
    rearWindowMesh.rotation.y = Math.PI;
  }
  bodyGroup.add(rearWindowMesh);

  const swGeo = track(
    new THREE.BoxGeometry(
      spec.width * 0.96,
      wsH * (spec.bodyStyle === 'bus' ? 0.62 : 0.72),
      spec.bodyStyle === 'bus' ? cLen * 0.90 : cLen * 0.68,
      2,
      2,
      6
    )
  );
  const sideWinMesh = new THREE.Mesh(swGeo, glassMat);
  sideWinMesh.position.set(0, spec.beltHeight + wsH * 0.45, (spec.cabinStart + spec.cabinEnd) * 0.5);
  bodyGroup.add(sideWinMesh);
  const swBasePos = new Float32Array(swGeo.attributes.position.array);
  const swDeform = new Float32Array(swBasePos.length);

  // 4. Detachable Articulated Panels (Hood, Trunk, Doors L/R, Bumpers, Spoiler)
  const panelPaintMat = track(
    new THREE.MeshPhysicalMaterial({
      color: effectiveSpec.paintColor,
      roughness: 0.24,
      metalness: 0.60,
      clearcoat: 1.0,
      clearcoatRoughness: 0.09,
    })
  );
  const trimMat = track(
    new THREE.MeshStandardMaterial({
      color: effectiveSpec.accentColor,
      roughness: 0.54,
      metalness: 0.40,
    })
  );
  const chromeMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xd9e0e6,
      roughness: 0.14,
      metalness: 0.95,
    })
  );

  const hoodLen = Math.max(0.35, spec.hoodLength * 0.78);
  const hoodGeo = track(new THREE.BoxGeometry(spec.width * 0.88, 0.06, hoodLen));
  const hoodMesh = new THREE.Mesh(hoodGeo, panelPaintMat);
  const hoodRestZ = spec.cabinStart - spec.hoodLength * 0.42;
  hoodMesh.position.set(0, spec.beltHeight + 0.03, hoodRestZ);
  hoodMesh.castShadow = true;
  if (spec.bodyStyle === 'bus' || spec.bodyStyle === 'van') {
    hoodMesh.visible = spec.bodyStyle === 'van';
  }
  bodyGroup.add(hoodMesh);

  const trunkLen = Math.max(0.38, spec.length * 0.5 - spec.cabinEnd - 0.12);
  const trunkGeo = track(new THREE.BoxGeometry(spec.width * 0.86, 0.06, trunkLen));
  const trunkMesh = new THREE.Mesh(trunkGeo, panelPaintMat);
  const trunkRestZ = spec.cabinEnd + trunkLen * 0.5;
  trunkMesh.position.set(0, spec.beltHeight + 0.01, trunkRestZ);
  trunkMesh.castShadow = true;
  if (spec.bodyStyle === 'bus' || spec.bodyStyle === 'van' || spec.bodyStyle === 'semi') {
    trunkMesh.visible = false;
  }
  bodyGroup.add(trunkMesh);

  // Articulated Left & Right Doors (bend outward & detach cleanly on heavy T-bones!)
  const doorLen = Math.min(1.8, Math.max(1.05, cLen * 0.48));
  const doorH = Math.max(0.42, spec.beltHeight - (-spec.cgHeight + spec.clearance) - 0.08);
  const doorGeo = track(new THREE.BoxGeometry(0.08, doorH, doorLen));
  const doorRestY = spec.beltHeight - doorH * 0.5 - 0.02;
  const doorRestZ = spec.cabinStart + doorLen * 0.56;
  const doorLMesh = new THREE.Mesh(doorGeo, panelPaintMat);
  doorLMesh.position.set(-spec.width * 0.5 - 0.01, doorRestY, doorRestZ);
  doorLMesh.castShadow = true;
  const doorRMesh = new THREE.Mesh(doorGeo, panelPaintMat);
  doorRMesh.position.set(spec.width * 0.5 + 0.01, doorRestY, doorRestZ);
  doorRMesh.castShadow = true;
  bodyGroup.add(doorLMesh, doorRMesh);

  const fbGeo = track(new THREE.BoxGeometry(spec.width * 0.99, 0.28, 0.26));
  const frontBumperMesh = new THREE.Mesh(fbGeo, spec.bodyStyle === 'semi' ? chromeMat : trimMat);
  const fbRestY = -spec.cgHeight + spec.clearance + 0.14;
  frontBumperMesh.position.set(0, fbRestY, -spec.length * 0.5 - 0.02);
  frontBumperMesh.castShadow = true;
  bodyGroup.add(frontBumperMesh);

  const rbGeo = track(new THREE.BoxGeometry(spec.width * 0.99, 0.26, 0.24));
  const rearBumperMesh = new THREE.Mesh(rbGeo, trimMat);
  rearBumperMesh.position.set(0, fbRestY, spec.length * 0.5 + 0.02);
  rearBumperMesh.castShadow = true;
  bodyGroup.add(rearBumperMesh);

  // Front Grille
  const grilleGeo = track(
    new THREE.BoxGeometry(
      spec.width * (spec.bodyStyle === 'semi' ? 0.56 : 0.58),
      spec.bodyStyle === 'semi' ? 0.85 : 0.18,
      0.09
    )
  );
  const grille = new THREE.Mesh(grilleGeo, spec.bodyStyle === 'semi' ? chromeMat : trimMat);
  grille.position.set(0, spec.beltHeight - (spec.bodyStyle === 'semi' ? 0.36 : 0.24), -spec.length * 0.5 - 0.02);
  bodyGroup.add(grille);

  // 5. Class-Specific Visual Signatures!
  let spoilerMesh: THREE.Mesh | null = null;
  if (spec.bodyStyle === 'coupe' || spec.bodyStyle === 'rally') {
    const wingH = spec.bodyStyle === 'rally' ? 0.38 : 0.24;
    const spGeo = track(new THREE.BoxGeometry(spec.width * 0.92, 0.06, spec.bodyStyle === 'rally' ? 0.34 : 0.26));
    spoilerMesh = new THREE.Mesh(spGeo, spec.bodyStyle === 'rally' ? panelPaintMat : trimMat);
    spoilerMesh.position.set(0, spec.beltHeight + wingH, spec.length * 0.5 - 0.22);
    spoilerMesh.castShadow = true;
    const pylonGeo = track(new THREE.BoxGeometry(0.08, wingH, 0.16));
    const pL = new THREE.Mesh(pylonGeo, trimMat);
    pL.position.set(-spec.width * 0.30, -wingH * 0.5, 0);
    const pR = new THREE.Mesh(pylonGeo, trimMat);
    pR.position.set(spec.width * 0.30, -wingH * 0.5, 0);
    spoilerMesh.add(pL, pR);
    bodyGroup.add(spoilerMesh);
  }
  if (spec.bodyStyle === 'muscle') {
    // Raised cowl hood scoop / blower!
    const scoop = new THREE.Mesh(track(new THREE.BoxGeometry(0.56, 0.20, 0.72)), chromeMat);
    scoop.position.set(0, spec.beltHeight + 0.14, spec.cabinStart - spec.hoodLength * 0.48);
    bodyGroup.add(scoop);
  }
  if (spec.bodyStyle === 'rally') {
    // Roof air scoop
    const rScoop = new THREE.Mesh(track(new THREE.BoxGeometry(0.32, 0.12, 0.42)), trimMat);
    rScoop.position.set(0, spec.roofHeight + 0.06, spec.cabinStart + 0.46);
    bodyGroup.add(rScoop);
  }
  if (spec.bodyStyle === 'suv') {
    // Roof rack bars
    const railGeo = track(new THREE.BoxGeometry(0.08, 0.08, cLen * 0.72));
    for (const s of [-1, 1]) {
      const rail = new THREE.Mesh(railGeo, trimMat);
      rail.position.set(s * spec.width * 0.36, spec.roofHeight + 0.06, (spec.cabinStart + spec.cabinEnd) * 0.5);
      bodyGroup.add(rail);
    }
    // Front bullbar
    const bull = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.72, 0.46, 0.10)), trimMat);
    bull.position.set(0, spec.beltHeight - 0.18, -spec.length * 0.5 - 0.14);
    bodyGroup.add(bull);
  }
  if (spec.bodyStyle === 'semi') {
    // Twin tall chrome vertical exhaust stacks
    const stackGeo = track(new THREE.CylinderGeometry(0.09, 0.09, 2.55, 10));
    for (const s of [-1, 1]) {
      const stack = new THREE.Mesh(stackGeo, chromeMat);
      stack.position.set(s * spec.width * 0.46, spec.roofHeight - 0.9, spec.cabinEnd + 0.12);
      bodyGroup.add(stack);
    }
    // Sun visor
    const visor = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.94, 0.16, 0.24)), chromeMat);
    visor.position.set(0, spec.roofHeight - 0.10, spec.cabinStart - 0.02);
    bodyGroup.add(visor);
  }
  if (spec.bodyStyle === 'bus') {
    // Front amber LED destination board
    const signMat = track(new THREE.MeshBasicMaterial({ color: 0xf59e0b }));
    const sign = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.62, 0.22, 0.06)), signMat);
    sign.position.set(0, spec.roofHeight - 0.22, -spec.length * 0.5 - 0.02);
    bodyGroup.add(sign);
  }

  // Side Mirrors
  const mirGeo = track(new THREE.BoxGeometry(0.24, spec.bodyStyle === 'semi' || spec.bodyStyle === 'bus' ? 0.36 : 0.10, 0.12));
  const mL = new THREE.Mesh(mirGeo, spec.bodyStyle === 'semi' ? chromeMat : panelPaintMat);
  mL.position.set(-spec.width * 0.53, spec.beltHeight + 0.10, spec.cabinStart + 0.28);
  const mR = new THREE.Mesh(mirGeo, spec.bodyStyle === 'semi' ? chromeMat : panelPaintMat);
  mR.position.set(spec.width * 0.53, spec.beltHeight + 0.10, spec.cabinStart + 0.28);
  bodyGroup.add(mL, mR);

  // 6. Headlights, Taillights & Hazard Blinkers
  const headlightMats: THREE.MeshStandardMaterial[] = [];
  const taillightMats: THREE.MeshStandardMaterial[] = [];
  const blinkerMats: THREE.MeshStandardMaterial[] = [];
  const hlGeo = track(new THREE.BoxGeometry(0.42, 0.14, 0.09));
  const tlGeo = track(new THREE.BoxGeometry(0.46, 0.13, 0.09));
  const blGeo = track(new THREE.BoxGeometry(0.16, 0.10, 0.09));
  for (const side of [-1, 1]) {
    const hMat = track(
      new THREE.MeshStandardMaterial({
        color: 0xf4f8ff,
        emissive: 0xffe8c2,
        emissiveIntensity: 1.4,
        roughness: 0.1,
      })
    );
    headlightMats.push(hMat);
    const hl = new THREE.Mesh(hlGeo, hMat);
    hl.position.set(side * spec.width * 0.36, spec.beltHeight - 0.16, -spec.length * 0.5 + 0.03);
    bodyGroup.add(hl);

    const tMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x8f1010,
        emissive: 0xd91c1c,
        emissiveIntensity: 0.7,
        roughness: 0.18,
      })
    );
    taillightMats.push(tMat);
    const tl = new THREE.Mesh(tlGeo, tMat);
    tl.position.set(side * spec.width * 0.36, spec.beltHeight - 0.14, spec.length * 0.5 - 0.03);
    bodyGroup.add(tl);

    for (const end of [-1, 1]) {
      const bMat = track(
        new THREE.MeshStandardMaterial({
          color: 0x8a5205,
          emissive: 0xffa619,
          emissiveIntensity: 0,
          roughness: 0.25,
        })
      );
      blinkerMats.push(bMat);
      const bl = new THREE.Mesh(blGeo, bMat);
      bl.position.set(side * spec.width * 0.44, spec.beltHeight - 0.16, end * (spec.length * 0.5 - 0.03));
      bodyGroup.add(bl);
    }
  }

  // Headlight SpotLight beam for Night mode!
  const headlightBeam = new THREE.SpotLight(0xfff1d4, 0, 68, Math.PI * 0.24, 0.48, 1.3);
  headlightBeam.position.set(0, spec.beltHeight - 0.1, -spec.length * 0.48);
  headlightBeam.target.position.set(0, -1.2, -spec.length * 0.5 - 24);
  bodyGroup.add(headlightBeam, headlightBeam.target);

  // Dual Exhaust Tips
  const exGeo = track(new THREE.CylinderGeometry(0.055, 0.055, 0.22, 10));
  exGeo.rotateX(Math.PI / 2);
  const exMat = track(new THREE.MeshStandardMaterial({ color: 0x8d95a0, roughness: 0.25, metalness: 0.9 }));
  for (const side of [-1, 1]) {
    const ex = new THREE.Mesh(exGeo, exMat);
    ex.position.set(side * spec.width * 0.28, -spec.cgHeight + spec.clearance + 0.06, spec.length * 0.5 + 0.05);
    bodyGroup.add(ex);
  }

  // 7. Four Independent Wheels (FL, FR, RL, RR) + optional Semi Tandem Rear Axle
  const wheelGroups: THREE.Group[] = [];
  const wheelSpinGroups: THREE.Group[] = [];
  const extraRearSpinGroups: THREE.Group[] = [];
  const wheelOffsets: Array<[number, number]> = [
    [-spec.trackWidth * 0.5, -spec.wheelBase * 0.5],
    [spec.trackWidth * 0.5, -spec.wheelBase * 0.5],
    [-spec.trackWidth * 0.5, spec.wheelBase * 0.5],
    [spec.trackWidth * 0.5, spec.wheelBase * 0.5],
  ];
  for (const [wx, wz] of wheelOffsets) {
    const w = buildWheelMesh(spec, textures);
    w.mount.position.set(wx, -spec.cgHeight + spec.wheelRadius, wz);
    root.add(w.mount);
    wheelGroups.push(w.mount);
    wheelSpinGroups.push(w.spin);
    disposables.push(...w.disposables);
  }
  if (spec.dualRearAxle) {
    const tandemZ = spec.wheelBase * 0.5 + spec.wheelRadius * 2.28;
    for (const side of [-1, 1]) {
      const w = buildWheelMesh(spec, textures);
      w.mount.position.set(side * spec.trackWidth * 0.5, -spec.cgHeight + spec.wheelRadius, tandemZ);
      root.add(w.mount);
      extraRearSpinGroups.push(w.spin);
      disposables.push(...w.disposables);
    }
  }

  // 8. Real-Time Soft-Body Node-Beam Skeleton Wireframe Overlay (Green -> Yellow -> Red stress!)
  const hw = spec.width * 0.5;
  const hl = spec.length * 0.5;
  const botY = -spec.cgHeight + spec.clearance + 0.05;
  const stationsZ = [
    -hl * 0.96,
    -hl * 0.55,
    spec.cabinStart,
    (spec.cabinStart + spec.cabinEnd) * 0.5,
    spec.cabinEnd,
    hl * 0.96,
  ];
  const nodeGrid: number[][][] = []; // [zIdx][yIdx][xIdx] -> vertex index
  for (let zi = 0; zi < stationsZ.length; zi++) {
    const sz = stationsZ[zi];
    const inCabin = sz >= spec.cabinStart - 0.1 && sz <= spec.cabinEnd + 0.1;
    const ys = inCabin ? [botY, spec.beltHeight, spec.roofHeight] : [botY, spec.beltHeight];
    const yRows: number[][] = [];
    for (let yi = 0; yi < ys.length; yi++) {
      const sy = ys[yi];
      yRows.push([
        findNearestVertexIndex(bodyBasePos, -hw * 0.92, sy, sz),
        findNearestVertexIndex(bodyBasePos, 0, sy, sz),
        findNearestVertexIndex(bodyBasePos, hw * 0.92, sy, sz),
      ]);
    }
    nodeGrid.push(yRows);
  }
  const beams: BeamEdge[] = [];
  const addBeam = (a: number, b: number) => {
    if (a === b) return;
    const restLen = Math.hypot(
      bodyBasePos[a * 3] - bodyBasePos[b * 3],
      bodyBasePos[a * 3 + 1] - bodyBasePos[b * 3 + 1],
      bodyBasePos[a * 3 + 2] - bodyBasePos[b * 3 + 2]
    );
    if (restLen > 0.08) beams.push({ vA: a, vB: b, restLen });
  };
  for (let zi = 0; zi < nodeGrid.length; zi++) {
    const rows = nodeGrid[zi];
    for (let yi = 0; yi < rows.length; yi++) {
      // Cross beams along X
      addBeam(rows[yi][0], rows[yi][1]);
      addBeam(rows[yi][1], rows[yi][2]);
      // Vertical + diagonal brace beams
      if (yi + 1 < rows.length) {
        addBeam(rows[yi][0], rows[yi + 1][0]);
        addBeam(rows[yi][1], rows[yi + 1][1]);
        addBeam(rows[yi][2], rows[yi + 1][2]);
        addBeam(rows[yi][0], rows[yi + 1][1]);
        addBeam(rows[yi][2], rows[yi + 1][1]);
      }
    }
    // Longitudinal rails & cross-braces to next Z station
    if (zi + 1 < nodeGrid.length) {
      const nextRows = nodeGrid[zi + 1];
      const yMax = Math.min(rows.length, nextRows.length);
      for (let yi = 0; yi < yMax; yi++) {
        for (let xi = 0; xi < 3; xi++) {
          addBeam(rows[yi][xi], nextRows[yi][xi]);
        }
        addBeam(rows[yi][0], nextRows[yi][1]);
        addBeam(rows[yi][2], nextRows[yi][1]);
      }
      if (rows.length >= 2 && nextRows.length >= 2) {
        addBeam(rows[0][0], nextRows[1][0]);
        addBeam(rows[0][2], nextRows[1][2]);
      }
    }
  }
  const beamPosArr = new Float32Array(beams.length * 6);
  const beamColArr = new Float32Array(beams.length * 6);
  const beamGeo = track(new THREE.BufferGeometry());
  beamGeo.setAttribute('position', new THREE.BufferAttribute(beamPosArr, 3));
  beamGeo.setAttribute('color', new THREE.BufferAttribute(beamColArr, 3));
  const beamMat = track(
    new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    })
  );
  const beamLines = new THREE.LineSegments(beamGeo, beamMat);
  beamLines.visible = false;
  beamLines.renderOrder = 20;
  bodyGroup.add(beamLines);

  const stressOk = new THREE.Color(0x22c55e);
  const stressWarn = new THREE.Color(0xf59e0b);
  const stressCrit = new THREE.Color(0xef4444);
  const beamTmpColor = new THREE.Color();

  const updateBeamGeometry = () => {
    const pos = bodyGeo.attributes.position as THREE.BufferAttribute;
    const bp = beamGeo.attributes.position as THREE.BufferAttribute;
    const bc = beamGeo.attributes.color as THREE.BufferAttribute;
    for (let i = 0; i < beams.length; i++) {
      const b = beams[i];
      const ax = pos.getX(b.vA);
      const ay = pos.getY(b.vA);
      const az = pos.getZ(b.vA);
      const bx = pos.getX(b.vB);
      const by = pos.getY(b.vB);
      const bz = pos.getZ(b.vB);
      bp.setXYZ(i * 2, ax, ay, az);
      bp.setXYZ(i * 2 + 1, bx, by, bz);

      const curLen = Math.hypot(bx - ax, by - ay, bz - az);
      const strain = Math.abs(curLen - b.restLen) / b.restLen;
      const nodeDisp =
        Math.hypot(bodyDeform[b.vA * 3], bodyDeform[b.vA * 3 + 1], bodyDeform[b.vA * 3 + 2]) +
        Math.hypot(bodyDeform[b.vB * 3], bodyDeform[b.vB * 3 + 1], bodyDeform[b.vB * 3 + 2]);
      const stress = Math.min(1, strain * 5.2 + nodeDisp * 1.15);
      if (stress < 0.5) {
        beamTmpColor.copy(stressOk).lerp(stressWarn, stress * 2);
      } else {
        beamTmpColor.copy(stressWarn).lerp(stressCrit, (stress - 0.5) * 2);
      }
      bc.setXYZ(i * 2, beamTmpColor.r, beamTmpColor.g, beamTmpColor.b);
      bc.setXYZ(i * 2 + 1, beamTmpColor.r, beamTmpColor.g, beamTmpColor.b);
    }
    bp.needsUpdate = true;
    bc.needsUpdate = true;
  };
  updateBeamGeometry();

  // 9. Soft Contact Shadow Blob
  const shGeo = track(new THREE.PlaneGeometry(spec.width * 1.48, spec.length * 1.32));
  shGeo.rotateX(-Math.PI / 2);
  const shMat = track(
    new THREE.MeshBasicMaterial({
      map: textures.shadowBlobMap,
      transparent: true,
      depthWrite: false,
      opacity: 0.62,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    })
  );
  const shadowMesh = new THREE.Mesh(shGeo, shMat);
  shadowMesh.position.y = 0.04;
  root.add(shadowMesh);

  // Engine Fire Glow Light
  const fireLight = new THREE.PointLight(0xff6b1a, 0, 16, 2);
  fireLight.position.set(0, 0.55, -spec.length * 0.38);
  bodyGroup.add(fireLight);

  const detachedFlags = {
    hood: false,
    trunk: false,
    doorL: false,
    doorR: false,
    frontBumper: false,
    rearBumper: false,
    spoiler: false,
    wheels: [false, false, false, false] as [boolean, boolean, boolean, boolean],
  };

  const bareSteel = new THREE.Color(0x52575e);
  const scrapeDark = new THREE.Color(0x282b30);
  const tmpColor = new THREE.Color();

  const deformVertexImpact = (
    localPoint: THREE.Vector3,
    localDir: THREE.Vector3,
    strength: number,
    radius: number,
    zone: keyof DamageZones | null,
    localTangent?: THREE.Vector3,
    tangentStrength = 0
  ) => {
    const pos = bodyGeo.attributes.position as THREE.BufferAttribute;
    const col = bodyGeo.attributes.color as THREE.BufferAttribute;
    const maxDeform = spec.bodyStyle === 'bus' ? 1.4 : 0.92;
    let changed = false;

    const tx = localTangent ? localTangent.x : 0;
    const ty = localTangent ? localTangent.y : 0;
    const tz = localTangent ? localTangent.z : 0;

    const isFront = localPoint.z < -spec.length * 0.22;
    const isRear = localPoint.z > spec.length * 0.22;
    const isSide = Math.abs(localPoint.x) > spec.width * 0.28;

    for (let i = 0; i < pos.count; i++) {
      const bx = bodyBasePos[i * 3];
      const by = bodyBasePos[i * 3 + 1];
      const bz = bodyBasePos[i * 3 + 2];

      const dx = bx - localPoint.x;
      const dy = by - localPoint.y;
      const dz = bz - localPoint.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      const effRadius = radius * (tangentStrength > 0.05 ? 1.32 : 1.10);
      if (dSq > effRadius * effRadius) continue;

      changed = true;
      const d = Math.sqrt(dSq);
      const t = 1 - d / effRadius;
      const falloff = Math.pow(t, 1.32);

      const foldWave = Math.sin(bz * 7.8 + bx * 3.6 + localPoint.z * 5.2);
      const sharpNoise = Math.sin(i * 12.9898 + localPoint.z * 9.1) * 0.048;
      const crinkle = (sharpNoise + foldWave * 0.052) * falloff * Math.min(1.6, strength * 2.6);

      let deltaX = localDir.x * strength * falloff + tx * tangentStrength * falloff * 0.6 + crinkle;
      let deltaY = localDir.y * strength * falloff * 0.52 + ty * tangentStrength * falloff * 0.22 + Math.abs(crinkle) * 0.78;
      let deltaZ = localDir.z * strength * falloff + tz * tangentStrength * falloff * 0.6;

      if (isFront && bz < spec.cabinStart + 0.35) {
        if (by > spec.beltHeight - 0.16) {
          const buckleCenter = Math.max(0, 1 - Math.abs(bz - (spec.cabinStart - spec.hoodLength * 0.48)) / Math.max(0.2, spec.hoodLength * 0.58));
          deltaY += Math.abs(strength) * falloff * (0.36 + buckleCenter * 0.58);
        }
        if (Math.abs(bx) > spec.width * 0.28) {
          deltaX += Math.sign(bx) * Math.abs(localDir.z) * strength * falloff * 0.26;
        }
      }
      if (isRear && bz > spec.cabinEnd - 0.25) {
        if (by > spec.beltHeight - 0.14) {
          deltaY += Math.abs(strength) * falloff * 0.36;
        }
        if (Math.abs(bx) > spec.width * 0.28) {
          deltaX += Math.sign(bx) * Math.abs(localDir.z) * strength * falloff * 0.20;
        }
      }
      if (isSide && Math.abs(localDir.x) > 0.5 && by > spec.beltHeight - 0.05) {
        deltaY -= Math.abs(strength) * falloff * 0.18;
      }

      let ox = bodyDeform[i * 3] + deltaX;
      let oy = bodyDeform[i * 3 + 1] + deltaY;
      let oz = bodyDeform[i * 3 + 2] + deltaZ;
      const dLen = Math.hypot(ox, oy, oz);
      if (dLen > maxDeform) {
        const sc = maxDeform / dLen;
        ox *= sc;
        oy *= sc;
        oz *= sc;
      }

      const prevLen = Math.hypot(bodyDeform[i * 3], bodyDeform[i * 3 + 1], bodyDeform[i * 3 + 2]);
      totalDeformEnergy += Math.max(0, dLen - prevLen);

      bodyDeform[i * 3] = ox;
      bodyDeform[i * 3 + 1] = oy;
      bodyDeform[i * 3 + 2] = oz;

      bodyElasticVel[i * 3] += deltaX * 3.4;
      bodyElasticVel[i * 3 + 1] += deltaY * 3.4;
      bodyElasticVel[i * 3 + 2] += deltaZ * 3.4;
      bodyNeedsElasticStep = true;

      pos.setXYZ(
        i,
        bx + ox + bodyElastic[i * 3],
        by + oy + bodyElastic[i * 3 + 1],
        bz + oz + bodyElastic[i * 3 + 2]
      );

      const damageAmt = Math.min(1, dLen / 0.30);
      tmpColor.setRGB(bodyBaseColors[i * 3], bodyBaseColors[i * 3 + 1], bodyBaseColors[i * 3 + 2]);
      tmpColor.lerp(damageAmt > 0.52 ? scrapeDark : bareSteel, damageAmt * 0.88);
      col.setXYZ(i, tmpColor.r, tmpColor.g, tmpColor.b);
    }

    if (changed) {
      pos.needsUpdate = true;
      col.needsUpdate = true;
      bodyGeo.computeVertexNormals();
      updateBeamGeometry();
    }

    // Deform glass panes
    if (isSide || zone === 'roof' || zone === 'glass') {
      const swPos = swGeo.attributes.position as THREE.BufferAttribute;
      let swChanged = false;
      const cz = (spec.cabinStart + spec.cabinEnd) * 0.5;
      const cy = spec.beltHeight + wsH * 0.45;
      for (let i = 0; i < swPos.count; i++) {
        const vx = swBasePos[i * 3];
        const vy = swBasePos[i * 3 + 1] + cy;
        const vz = swBasePos[i * 3 + 2] + cz;
        const dist = Math.hypot(vx - localPoint.x, vy - localPoint.y, vz - localPoint.z);
        if (dist < radius * 1.15) {
          const f = Math.pow(1 - dist / (radius * 1.15), 1.4);
          swDeform[i * 3] = THREE.MathUtils.clamp(swDeform[i * 3] + localDir.x * strength * f * 0.65, -0.35, 0.35);
          swDeform[i * 3 + 1] = THREE.MathUtils.clamp(swDeform[i * 3 + 1] + localDir.y * strength * f * 0.4, -0.25, 0.25);
          swDeform[i * 3 + 2] = THREE.MathUtils.clamp(swDeform[i * 3 + 2] + localDir.z * strength * f * 0.4, -0.25, 0.25);
          swPos.setXYZ(i, swBasePos[i * 3] + swDeform[i * 3], swBasePos[i * 3 + 1] + swDeform[i * 3 + 1], swBasePos[i * 3 + 2] + swDeform[i * 3 + 2]);
          swChanged = true;
        }
      }
      if (swChanged) {
        swPos.needsUpdate = true;
        swGeo.computeVertexNormals();
      }
    }

    if (zone === 'glass' || zone === 'roof' || (zone === 'front' && strength > 0.16)) {
      windshieldMesh.material = crackedMat;
      rearWindowMesh.material = crackedMat;
      sideWinMesh.material = crackedMat;
      const wsPos = wsGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < wsPos.count; i++) {
        const bx = wsBasePos[i * 3];
        const by = wsBasePos[i * 3 + 1];
        const bend = Math.sin((bx / spec.width) * Math.PI * 2) * strength * 0.09 + Math.cos(by * 3.0) * strength * 0.06;
        wsDeform[i * 3 + 2] = THREE.MathUtils.clamp(wsDeform[i * 3 + 2] - Math.abs(bend) * 0.85, -0.24, 0.08);
        wsPos.setXYZ(i, bx, by, wsBasePos[i * 3 + 2] + wsDeform[i * 3 + 2]);
      }
      wsPos.needsUpdate = true;
      wsGeo.computeVertexNormals();
    }

    // Articulate doors outward / crumpled on side impacts!
    if (zone === 'left' && !detachedFlags.doorL) {
      doorLMesh.rotation.y = Math.max(-0.55, doorLMesh.rotation.y - strength * 0.65);
      doorLMesh.rotation.z = THREE.MathUtils.clamp(doorLMesh.rotation.z + (Math.random() - 0.5) * 0.14, -0.18, 0.18);
      doorLMesh.position.x = Math.min(-spec.width * 0.42, doorLMesh.position.x + strength * 0.16);
    }
    if (zone === 'right' && !detachedFlags.doorR) {
      doorRMesh.rotation.y = Math.min(0.55, doorRMesh.rotation.y + strength * 0.65);
      doorRMesh.rotation.z = THREE.MathUtils.clamp(doorRMesh.rotation.z + (Math.random() - 0.5) * 0.14, -0.18, 0.18);
      doorRMesh.position.x = Math.max(spec.width * 0.42, doorRMesh.position.x - strength * 0.16);
    }

    if (zone === 'front' && !detachedFlags.hood) {
      hoodMesh.rotation.x = Math.min(0.64, hoodMesh.rotation.x + strength * 0.46);
      hoodMesh.rotation.z = THREE.MathUtils.clamp(hoodMesh.rotation.z + (localPoint.x > 0 ? -1 : 1) * strength * 0.14, -0.22, 0.22);
      hoodMesh.position.y = Math.min(spec.beltHeight + 0.24, hoodMesh.position.y + strength * 0.08);
      hoodMesh.position.z = Math.min(spec.cabinStart - 0.08, hoodMesh.position.z + strength * 0.10);
      frontBumperMesh.rotation.z = THREE.MathUtils.clamp(frontBumperMesh.rotation.z + (Math.random() - 0.5) * 0.18, -0.28, 0.28);
      frontBumperMesh.rotation.y = THREE.MathUtils.clamp(frontBumperMesh.rotation.y + (localPoint.x > 0 ? -1 : 1) * strength * 0.22, -0.30, 0.30);
      frontBumperMesh.position.z += strength * 0.15;
    }
    if (zone === 'rear' && !detachedFlags.trunk) {
      trunkMesh.rotation.x = Math.max(-0.56, trunkMesh.rotation.x - strength * 0.40);
      rearBumperMesh.rotation.z = THREE.MathUtils.clamp(rearBumperMesh.rotation.z + (Math.random() - 0.5) * 0.16, -0.24, 0.24);
      rearBumperMesh.position.z -= strength * 0.14;
    }
  };

  const updateSoftBody = (dt: number) => {
    if (!bodyNeedsElasticStep) return;
    const pos = bodyGeo.attributes.position as THREE.BufferAttribute;
    const kSpring = 135;
    const kDamp = 9.5;
    let maxEnergy = 0;

    for (let i = 0; i < pos.count; i++) {
      const i3 = i * 3;
      let ex = bodyElastic[i3];
      let ey = bodyElastic[i3 + 1];
      let ez = bodyElastic[i3 + 2];
      let vx = bodyElasticVel[i3];
      let vy = bodyElasticVel[i3 + 1];
      let vz = bodyElasticVel[i3 + 2];

      if (Math.abs(ex) + Math.abs(ey) + Math.abs(ez) + Math.abs(vx) + Math.abs(vy) + Math.abs(vz) < 0.0008) {
        bodyElastic[i3] = 0;
        bodyElastic[i3 + 1] = 0;
        bodyElastic[i3 + 2] = 0;
        bodyElasticVel[i3] = 0;
        bodyElasticVel[i3 + 1] = 0;
        bodyElasticVel[i3 + 2] = 0;
        continue;
      }

      vx += (-kSpring * ex - kDamp * vx) * dt;
      vy += (-kSpring * ey - kDamp * vy) * dt;
      vz += (-kSpring * ez - kDamp * vz) * dt;

      ex = THREE.MathUtils.clamp(ex + vx * dt, -0.16, 0.16);
      ey = THREE.MathUtils.clamp(ey + vy * dt, -0.16, 0.16);
      ez = THREE.MathUtils.clamp(ez + vz * dt, -0.16, 0.16);

      bodyElastic[i3] = ex;
      bodyElastic[i3 + 1] = ey;
      bodyElastic[i3 + 2] = ez;
      bodyElasticVel[i3] = vx;
      bodyElasticVel[i3 + 1] = vy;
      bodyElasticVel[i3 + 2] = vz;

      const e = Math.abs(ex) + Math.abs(ey) + Math.abs(ez) + (Math.abs(vx) + Math.abs(vy) + Math.abs(vz)) * 0.05;
      if (e > maxEnergy) maxEnergy = e;

      pos.setXYZ(
        i,
        bodyBasePos[i3] + bodyDeform[i3] + ex,
        bodyBasePos[i3 + 1] + bodyDeform[i3 + 1] + ey,
        bodyBasePos[i3 + 2] + bodyDeform[i3 + 2] + ez
      );
    }

    pos.needsUpdate = true;
    bodyGeo.computeVertexNormals();
    if (beamLines.visible) updateBeamGeometry();
    if (maxEnergy < 0.0025) {
      bodyNeedsElasticStep = false;
    }
  };

  const getChassisFlexPct = () => {
    const count = bodyGeo.attributes.position.count;
    return Math.min(100, (totalDeformEnergy / Math.max(1, count * 0.12)) * 100);
  };

  const sootColor = new THREE.Color(0x141210);
  const scorchFront = (amount: number) => {
    const col = bodyGeo.attributes.color as THREE.BufferAttribute;
    let dirty = false;
    for (let i = 0; i < col.count; i++) {
      const bz = bodyBasePos[i * 3 + 2];
      if (bz < spec.cabinStart + 0.45) {
        const w = Math.min(1, Math.max(0, (spec.cabinStart + 0.45 - bz) / 1.4));
        tmpColor.setRGB(col.getX(i), col.getY(i), col.getZ(i));
        tmpColor.lerp(sootColor, w * amount);
        col.setXYZ(i, tmpColor.r, tmpColor.g, tmpColor.b);
        dirty = true;
      }
    }
    if (dirty) col.needsUpdate = true;
  };

  const setBrakeLights = (braking: boolean, reversing: boolean) => {
    for (const m of taillightMats) {
      if (reversing) {
        m.emissive.setHex(0xedf4ff);
        m.emissiveIntensity = 1.6;
      } else if (braking) {
        m.emissive.setHex(0xff2222);
        m.emissiveIntensity = 2.6;
      } else {
        m.emissive.setHex(0xc91a1a);
        m.emissiveIntensity = 0.6;
      }
    }
  };

  const setHazardLights = (on: boolean) => {
    for (const m of blinkerMats) {
      m.emissiveIntensity = on ? 3.2 : 0;
    }
  };

  const setNightLights = (isNight: boolean) => {
    headlightBeam.intensity = isNight ? 18 : 0;
    headlightMats.forEach((m) => (m.emissiveIntensity = isNight ? 3.8 : 1.4));
  };

  const setShowBeams = (show: boolean) => {
    beamLines.visible = show;
    if (show) updateBeamGeometry();
  };

  const resetVisual = () => {
    bodyDeform.fill(0);
    bodyElastic.fill(0);
    bodyElasticVel.fill(0);
    bodyNeedsElasticStep = false;
    totalDeformEnergy = 0;
    const pos = bodyGeo.attributes.position as THREE.BufferAttribute;
    const col = bodyGeo.attributes.color as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      pos.setXYZ(i, bodyBasePos[i * 3], bodyBasePos[i * 3 + 1], bodyBasePos[i * 3 + 2]);
      col.setXYZ(i, bodyBaseColors[i * 3], bodyBaseColors[i * 3 + 1], bodyBaseColors[i * 3 + 2]);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    bodyGeo.computeVertexNormals();
    updateBeamGeometry();

    swDeform.fill(0);
    const swPos = swGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < swPos.count; i++) {
      swPos.setXYZ(i, swBasePos[i * 3], swBasePos[i * 3 + 1], swBasePos[i * 3 + 2]);
    }
    swPos.needsUpdate = true;
    swGeo.computeVertexNormals();

    wsDeform.fill(0);
    const wsPos = wsGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < wsPos.count; i++) {
      wsPos.setXYZ(i, wsBasePos[i * 3], wsBasePos[i * 3 + 1], wsBasePos[i * 3 + 2]);
    }
    wsPos.needsUpdate = true;
    wsGeo.computeVertexNormals();

    windshieldMesh.material = glassMat;
    rearWindowMesh.material = glassMat;
    sideWinMesh.material = glassMat;
    hoodMesh.visible = spec.bodyStyle !== 'bus';
    hoodMesh.rotation.set(0, 0, 0);
    hoodMesh.position.set(0, spec.beltHeight + 0.03, hoodRestZ);
    trunkMesh.visible = spec.bodyStyle !== 'bus' && spec.bodyStyle !== 'van' && spec.bodyStyle !== 'semi';
    trunkMesh.rotation.set(0, 0, 0);
    trunkMesh.position.set(0, spec.beltHeight + 0.01, trunkRestZ);
    doorLMesh.visible = true;
    doorLMesh.rotation.set(0, 0, 0);
    doorLMesh.position.set(-spec.width * 0.5 - 0.01, doorRestY, doorRestZ);
    doorRMesh.visible = true;
    doorRMesh.rotation.set(0, 0, 0);
    doorRMesh.position.set(spec.width * 0.5 + 0.01, doorRestY, doorRestZ);
    frontBumperMesh.visible = true;
    frontBumperMesh.rotation.set(0, 0, 0);
    frontBumperMesh.position.set(0, fbRestY, -spec.length * 0.5 - 0.02);
    rearBumperMesh.visible = true;
    rearBumperMesh.rotation.set(0, 0, 0);
    rearBumperMesh.position.set(0, fbRestY, spec.length * 0.5 + 0.02);
    if (spoilerMesh) spoilerMesh.visible = true;
    wheelGroups.forEach((wg) => {
      wg.visible = true;
      wg.rotation.set(0, 0, 0);
    });
    headlightMats.forEach((m) => (m.emissiveIntensity = 1.4));
    fireLight.intensity = 0;
    detachedFlags.hood = false;
    detachedFlags.trunk = false;
    detachedFlags.doorL = false;
    detachedFlags.doorR = false;
    detachedFlags.frontBumper = false;
    detachedFlags.rearBumper = false;
    detachedFlags.spoiler = false;
    detachedFlags.wheels = [false, false, false, false];
  };

  return {
    root,
    bodyGroup,
    bodyMesh,
    bodyBasePos,
    bodyDeform,
    bodyElastic,
    bodyElasticVel,
    bodyBaseColors,
    windshieldMesh,
    rearWindowMesh,
    sideWinMesh,
    hoodMesh,
    trunkMesh,
    doorLMesh,
    doorRMesh,
    frontBumperMesh,
    rearBumperMesh,
    spoilerMesh,
    engineBlockGroup,
    steeringWheelMesh,
    headlightMats,
    taillightMats,
    blinkerMats,
    headlightBeam,
    wheelGroups,
    wheelSpinGroups,
    extraRearSpinGroups,
    wheelDetached: [false, false, false, false],
    shadowMesh,
    fireLight,
    beamLines,
    detachedFlags,
    deformVertexImpact,
    updateSoftBody,
    getChassisFlexPct,
    scorchFront,
    setBrakeLights,
    setHazardLights,
    setNightLights,
    setShowBeams,
    resetVisual,
    dispose() {
      disposables.forEach((d) => d.dispose());
    },
  };
}
