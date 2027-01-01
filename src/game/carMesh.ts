import * as THREE from 'three';
import { ProceduralTextures } from './textures';
import { DamageZones, VehicleSpec } from './types';
import { hasRealCarModel, loadCarModel, LoadedCarModel } from './modelLoader';

export interface CarVisual {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  bodyMesh: THREE.Mesh;
  bodyBasePos: Float32Array;
  bodyDeform: Float32Array;
  bodyElastic: Float32Array;
  bodyElasticVel: Float32Array;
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
  wheelGroups: THREE.Group[];
  wheelSpinGroups: THREE.Group[];
  extraRearSpinGroups: THREE.Group[];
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
  setTurnSignals: (leftOn: boolean, rightOn: boolean) => void;
  setNightLights: (isNight: boolean) => void;
  setShowBeams: (show: boolean) => void;
  syncFromPhysics?: (
    wheelComp: number[],
    steerAngle: number,
    wheelSpin: number,
    wheelToeBend: number[],
    wheelCamberBend: number[],
    detached: boolean[]
  ) => void;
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
 * Generates a high-resolution sculpted, rounded-edge deformable body shell
 * modeled after real iconic cars with fender flares, haunches, tumblehome,
 * hood slope, and carved wheel arches.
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
  const segX = isHeavyLong ? 12 : 16;
  const segY = isHeavyLong ? 8 : 10;
  const segZ = bs === 'bus' ? 32 : 28;
  const geo = new THREE.BoxGeometry(spec.width, 1.0, spec.length, segX, segY, segZ);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const paintColor = new THREE.Color(spec.paintColor);
  const stripeColor = new THREE.Color(
    bs === 'muscle' ? 0xf2f5f9 : bs === 'rally' ? 0xe3b127 : bs === 'bus' ? 0xf0f2f5 : 0x16181d
  );
  const carbonColor = new THREE.Color(0x1b1f25);

  const frontAxleZ = -spec.wheelBase * 0.5;
  const rearAxleZ = spec.wheelBase * 0.5;
  const archR = spec.wheelRadius + 0.10;

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    const yn = pos.getY(i) + 0.5; // 0 (bottom) .. 1 (top)
    let z = pos.getZ(i);

    const nx = x / hw; // -1 .. 1
    const absNx = Math.abs(nx);
    const nz = z / hl; // -1 (front) .. 1 (rear)

    // 1. Class-specific side profile top curve
    let topY = beltY;
    if (bs === 'bus') {
      topY = roofY;
      if (nz < -0.92) {
        const k = (-nz - 0.92) / 0.08;
        topY = roofY - k * k * 0.24;
      } else if (nz > 0.93) {
        const k = (nz - 0.93) / 0.07;
        topY = roofY - k * k * 0.16;
      }
    } else if (bs === 'van') {
      if (z < spec.cabinStart) {
        const t = Math.max(0, Math.min(1, (z - -hl) / Math.max(0.1, spec.cabinStart - -hl)));
        topY = bottomY + (beltY - bottomY) * 0.68 + Math.pow(t, 0.52) * (beltY - (bottomY + (beltY - bottomY) * 0.68));
      } else {
        const cLen = spec.cabinEnd - spec.cabinStart;
        const t = (z - spec.cabinStart) / Math.max(0.1, cLen);
        if (t < 0.22) {
          const k = t / 0.22;
          const ease = k * k * (3 - 2 * k);
          topY = beltY + ease * (roofY - beltY);
        } else {
          topY = roofY - (t > 0.92 ? ((t - 0.92) / 0.08) * 0.08 : 0);
        }
      }
    } else if (bs === 'semi') {
      if (z < spec.cabinStart) {
        // Classic Peterbilt 389 long flat-top hood
        const t = Math.max(0, Math.min(1, (z - -hl) / Math.max(0.1, spec.cabinStart - -hl)));
        topY = beltY * 0.94 + Math.pow(t, 0.35) * 0.12;
      } else if (z <= spec.cabinEnd) {
        // Upright sleeper cab
        const t = (z - spec.cabinStart) / Math.max(0.1, spec.cabinEnd - spec.cabinStart);
        if (t < 0.14) {
          const k = t / 0.14;
          topY = beltY + 0.10 + k * (roofY - (beltY + 0.10));
        } else {
          topY = roofY;
        }
      } else {
        // Low tandem rear chassis deck
        topY = bottomY + 0.40;
      }
    } else if (z < spec.cabinStart) {
      // Sculpted nose & hood curve per real car
      const t = Math.max(0, Math.min(1, (z - -hl) / Math.max(0.1, spec.cabinStart - -hl)));
      if (bs === 'coupe') {
        // Porsche 911 low sloped trunk hood + pronounced front fender humps!
        const noseH = bottomY + (beltY - bottomY) * 0.50;
        topY = noseH + Math.pow(t, 0.72) * (beltY - noseH);
        const fenderRidge = Math.exp(-Math.pow((absNx - 0.72) / 0.24, 2)) * 0.11 * Math.sin(t * Math.PI * 0.92);
        topY += fenderRidge;
      } else if (bs === 'muscle') {
        // Mustang GT500 long bold flat hood with central power dome
        const noseH = bottomY + (beltY - bottomY) * 0.72;
        topY = noseH + Math.pow(t, 0.32) * (beltY - noseH) + 0.03;
        const dome = absNx < 0.36 ? Math.cos((absNx / 0.36) * Math.PI * 0.5) * 0.055 : 0;
        topY += dome;
      } else if (bs === 'suv') {
        // AMG G 63 boxy upright flat hood
        const noseH = beltY - 0.08;
        topY = noseH + Math.pow(t, 0.4) * 0.10;
      } else if (bs === 'truck') {
        // Ford F-150 Raptor tall bold flat hood
        const noseH = beltY - 0.06;
        topY = noseH + Math.pow(t, 0.32) * 0.10;
        if (absNx < 0.32) topY += 0.04;
      } else {
        // Golf GTI / BMW M3 / WRX STI crisp European hood rake
        const noseH = bottomY + (beltY - bottomY) * 0.62;
        topY = noseH + Math.pow(t, 0.52) * (beltY - noseH) + 0.025;
      }
    } else if (z <= spec.cabinEnd) {
      const cLen = spec.cabinEnd - spec.cabinStart;
      const t = (z - spec.cabinStart) / Math.max(0.1, cLen);
      const frontEnd =
        bs === 'coupe' ? 0.32 : bs === 'suv' || bs === 'truck' ? 0.18 : bs === 'hatch' ? 0.24 : 0.27;
      const rearStart =
        bs === 'coupe'
          ? 0.52 // iconic 911 continuous fastback slope!
          : bs === 'muscle'
            ? 0.60
            : bs === 'truck'
              ? 0.88
              : bs === 'hatch' || bs === 'suv'
                ? 0.87
                : 0.72;
      if (t < frontEnd) {
        const k = t / frontEnd;
        const ease = k * k * (3 - 2 * k);
        topY = beltY + ease * (roofY - beltY);
      } else if (t > rearStart) {
        const k = (1 - t) / Math.max(0.01, 1 - rearStart);
        const ease = bs === 'coupe' ? Math.pow(Math.max(0, k), 0.78) : k * k * (3 - 2 * k);
        if (bs === 'truck') {
          topY = roofY - (1 - ease) * (roofY - beltY) * 0.08;
        } else if (bs === 'suv') {
          topY = beltY + ease * (roofY - beltY) * 0.98;
        } else if (bs === 'hatch') {
          topY = beltY + ease * (roofY - beltY) * 0.90;
        } else {
          topY = beltY + ease * (roofY - beltY);
        }
      } else {
        // Gentle crowned roof arch
        const crown = Math.sin(((t - frontEnd) / Math.max(0.05, rearStart - frontEnd)) * Math.PI) * (bs === 'suv' ? 0.01 : 0.032);
        topY = roofY + crown;
      }
    } else {
      // Rear deck / trunk / truck bed
      if (bs === 'truck') {
        // Recessed open pickup bed floor with raised side walls!
        topY = absNx > 0.78 ? beltY + 0.02 : bottomY + 0.36;
      } else if (bs === 'coupe') {
        const t = (z - spec.cabinEnd) / Math.max(0.1, hl - spec.cabinEnd);
        topY = beltY + 0.04 - t * 0.14;
      } else {
        const t = (z - spec.cabinEnd) / Math.max(0.1, hl - spec.cabinEnd);
        topY = beltY - t * (bs === 'muscle' ? 0.02 : 0.06);
      }
    }

    // 2. Sculpted Planform Width (real car hips, flares, taper)
    let widthScale = 1.0;
    if (bs === 'semi') {
      if (z < spec.cabinStart - 0.15) {
        // Narrow classic tractor nose with exposed front fenders!
        widthScale *= yn < 0.48 && Math.abs(z - frontAxleZ) < archR * 1.4 ? 0.96 : 0.62;
      } else if (z > spec.cabinEnd + 0.12) {
        widthScale *= 0.48; // narrow ladder frame behind sleeper
      }
    } else if (bs !== 'bus' && bs !== 'van') {
      // Taper front and rear bumper corners smoothly
      if (nz < -0.76) {
        const k = (-nz - 0.76) / 0.24;
        widthScale *= 1 - k * k * (bs === 'coupe' ? 0.12 : bs === 'suv' ? 0.03 : 0.09);
      } else if (nz > 0.78) {
        const k = (nz - 0.78) / 0.22;
        widthScale *= 1 - k * k * (bs === 'suv' ? 0.03 : 0.08);
      }
      // Muscular fender flares around front & rear axles
      const dFA = Math.abs(z - frontAxleZ);
      const dRA = Math.abs(z - rearAxleZ);
      const flareAmt =
        bs === 'coupe' ? 0.075 : bs === 'truck' ? 0.085 : bs === 'muscle' || bs === 'sedan' || bs === 'rally' ? 0.055 : 0.03;
      if (dFA < archR * 1.35 && yn < 0.65) {
        widthScale += flareAmt * 0.75 * Math.cos((dFA / (archR * 1.35)) * Math.PI * 0.5);
      }
      if (dRA < archR * 1.45 && yn < 0.72) {
        widthScale += flareAmt * (bs === 'coupe' ? 1.35 : 1.0) * Math.cos((dRA / (archR * 1.45)) * Math.PI * 0.5);
      }
    } else if (bs === 'bus') {
      if (nz < -0.94) widthScale *= 1 - ((-nz - 0.94) / 0.06) * 0.04;
      if (nz > 0.94) widthScale *= 1 - ((nz - 0.94) / 0.06) * 0.03;
    }

    // 3. Smooth vertical body contour + rounded roof tumblehome
    let y = bottomY + yn * (topY - bottomY);
    if (bs !== 'bus' && bs !== 'van' && bs !== 'semi') {
      // Lower rocker pinch for planted stance
      if (yn < 0.22) {
        widthScale *= 0.95 + yn * 0.22;
      }
      // Gentle door shoulder bulge around mid-height
      if (yn >= 0.22 && yn <= 0.62) {
        widthScale *= 1.0 + Math.sin(((yn - 0.22) / 0.40) * Math.PI) * (bs === 'suv' ? 0.01 : 0.028);
      }
      // Greenhouse tumblehome above beltline
      if (y > beltY + 0.02) {
        const gh = Math.max(0, Math.min(1, (y - beltY) / Math.max(0.1, roofY - beltY)));
        const tumble = bs === 'coupe' ? 0.175 : bs === 'suv' ? 0.055 : bs === 'truck' ? 0.08 : 0.125;
        widthScale *= 1 - Math.pow(gh, 1.15) * tumble;
      }
      // Round top roof rails slightly inward on outermost edge vertices
      if (yn > 0.92 && absNx > 0.72) {
        const k = (absNx - 0.72) / 0.28;
        y -= k * k * (bs === 'suv' ? 0.02 : 0.048);
      }
      // Slight crowned hood/roof curvature across width
      if (yn > 0.85) {
        y += (1 - nx * nx) * 0.025;
      }
    } else if (bs === 'van') {
      if (y > beltY + 0.05) {
        const gh = (y - beltY) / Math.max(0.1, roofY - beltY);
        widthScale *= 1 - gh * 0.075;
      }
      if (yn > 0.9 && absNx > 0.75) {
        y -= Math.pow((absNx - 0.75) / 0.25, 2) * 0.06;
      }
    } else if (bs === 'bus' && yn > 0.9 && absNx > 0.8) {
      y -= Math.pow((absNx - 0.8) / 0.2, 2) * 0.06;
    }

    // 4. Carve clean wheel arch cutouts so tires sit realistically inside wells
    const distFA = Math.abs(z - frontAxleZ);
    const distRA = Math.abs(z - rearAxleZ);
    const tandemZ = rearAxleZ + spec.wheelRadius * 2.28;
    const distTA = spec.dualRearAxle ? Math.abs(z - tandemZ) : 999;
    if (absNx > 0.72 && yn < 0.56 && !(bs === 'semi' && z < spec.cabinStart)) {
      const dArch = Math.min(distFA, distRA, distTA);
      if (dArch < archR) {
        const archLift = Math.sqrt(Math.max(0, archR * archR - dArch * dArch)) * 0.82;
        const targetArchY = bottomY + archLift;
        if (y < targetArchY) {
          y = targetArchY;
          widthScale *= 1.02;
        }
      }
    }

    // 5. Wrap front & rear bumper planform curve
    x = nx * hw * widthScale;
    if (bs !== 'bus' && bs !== 'semi' && bs !== 'suv') {
      const bow = bs === 'coupe' ? 0.16 : 0.10;
      if (nz < -0.78) {
        const k = (-nz - 0.78) / 0.22;
        z += nx * nx * bow * k;
      } else if (nz > 0.80) {
        const k = (nz - 0.80) / 0.20;
        z -= nx * nx * (bow * 0.75) * k;
      }
    }

    pos.setXYZ(i, x, y, z);

    // 6. Authentic Vertex Paint & Factory Livery
    let r = paintColor.r;
    let g = paintColor.g;
    let b = paintColor.b;
    if (bs === 'muscle' && absNx > 0.03 && absNx < 0.19 && yn > 0.65) {
      // Classic Shelby GT500 dual over-the-top stripes
      r = stripeColor.r;
      g = stripeColor.g;
      b = stripeColor.b;
    } else if (bs === 'sedan' && z >= spec.cabinStart + 0.3 && z <= spec.cabinEnd - 0.25 && yn > 0.94) {
      // BMW M3 Carbon Fiber Roof
      r = carbonColor.r;
      g = carbonColor.g;
      b = carbonColor.b;
    } else if (bs === 'bus' && yn > 0.68) {
      // Volvo 7900 clean white upper band
      r = 0.93;
      g = 0.94;
      b = 0.96;
    } else if (bs === 'rally' && absNx > 0.82 && yn < 0.24) {
      // Subtle lower rally rocker accent
      r = stripeColor.r;
      g = stripeColor.g;
      b = stripeColor.b;
    } else if (bs === 'truck' && z > spec.cabinEnd + 0.08 && absNx < 0.76 && yn > 0.45) {
      // Dark spray-in bedliner inside Raptor pickup bed
      r = 0.10;
      g = 0.11;
      b = 0.13;
    } else if (bs === 'suv' && yn < 0.18) {
      // Lower brushed skid/cladding accent
      r = Math.max(0.06, r * 0.6);
      g = Math.max(0.06, g * 0.6);
      b = Math.max(0.06, b * 0.6);
    }

    // Darken lower sills slightly for realistic self-AO grounding!
    if (yn < 0.14) {
      r *= 0.68;
      g *= 0.68;
      b *= 0.68;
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

/**
 * Builds a realistic multi-part wheel assembly with rounded LatheGeometry tire,
 * deep-dish alloy barrel, per-car spoke style, cross-drilled rotor, and static painted caliper.
 */
function buildWheelMesh(spec: VehicleSpec, textures: ProceduralTextures, side: number): {
  mount: THREE.Group;
  spin: THREE.Group;
  disposables: Array<{ dispose: () => void }>;
} {
  const disposables: Array<{ dispose: () => void }> = [];
  const mount = new THREE.Group();
  const spin = new THREE.Group();
  mount.add(spin);

  const R = spec.wheelRadius;
  const W = spec.wheelWidth;
  const hw = W * 0.5;
  const rimR = R * (spec.bodyStyle === 'coupe' || spec.bodyStyle === 'sedan' || spec.bodyStyle === 'muscle' ? 0.68 : spec.bodyStyle === 'truck' ? 0.54 : 0.62);

  // 1. Toroidal sculpted rubber tire (curved sidewalls & tread shoulders!)
  const profile = [
    new THREE.Vector2(rimR, -hw * 0.92),
    new THREE.Vector2(rimR + (R - rimR) * 0.35, -hw),
    new THREE.Vector2(R * 0.96, -hw * 0.94),
    new THREE.Vector2(R, -hw * 0.80),
    new THREE.Vector2(R, hw * 0.80),
    new THREE.Vector2(R * 0.96, hw * 0.94),
    new THREE.Vector2(rimR + (R - rimR) * 0.35, hw),
    new THREE.Vector2(rimR, hw * 0.92),
  ];
  const tireGeo = new THREE.LatheGeometry(profile, 28);
  tireGeo.rotateZ(Math.PI / 2);
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x1a1c20,
    map: textures.tireTreadMap,
    bumpMap: textures.tireTreadBump,
    bumpScale: 0.015,
    roughness: 0.86,
    metalness: 0.06,
  });
  const tire = new THREE.Mesh(tireGeo, tireMat);
  tire.castShadow = true;
  tire.receiveShadow = true;
  spin.add(tire);
  disposables.push(tireGeo, tireMat);

  // Subtle sidewall rings for realism
  const sideGeo = new THREE.RingGeometry(rimR * 1.01, R * 0.94, 28);
  const sideMat = new THREE.MeshStandardMaterial({
    map: textures.tireSidewallMap,
    roughness: 0.82,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  for (const s of [-1, 1]) {
    const sw = new THREE.Mesh(sideGeo, sideMat);
    sw.rotation.y = s > 0 ? Math.PI / 2 : -Math.PI / 2;
    sw.position.x = s * (hw * 0.97);
    spin.add(sw);
  }
  disposables.push(sideGeo, sideMat);

  // 2. Rim Outer Barrel (open hollow look)
  const rimColor =
    spec.bodyStyle === 'rally'
      ? 0xd6a62b // Gold BBS WRX STI
      : spec.bodyStyle === 'semi'
        ? 0xe2e8f0 // Polished Alcoa Chrome
        : spec.bodyStyle === 'coupe'
          ? 0xa49b8d // Satin Neodyme GT3
          : spec.bodyStyle === 'suv' || spec.bodyStyle === 'truck'
            ? 0x262b33 // Matte Black Forged
            : 0xc8cfd8; // Machined Alloy
  const rimMat = new THREE.MeshStandardMaterial({
    color: rimColor,
    roughness: spec.bodyStyle === 'semi' ? 0.12 : 0.24,
    metalness: 0.92,
  });
  const barrelGeo = new THREE.CylinderGeometry(rimR, rimR, W * 0.86, 24, 1, true);
  barrelGeo.rotateZ(Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, rimMat);
  spin.add(barrel);
  disposables.push(barrelGeo, rimMat);

  // Outer lip ring
  const lipGeo = new THREE.TorusGeometry(rimR * 0.98, 0.018, 8, 28);
  lipGeo.rotateY(Math.PI / 2);
  const lip = new THREE.Mesh(lipGeo, rimMat);
  lip.position.x = side * (hw * 0.84);
  spin.add(lip);
  disposables.push(lipGeo);

  // Dark inner drum
  const drumGeo = new THREE.CylinderGeometry(rimR * 0.94, rimR * 0.94, W * 0.72, 20);
  drumGeo.rotateZ(Math.PI / 2);
  const drumMat = new THREE.MeshStandardMaterial({ color: 0x111317, roughness: 0.7, metalness: 0.4, side: THREE.BackSide });
  const drum = new THREE.Mesh(drumGeo, drumMat);
  spin.add(drum);
  disposables.push(drumGeo, drumMat);

  // 3. Authentic Per-Car Alloy Spokes
  const spokeCount =
    spec.bodyStyle === 'rally'
      ? 12
      : spec.bodyStyle === 'coupe'
        ? 10
        : spec.bodyStyle === 'sedan' || spec.bodyStyle === 'muscle'
          ? 7
          : spec.bodyStyle === 'truck' || spec.bodyStyle === 'suv'
            ? 6
            : 5;
  const spokeThick = spec.bodyStyle === 'semi' || spec.bodyStyle === 'bus' ? 0.065 : spec.bodyStyle === 'rally' ? 0.026 : 0.036;
  const spokeGeo = new THREE.BoxGeometry(0.032, rimR * 0.92, spokeThick);
  for (let s = 0; s < spokeCount; s++) {
    const spoke = new THREE.Mesh(spokeGeo, rimMat);
    const a = (s / spokeCount) * Math.PI * 2;
    spoke.rotation.x = a;
    spoke.position.set(
      side * (hw * 0.68),
      Math.cos(a) * rimR * 0.44,
      Math.sin(a) * rimR * 0.44
    );
    spin.add(spoke);
  }
  disposables.push(spokeGeo);

  // Center Hub Cap / Center-Lock Nut
  const capColor = spec.bodyStyle === 'coupe' ? 0xc92a2a : spec.bodyStyle === 'hatch' ? 0xd92626 : 0x20242a;
  const capGeo = new THREE.CylinderGeometry(rimR * 0.22, rimR * 0.25, 0.08, 12);
  capGeo.rotateZ(Math.PI / 2);
  const capMat = new THREE.MeshStandardMaterial({ color: capColor, roughness: 0.3, metalness: 0.85 });
  const cap = new THREE.Mesh(capGeo, capMat);
  cap.position.x = side * (hw * 0.72);
  spin.add(cap);
  disposables.push(capGeo, capMat);

  // 4. Cross-Drilled Ventilated Brake Rotor
  const rotorGeo = new THREE.CylinderGeometry(rimR * 0.74, rimR * 0.74, 0.035, 24);
  rotorGeo.rotateZ(Math.PI / 2);
  const rotorMat = new THREE.MeshStandardMaterial({
    map: textures.brakeRotorMap,
    roughness: 0.32,
    metalness: 0.92,
  });
  const rotor = new THREE.Mesh(rotorGeo, rotorMat);
  rotor.position.x = side * (hw * 0.32);
  spin.add(rotor);
  disposables.push(rotorGeo, rotorMat);

  // 5. Non-Spinning Painted Brembo Brake Caliper (attached to mount!)
  if (spec.bodyStyle !== 'bus' && spec.bodyStyle !== 'semi' && spec.bodyStyle !== 'van') {
    const calColor =
      spec.bodyStyle === 'coupe'
        ? 0xd62828
        : spec.bodyStyle === 'rally'
          ? 0xeab308
          : spec.bodyStyle === 'muscle'
            ? 0xdf2935
            : spec.bodyStyle === 'sedan'
              ? 0xe11d48
              : spec.bodyStyle === 'suv'
                ? 0xc92a2a
                : 0xdc2626;
    const calGeo = new THREE.BoxGeometry(0.085, rimR * 0.56, rimR * 0.28);
    const calMat = new THREE.MeshStandardMaterial({ color: calColor, roughness: 0.25, metalness: 0.45 });
    const caliper = new THREE.Mesh(calGeo, calMat);
    caliper.position.set(side * (hw * 0.36), rimR * 0.06, -rimR * 0.54);
    mount.add(caliper);
    disposables.push(calGeo, calMat);
  }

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

  const bs = spec.bodyStyle;
  const hw = spec.width * 0.5;
  const hl = spec.length * 0.5;
  const botY = -spec.cgHeight + spec.clearance;

  // 1. Deformable painted metallic clearcoat body shell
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
      roughness: bs === 'van' || bs === 'bus' ? 0.34 : 0.19,
      metalness: bs === 'van' ? 0.32 : 0.68,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      envMapIntensity: 1.35,
    })
  );
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyGroup.add(bodyMesh);

  // Shared PBR Materials
  const panelPaintMat = track(
    new THREE.MeshPhysicalMaterial({
      color: effectiveSpec.paintColor,
      roughness: bs === 'van' || bs === 'bus' ? 0.34 : 0.19,
      metalness: bs === 'van' ? 0.32 : 0.68,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      envMapIntensity: 1.35,
    })
  );
  const trimMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x181b21,
      roughness: 0.52,
      metalness: 0.25,
    })
  );
  const carbonMat = track(
    new THREE.MeshPhysicalMaterial({
      map: textures.carbonFiberMap,
      roughness: 0.24,
      metalness: 0.35,
      clearcoat: 0.9,
      clearcoatRoughness: 0.1,
    })
  );
  const chromeMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xe6ecf2,
      roughness: 0.08,
      metalness: 0.98,
      envMapIntensity: 1.6,
    })
  );
  const grilleMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.grilleMeshMap,
      roughness: 0.58,
      metalness: 0.45,
    })
  );
  const plateMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.plateMap,
      roughness: 0.35,
      metalness: 0.2,
    })
  );
  const wheelWellMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x0b0d10,
      roughness: 0.95,
      metalness: 0.05,
      side: THREE.DoubleSide,
    })
  );

  // Underbody steel floor pan & side rocker skirts
  const panGeo = track(new THREE.BoxGeometry(spec.width * 0.86, 0.08, spec.length * 0.90));
  const panMesh = new THREE.Mesh(panGeo, trimMat);
  panMesh.position.y = botY + 0.02;
  bodyGroup.add(panMesh);

  if (bs === 'coupe' || bs === 'sedan' || bs === 'muscle' || bs === 'rally' || bs === 'hatch') {
    const skirtGeo = track(new THREE.BoxGeometry(0.10, 0.08, spec.wheelBase * 0.68));
    for (const s of [-1, 1]) {
      const skirt = new THREE.Mesh(skirtGeo, carbonMat);
      skirt.position.set(s * (hw - 0.02), botY + 0.04, 0);
      bodyGroup.add(skirt);
    }
  }

  // Dark Inner Wheel Well Arch Liners
  const linerGeo = track(
    new THREE.CylinderGeometry(spec.wheelRadius + 0.09, spec.wheelRadius + 0.09, spec.wheelWidth * 1.15, 16, 1, true, 0, Math.PI)
  );
  linerGeo.rotateZ(Math.PI / 2);
  linerGeo.rotateX(-Math.PI / 2);
  const axlePositions = [-spec.wheelBase * 0.5, spec.wheelBase * 0.5];
  if (spec.dualRearAxle) axlePositions.push(spec.wheelBase * 0.5 + spec.wheelRadius * 2.28);
  for (const az of axlePositions) {
    for (const s of [-1, 1]) {
      const liner = new THREE.Mesh(linerGeo, wheelWellMat);
      liner.position.set(s * (spec.trackWidth * 0.5 - 0.05), -spec.cgHeight + spec.wheelRadius + 0.04, az);
      bodyGroup.add(liner);
    }
  }

  // Detailed Internal Engine Bay (exposed when hood pops up or rips off!)
  const engineBlockGroup = new THREE.Group();
  const engMat = track(new THREE.MeshStandardMaterial({ color: 0x3b414a, roughness: 0.55, metalness: 0.85 }));
  const valveColor = bs === 'rally' ? 0xdc2626 : bs === 'coupe' ? 0xc92a2a : bs === 'sedan' ? 0x16a34a : 0xb91c1c;
  const valveMat = track(new THREE.MeshStandardMaterial({ color: valveColor, roughness: 0.35, metalness: 0.6 }));
  const engZ = spec.cabinStart - spec.hoodLength * 0.46;
  const engBlock = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.36, 0.38, spec.hoodLength * 0.52)), engMat);
  engBlock.position.set(0, spec.beltHeight - 0.24, engZ);
  const coverL = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.14, 0.07, spec.hoodLength * 0.42)), valveMat);
  coverL.position.set(-spec.width * 0.12, spec.beltHeight - 0.03, engZ);
  const coverR = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.14, 0.07, spec.hoodLength * 0.42)), valveMat);
  coverR.position.set(spec.width * 0.12, spec.beltHeight - 0.03, engZ);
  const intake = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.26, 0.09, spec.hoodLength * 0.38)), carbonMat);
  intake.position.set(0, spec.beltHeight + 0.01, engZ);
  const brace = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.78, 0.035, 0.05)), chromeMat);
  brace.position.set(0, spec.beltHeight - 0.01, engZ - 0.06);
  const radiator = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.54, 0.36, 0.10)), grilleMat);
  radiator.position.set(0, spec.beltHeight - 0.24, -hl + 0.22);
  engineBlockGroup.add(engBlock, coverL, coverR, intake, brace, radiator);
  bodyGroup.add(engineBlockGroup);

  // 2. Detailed Cockpit Interior (Dashboard, Digital Cluster, Bucket Seats, Console, Steering Wheel)
  const intMat = track(new THREE.MeshStandardMaterial({ color: 0x16191f, roughness: 0.88 }));
  const seatMat = track(new THREE.MeshStandardMaterial({ color: 0x1f232b, roughness: 0.78 }));
  const dashMesh = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.78, 0.26, 0.44)), intMat);
  dashMesh.position.set(0, spec.beltHeight - 0.06, spec.cabinStart + 0.36);
  bodyGroup.add(dashMesh);

  // Glowing digital instrument cluster screen
  const clusterMat = track(
    new THREE.MeshBasicMaterial({ map: textures.dashClusterMap })
  );
  const cluster = new THREE.Mesh(track(new THREE.PlaneGeometry(0.36, 0.09)), clusterMat);
  cluster.position.set(-spec.width * 0.20, spec.beltHeight + 0.06, spec.cabinStart + 0.585);
  cluster.rotation.x = -0.18;
  bodyGroup.add(cluster);

  // Center console + shifter
  const consoleMesh = new THREE.Mesh(track(new THREE.BoxGeometry(0.24, 0.22, 0.85)), intMat);
  consoleMesh.position.set(0, spec.beltHeight - 0.18, spec.cabinStart + 0.72);
  bodyGroup.add(consoleMesh);

  // Front Sport Bucket Seats
  if (bs !== 'bus') {
    const seatBackGeo = track(new THREE.BoxGeometry(0.42, 0.54, 0.10));
    const headGeo = track(new THREE.BoxGeometry(0.22, 0.16, 0.10));
    for (const s of [-1, 1]) {
      const seat = new THREE.Mesh(seatBackGeo, seatMat);
      seat.position.set(s * spec.width * 0.22, spec.beltHeight - 0.02, spec.cabinStart + 1.02);
      seat.rotation.x = -0.18;
      const head = new THREE.Mesh(headGeo, seatMat);
      head.position.set(0, 0.33, 0.01);
      seat.add(head);
      bodyGroup.add(seat);
    }
  }

  // Flat-bottom Steering Wheel (rotates with steer angle!)
  const steeringWheelMesh = new THREE.Mesh(track(new THREE.TorusGeometry(0.155, 0.022, 10, 22)), intMat);
  steeringWheelMesh.position.set(-spec.width * 0.20, spec.beltHeight + 0.06, spec.cabinStart + 0.66);
  steeringWheelMesh.rotation.x = 0.28;
  const swSpoke = new THREE.Mesh(track(new THREE.BoxGeometry(0.28, 0.032, 0.02)), chromeMat);
  steeringWheelMesh.add(swSpoke);
  bodyGroup.add(steeringWheelMesh);

  // 3. Reflective Physical Glass Panes
  const glassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x101c28,
      roughness: 0.04,
      metalness: 0.18,
      transparent: true,
      opacity: 0.76,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.7,
      depthWrite: false,
    })
  );
  const crackedMat = track(
    new THREE.MeshPhysicalMaterial({
      map: textures.crackedGlassMap,
      color: 0xd0e4f2,
      roughness: 0.28,
      metalness: 0.12,
      transparent: true,
      opacity: 0.84,
      clearcoat: 0.5,
      depthWrite: false,
    })
  );

  const cLen = Math.max(0.6, spec.cabinEnd - spec.cabinStart);
  const wsH = spec.roofHeight - spec.beltHeight;
  const wsFrontDepth = bs === 'bus' ? 0.14 : bs === 'semi' ? 0.24 : cLen * (bs === 'coupe' ? 0.30 : 0.25);
  const wsGeo = track(new THREE.PlaneGeometry(spec.width * 0.86, Math.hypot(wsFrontDepth, wsH) * 0.94, 6, 4));
  const windshieldMesh = new THREE.Mesh(wsGeo, glassMat);
  const wsBasePos = new Float32Array(wsGeo.attributes.position.array);
  const wsDeform = new Float32Array(wsBasePos.length);
  const wsSlope = Math.atan2(wsH, wsFrontDepth);
  windshieldMesh.position.set(
    0,
    spec.beltHeight + wsH * 0.49,
    spec.cabinStart + (bs === 'bus' ? -0.05 : wsFrontDepth * 0.5 - 0.03)
  );
  windshieldMesh.rotation.x = -(Math.PI * 0.5 - wsSlope);
  windshieldMesh.renderOrder = 2;
  bodyGroup.add(windshieldMesh);

  const rwGeo = track(
    new THREE.PlaneGeometry(
      spec.width * 0.80,
      (bs === 'truck' || bs === 'semi' || bs === 'bus' ? wsH * 0.85 : Math.hypot(cLen * 0.28, wsH) * 0.86)
    )
  );
  const rearWindowMesh = new THREE.Mesh(rwGeo, glassMat);
  if (bs === 'truck' || bs === 'semi' || bs === 'bus') {
    rearWindowMesh.position.set(0, spec.beltHeight + wsH * 0.5, spec.cabinEnd + 0.02);
    rearWindowMesh.rotation.y = Math.PI;
  } else {
    rearWindowMesh.position.set(0, spec.beltHeight + wsH * 0.48, spec.cabinEnd - cLen * 0.13 + 0.03);
    rearWindowMesh.rotation.x = Math.PI * 0.5 - wsSlope * (bs === 'coupe' ? 0.72 : 1.0);
    rearWindowMesh.rotation.y = Math.PI;
  }
  rearWindowMesh.renderOrder = 2;
  bodyGroup.add(rearWindowMesh);

  const swGeo = track(
    new THREE.BoxGeometry(
      spec.width * 0.90,
      wsH * (bs === 'bus' ? 0.62 : 0.66),
      bs === 'bus' ? cLen * 0.92 : cLen * 0.64,
      2,
      2,
      6
    )
  );
  const sideWinMesh = new THREE.Mesh(swGeo, glassMat);
  sideWinMesh.position.set(0, spec.beltHeight + wsH * 0.44, (spec.cabinStart + spec.cabinEnd) * 0.5);
  sideWinMesh.renderOrder = 2;
  bodyGroup.add(sideWinMesh);
  const swBasePos = new Float32Array(swGeo.attributes.position.array);
  const swDeform = new Float32Array(swBasePos.length);

  // Side window B-pillar trim dividers (realistic multi-pane look!)
  const pillarCount = bs === 'bus' ? 6 : bs === 'sedan' || bs === 'rally' || bs === 'suv' ? 2 : 1;
  const pilGeo = track(new THREE.BoxGeometry(spec.width * 0.92, wsH * 0.72, 0.06));
  const pilSpan = bs === 'bus' ? cLen * 0.85 : cLen * 0.52;
  for (let p = 0; p < pillarCount; p++) {
    const pz = (spec.cabinStart + spec.cabinEnd) * 0.5 + (pillarCount === 1 ? 0 : (p / (pillarCount - 1) - 0.5) * pilSpan);
    const pil = new THREE.Mesh(pilGeo, trimMat);
    pil.position.set(0, spec.beltHeight + wsH * 0.44, pz);
    bodyGroup.add(pil);
  }

  // 4. Detachable Articulated Panels (Hood, Trunk, Doors L/R, Bumpers)
  const hoodLen = Math.max(0.35, spec.hoodLength * 0.78);
  const hoodGeo = track(new THREE.BoxGeometry(spec.width * (bs === 'semi' ? 0.54 : 0.82), 0.055, hoodLen));
  const hoodMesh = new THREE.Mesh(hoodGeo, panelPaintMat);
  const hoodRestZ = spec.cabinStart - spec.hoodLength * 0.43;
  hoodMesh.position.set(0, spec.beltHeight + 0.02, hoodRestZ);
  hoodMesh.castShadow = true;
  if (bs === 'bus') hoodMesh.visible = false;
  bodyGroup.add(hoodMesh);

  const trunkLen = Math.max(0.38, hl - spec.cabinEnd - 0.14);
  const trunkGeo = track(new THREE.BoxGeometry(spec.width * 0.82, 0.055, trunkLen));
  const trunkMesh = new THREE.Mesh(trunkGeo, panelPaintMat);
  const trunkRestZ = spec.cabinEnd + trunkLen * 0.5;
  trunkMesh.position.set(0, spec.beltHeight + 0.01, trunkRestZ);
  trunkMesh.castShadow = true;
  if (bs === 'bus' || bs === 'van' || bs === 'semi' || bs === 'truck') trunkMesh.visible = false;
  bodyGroup.add(trunkMesh);

  const doorLen = Math.min(1.75, Math.max(1.02, cLen * 0.46));
  const doorH = Math.max(0.42, spec.beltHeight - botY - 0.08);
  const doorGeo = track(new THREE.BoxGeometry(0.06, doorH, doorLen));
  const doorRestY = spec.beltHeight - doorH * 0.5 - 0.02;
  const doorRestZ = spec.cabinStart + doorLen * 0.58;
  const doorLMesh = new THREE.Mesh(doorGeo, panelPaintMat);
  doorLMesh.position.set(-hw - 0.005, doorRestY, doorRestZ);
  doorLMesh.castShadow = true;
  const doorRMesh = new THREE.Mesh(doorGeo, panelPaintMat);
  doorRMesh.position.set(hw + 0.005, doorRestY, doorRestZ);
  doorRMesh.castShadow = true;
  bodyGroup.add(doorLMesh, doorRMesh);

  // Subtle metallic door handles
  const handleGeo = track(new THREE.BoxGeometry(0.04, 0.032, 0.14));
  const handleMat = bs === 'suv' || bs === 'semi' ? chromeMat : trimMat;
  for (const s of [-1, 1]) {
    const h = new THREE.Mesh(handleGeo, handleMat);
    h.position.set(s * (hw + 0.025), spec.beltHeight - 0.11, doorRestZ + doorLen * 0.25);
    bodyGroup.add(h);
  }

  // Sculpted Front & Rear Bumpers + Carbon Splitter / Diffuser
  const fbGeo = track(new THREE.BoxGeometry(spec.width * 0.96, 0.22, 0.22));
  const frontBumperMesh = new THREE.Mesh(fbGeo, bs === 'semi' ? chromeMat : bs === 'truck' || bs === 'suv' ? trimMat : panelPaintMat);
  const fbRestY = botY + 0.12;
  frontBumperMesh.position.set(0, fbRestY, -hl - 0.01);
  frontBumperMesh.castShadow = true;
  bodyGroup.add(frontBumperMesh);

  if (bs === 'coupe' || bs === 'sedan' || bs === 'muscle' || bs === 'rally' || bs === 'hatch') {
    const split = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.97, 0.04, 0.24)), carbonMat);
    split.position.set(0, -0.10, -0.09);
    frontBumperMesh.add(split);
  }

  const rbGeo = track(new THREE.BoxGeometry(spec.width * 0.96, 0.22, 0.20));
  const rearBumperMesh = new THREE.Mesh(rbGeo, bs === 'truck' || bs === 'suv' ? trimMat : bs === 'coupe' || bs === 'sedan' || bs === 'muscle' ? carbonMat : trimMat);
  rearBumperMesh.position.set(0, fbRestY, hl + 0.01);
  rearBumperMesh.castShadow = true;
  bodyGroup.add(rearBumperMesh);

  // Rear diffuser fins on sports models
  if (bs === 'coupe' || bs === 'sedan' || bs === 'muscle' || bs === 'rally') {
    const finGeo = track(new THREE.BoxGeometry(0.03, 0.12, 0.16));
    for (let f = -2; f <= 2; f++) {
      const fin = new THREE.Mesh(finGeo, carbonMat);
      fin.position.set(f * 0.22, -0.04, 0.09);
      rearBumperMesh.add(fin);
    }
  }

  // License Plates (Front & Rear)
  const plateGeo = track(new THREE.PlaneGeometry(0.46, 0.15));
  const plateF = new THREE.Mesh(plateGeo, plateMat);
  plateF.position.set(0, fbRestY + 0.02, -hl - 0.128);
  plateF.rotation.y = Math.PI;
  const plateR = new THREE.Mesh(plateGeo, plateMat);
  plateR.position.set(0, spec.beltHeight - 0.24, hl + 0.025);
  bodyGroup.add(plateF, plateR);

  // 5. Iconic Real-World Model Signature Details!
  let spoilerMesh: THREE.Mesh | null = null;
  if (bs === 'coupe') {
    // Porsche 911 GT3 Swan-Neck Carbon Rear Wing!
    const wingW = spec.width * 0.92;
    const spGeo = track(new THREE.BoxGeometry(wingW, 0.045, 0.30));
    spoilerMesh = new THREE.Mesh(spGeo, carbonMat);
    spoilerMesh.position.set(0, spec.beltHeight + 0.36, hl - 0.22);
    spoilerMesh.rotation.x = 0.10;
    spoilerMesh.castShadow = true;
    const endGeo = track(new THREE.BoxGeometry(0.035, 0.18, 0.36));
    for (const s of [-1, 1]) {
      const endP = new THREE.Mesh(endGeo, panelPaintMat);
      endP.position.set(s * (wingW * 0.5), 0.02, 0);
      const pylon = new THREE.Mesh(track(new THREE.BoxGeometry(0.045, 0.38, 0.14)), trimMat);
      pylon.position.set(s * 0.36, -0.18, -0.04);
      pylon.rotation.x = -0.22;
      spoilerMesh.add(endP, pylon);
    }
    bodyGroup.add(spoilerMesh);

    // Wide lower Porsche bumper intakes
    const intGeo = track(new THREE.BoxGeometry(0.48, 0.22, 0.08));
    for (const s of [-1, 1]) {
      const intake = new THREE.Mesh(intGeo, grilleMat);
      intake.position.set(s * hw * 0.56, fbRestY + 0.08, -hl + 0.04);
      bodyGroup.add(intake);
    }
    const centerIn = new THREE.Mesh(track(new THREE.BoxGeometry(0.54, 0.16, 0.08)), grilleMat);
    centerIn.position.set(0, fbRestY + 0.04, -hl + 0.04);
    bodyGroup.add(centerIn);
  } else if (bs === 'sedan') {
    // BMW M3 G80 Iconic Tall Vertical Twin-Kidney Grille!
    const kGeo = track(new THREE.BoxGeometry(0.32, 0.44, 0.08));
    for (const s of [-1, 1]) {
      const kidney = new THREE.Mesh(kGeo, grilleMat);
      kidney.position.set(s * 0.19, spec.beltHeight - 0.22, -hl - 0.015);
      const surround = new THREE.Mesh(track(new THREE.BoxGeometry(0.35, 0.47, 0.05)), trimMat);
      surround.position.set(s * 0.19, spec.beltHeight - 0.22, -hl - 0.005);
      bodyGroup.add(surround, kidney);
    }
    // Subtle M lip spoiler
    const spGeo = track(new THREE.BoxGeometry(spec.width * 0.80, 0.04, 0.12));
    spoilerMesh = new THREE.Mesh(spGeo, carbonMat);
    spoilerMesh.position.set(0, spec.beltHeight + 0.04, hl - 0.12);
    bodyGroup.add(spoilerMesh);
  } else if (bs === 'muscle') {
    // Mustang Shelby GT500 Gaping Honeycomb Grille + Hood Heat Extractor Vent
    const mGrille = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.62, 0.26, 0.09)), grilleMat);
    mGrille.position.set(0, spec.beltHeight - 0.20, -hl - 0.01);
    bodyGroup.add(mGrille);
    const vent = new THREE.Mesh(track(new THREE.BoxGeometry(0.62, 0.06, 0.56)), trimMat);
    vent.position.set(0, spec.beltHeight + 0.075, hoodRestZ - 0.12);
    bodyGroup.add(vent);
    // Performance Track Wing
    const spGeo = track(new THREE.BoxGeometry(spec.width * 0.88, 0.045, 0.24));
    spoilerMesh = new THREE.Mesh(spGeo, carbonMat);
    spoilerMesh.position.set(0, spec.beltHeight + 0.20, hl - 0.18);
    spoilerMesh.castShadow = true;
    const pGeo = track(new THREE.BoxGeometry(0.055, 0.20, 0.14));
    for (const s of [-1, 1]) {
      const p = new THREE.Mesh(pGeo, trimMat);
      p.position.set(s * 0.44, -0.10, 0);
      spoilerMesh.add(p);
    }
    bodyGroup.add(spoilerMesh);
  } else if (bs === 'hatch') {
    // VW Golf GTI Mk8 Honeycomb Lower Grille + Iconic Red Upper Grille Stripe!
    const gGrille = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.66, 0.18, 0.09)), grilleMat);
    gGrille.position.set(0, fbRestY + 0.06, -hl - 0.01);
    const redLine = new THREE.Mesh(
      track(new THREE.BoxGeometry(spec.width * 0.82, 0.035, 0.08)),
      track(new THREE.MeshBasicMaterial({ color: 0xe11d2a }))
    );
    redLine.position.set(0, spec.beltHeight - 0.13, -hl - 0.015);
    bodyGroup.add(gGrille, redLine);
  } else if (bs === 'rally') {
    // Subaru WRX STI Wide Hex Grille + Hood Intercooler Scoop + Tall WRC Wing
    const sGrille = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.56, 0.22, 0.08)), grilleMat);
    sGrille.position.set(0, spec.beltHeight - 0.20, -hl - 0.01);
    const scoop = new THREE.Mesh(track(new THREE.BoxGeometry(0.62, 0.11, 0.52)), panelPaintMat);
    scoop.position.set(0, spec.beltHeight + 0.08, hoodRestZ + 0.08);
    const scoopIn = new THREE.Mesh(track(new THREE.BoxGeometry(0.50, 0.07, 0.08)), grilleMat);
    scoopIn.position.set(0, spec.beltHeight + 0.08, hoodRestZ - 0.16);
    bodyGroup.add(sGrille, scoop, scoopIn);

    const spGeo = track(new THREE.BoxGeometry(spec.width * 0.90, 0.055, 0.30));
    spoilerMesh = new THREE.Mesh(spGeo, panelPaintMat);
    spoilerMesh.position.set(0, spec.beltHeight + 0.38, hl - 0.20);
    spoilerMesh.castShadow = true;
    const endG = track(new THREE.BoxGeometry(0.05, 0.40, 0.32));
    for (const s of [-1, 1]) {
      const e = new THREE.Mesh(endG, panelPaintMat);
      e.position.set(s * spec.width * 0.44, -0.18, 0);
      spoilerMesh.add(e);
    }
    bodyGroup.add(spoilerMesh);
  } else if (bs === 'suv') {
    // Mercedes-AMG G 63 Panamericana Grille + Bull Bar + Side Running Boards + Rear Spare Tire!
    const gGrille = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.54, 0.34, 0.08)), grilleMat);
    gGrille.position.set(0, spec.beltHeight - 0.24, -hl - 0.015);
    const slatGeo = track(new THREE.BoxGeometry(0.025, 0.32, 0.09));
    for (let x = -4; x <= 4; x++) {
      const sl = new THREE.Mesh(slatGeo, chromeMat);
      sl.position.set(x * 0.11, spec.beltHeight - 0.24, -hl - 0.02);
      bodyGroup.add(sl);
    }
    bodyGroup.add(gGrille);
    // Iconic top-of-fender turn signal pods
    const podGeo = track(new THREE.BoxGeometry(0.11, 0.08, 0.20));
    for (const s of [-1, 1]) {
      const pod = new THREE.Mesh(podGeo, trimMat);
      pod.position.set(s * (hw - 0.16), spec.beltHeight + 0.04, -hl + 0.28);
      bodyGroup.add(pod);
    }
    // Full-size spare tire cover mounted on rear tailgate!
    const spareGeo = track(new THREE.CylinderGeometry(0.41, 0.41, 0.28, 22));
    spareGeo.rotateX(Math.PI / 2);
    const spare = new THREE.Mesh(spareGeo, panelPaintMat);
    spare.position.set(0.08, spec.beltHeight + 0.10, hl + 0.14);
    const spareRing = new THREE.Mesh(track(new THREE.TorusGeometry(0.41, 0.028, 8, 24)), chromeMat);
    spareRing.position.set(0.08, spec.beltHeight + 0.10, hl + 0.26);
    bodyGroup.add(spare, spareRing);
    // Chrome side running boards
    const rbG = track(new THREE.BoxGeometry(0.18, 0.05, spec.wheelBase * 0.62));
    for (const s of [-1, 1]) {
      const board = new THREE.Mesh(rbG, chromeMat);
      board.position.set(s * (hw + 0.06), botY + 0.08, 0);
      bodyGroup.add(board);
    }
    // Front AMG Brush Bar
    const bull = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.68, 0.36, 0.08)), chromeMat);
    bull.position.set(0, spec.beltHeight - 0.20, -hl - 0.15);
    bodyGroup.add(bull);
  } else if (bs === 'truck') {
    // Ford F-150 Raptor Bold Grille + 3 Amber Clearance Lights + Bash Skid Plate + Roll Bar!
    const rGrille = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.68, 0.44, 0.10)), grilleMat);
    rGrille.position.set(0, spec.beltHeight - 0.28, -hl - 0.01);
    const markerGeo = track(new THREE.BoxGeometry(0.10, 0.04, 0.04));
    const markerMat = track(new THREE.MeshBasicMaterial({ color: 0xffa619 }));
    for (const mx of [-0.26, 0, 0.26]) {
      const m = new THREE.Mesh(markerGeo, markerMat);
      m.position.set(mx, spec.beltHeight - 0.11, -hl - 0.06);
      bodyGroup.add(m);
    }
    const skid = new THREE.Mesh(
      track(new THREE.BoxGeometry(spec.width * 0.62, 0.22, 0.34)),
      track(new THREE.MeshStandardMaterial({ color: 0xb8c0ca, roughness: 0.35, metalness: 0.85 }))
    );
    skid.position.set(0, botY + 0.05, -hl + 0.04);
    skid.rotation.x = 0.35;
    bodyGroup.add(rGrille, skid);
    // Pickup Bed Roll / Sport Bar
    const barGeo = track(new THREE.CylinderGeometry(0.048, 0.048, 1.35, 10));
    for (const s of [-1, 1]) {
      const leg = new THREE.Mesh(barGeo, trimMat);
      leg.position.set(s * (hw * 0.78), spec.beltHeight + 0.26, spec.cabinEnd + 0.72);
      leg.rotation.x = 0.56;
      bodyGroup.add(leg);
    }
    const cross = new THREE.Mesh(track(new THREE.CylinderGeometry(0.05, 0.05, spec.width * 0.78, 10)), trimMat);
    cross.rotation.z = Math.PI / 2;
    cross.position.set(0, spec.roofHeight - 0.06, spec.cabinEnd + 0.30);
    bodyGroup.add(cross);
  } else if (bs === 'semi') {
    // Peterbilt 389 Iconic Tall Vertical Chrome Louvered Grille + Stacks + Fuel Tanks + Fifth Wheel!
    const pGrille = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.46, 1.15, 0.12)), chromeMat);
    pGrille.position.set(0, spec.beltHeight - 0.42, -hl - 0.02);
    bodyGroup.add(pGrille);
    // Twin tall vertical chrome exhaust stacks
    const stackGeo = track(new THREE.CylinderGeometry(0.09, 0.09, 2.75, 14));
    for (const s of [-1, 1]) {
      const stack = new THREE.Mesh(stackGeo, chromeMat);
      stack.position.set(s * (hw * 0.90), spec.roofHeight - 0.88, spec.cabinStart + 0.36);
      bodyGroup.add(stack);
      // Cylindrical aluminum fuel tank under cab!
      const tankGeo = track(new THREE.CylinderGeometry(0.32, 0.32, 1.55, 16));
      tankGeo.rotateX(Math.PI / 2);
      const tank = new THREE.Mesh(tankGeo, chromeMat);
      tank.position.set(s * (hw * 0.74), botY + 0.36, spec.cabinEnd - 0.42);
      bodyGroup.add(tank);
      // Chrome air cleaner canister
      const acGeo = track(new THREE.CylinderGeometry(0.18, 0.18, 0.62, 14));
      const ac = new THREE.Mesh(acGeo, chromeMat);
      ac.position.set(s * (hw * 0.76), spec.beltHeight - 0.08, spec.cabinStart - 0.12);
      bodyGroup.add(ac);
    }
    // Fifth-wheel coupling hitch plate over rear tandem axles
    const fifth = new THREE.Mesh(track(new THREE.CylinderGeometry(0.56, 0.56, 0.10, 18)), trimMat);
    fifth.position.set(0, botY + 0.50, spec.wheelBase * 0.5 + 0.42);
    bodyGroup.add(fifth);
    // Chrome windshield sun visor
    const visor = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.94, 0.16, 0.24)), chromeMat);
    visor.position.set(0, spec.roofHeight - 0.12, spec.cabinStart - 0.02);
    bodyGroup.add(visor);
  } else if (bs === 'bus') {
    // Volvo 7900 LED Route Destination Display + Rooftop HVAC Units
    const signMat = track(new THREE.MeshBasicMaterial({ map: textures.busSignMap }));
    const sign = new THREE.Mesh(track(new THREE.PlaneGeometry(spec.width * 0.66, 0.28)), signMat);
    sign.position.set(0, spec.roofHeight - 0.22, -hl - 0.02);
    sign.rotation.y = Math.PI;
    bodyGroup.add(sign);
    const hvacGeo = track(new THREE.BoxGeometry(1.72, 0.32, 2.25));
    for (const hz of [-2.2, 2.4]) {
      const hvac = new THREE.Mesh(hvacGeo, track(new THREE.MeshStandardMaterial({ color: 0xe6ebf0, roughness: 0.48 })));
      hvac.position.set(0, spec.roofHeight + 0.14, hz);
      bodyGroup.add(hvac);
    }
  } else if (bs === 'van') {
    // MB Sprinter black slatted grille + lower side body cladding
    const vGrille = new THREE.Mesh(track(new THREE.BoxGeometry(spec.width * 0.58, 0.32, 0.08)), grilleMat);
    vGrille.position.set(0, spec.beltHeight - 0.26, -hl - 0.01);
    bodyGroup.add(vGrille);
    const cladGeo = track(new THREE.BoxGeometry(spec.width * 1.01, 0.24, spec.length * 0.72));
    const clad = new THREE.Mesh(cladGeo, trimMat);
    clad.position.set(0, botY + 0.24, 0.18);
    bodyGroup.add(clad);
  }

  // Side Wing Mirrors with mounting stems
  const mirW = bs === 'semi' || bs === 'bus' ? 0.18 : 0.22;
  const mirH = bs === 'semi' || bs === 'bus' ? 0.38 : 0.11;
  const mirGeo = track(new THREE.BoxGeometry(mirW, mirH, 0.12));
  const stemGeo = track(new THREE.BoxGeometry(0.14, 0.04, 0.05));
  for (const s of [-1, 1]) {
    const m = new THREE.Mesh(mirGeo, bs === 'semi' ? chromeMat : bs === 'coupe' || bs === 'sedan' ? carbonMat : panelPaintMat);
    m.position.set(s * (hw + mirW * 0.62), spec.beltHeight + 0.10, spec.cabinStart + 0.28);
    const stem = new THREE.Mesh(stemGeo, trimMat);
    stem.position.set(s * (hw + 0.04), spec.beltHeight + 0.08, spec.cabinStart + 0.28);
    bodyGroup.add(m, stem);
  }

  // 6. Realistic Headlight Optics, Taillights / Full-Width Lightbar & Blinkers
  const headlightMats: THREE.MeshStandardMaterial[] = [];
  const taillightMats: THREE.MeshStandardMaterial[] = [];
  const blinkerMats: THREE.MeshStandardMaterial[] = [];
  const hlY = bs === 'coupe' ? spec.beltHeight - 0.06 : bs === 'semi' ? spec.beltHeight - 0.56 : spec.beltHeight - 0.16;
  const tlY = spec.beltHeight - 0.14;

  const isRoundHL = bs === 'coupe' || bs === 'suv';
  const hlGeo = track(
    isRoundHL
      ? new THREE.CylinderGeometry(bs === 'coupe' ? 0.14 : 0.13, bs === 'coupe' ? 0.14 : 0.13, 0.10, 18)
      : new THREE.BoxGeometry(bs === 'semi' ? 0.34 : 0.44, bs === 'hatch' ? 0.10 : 0.14, 0.09)
  );
  if (isRoundHL) hlGeo.rotateX(Math.PI / 2);
  const tlGeo = track(new THREE.BoxGeometry(bs === 'coupe' ? spec.width * 0.84 : 0.46, bs === 'coupe' ? 0.065 : 0.12, 0.08));
  const blGeo = track(new THREE.BoxGeometry(0.16, 0.08, 0.09));

  for (const side of [-1, 1]) {
    const hMat = track(
      new THREE.MeshStandardMaterial({
        map: textures.headlightLensMap,
        color: 0xffffff,
        emissive: 0xffeccf,
        emissiveIntensity: 1.35,
        roughness: 0.06,
      })
    );
    headlightMats.push(hMat);
    const hlMesh = new THREE.Mesh(hlGeo, hMat);
    hlMesh.position.set(
      side * (bs === 'semi' ? hw * 0.72 : hw * 0.68),
      hlY,
      -hl + (bs === 'coupe' ? 0.14 : 0.02)
    );
    if (bs === 'coupe') hlMesh.rotation.x = 0.45;
    bodyGroup.add(hlMesh);

    if (bs !== 'coupe') {
      const tMat = track(
        new THREE.MeshStandardMaterial({
          color: 0xa01212,
          emissive: 0xe61e1e,
          emissiveIntensity: 0.75,
          roughness: 0.15,
        })
      );
      taillightMats.push(tMat);
      const tlMesh = new THREE.Mesh(tlGeo, tMat);
      tlMesh.position.set(side * (hw * 0.66), tlY, hl - 0.02);
      bodyGroup.add(tlMesh);
    }

    for (const end of [-1, 1]) {
      const bMat = track(
        new THREE.MeshStandardMaterial({
          color: 0x8a5205,
          emissive: 0xffa619,
          emissiveIntensity: 0,
          roughness: 0.22,
        })
      );
      blinkerMats.push(bMat);
      const bl = new THREE.Mesh(blGeo, bMat);
      bl.position.set(side * (hw * 0.84), tlY - 0.02, end * (hl - 0.02));
      bodyGroup.add(bl);
    }
  }

  // Dedicated left/right amber turn-signal overlays (hidden when off; works uniformly on all GLB & procedural vehicles)
  const leftSignalMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffa818,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    })
  );
  const rightSignalMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffa818,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    })
  );
  const signalHaloMatL = track(
    new THREE.MeshBasicMaterial({
      color: 0xff9d00,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const signalHaloMatR = track(
    new THREE.MeshBasicMaterial({
      color: 0xff9d00,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const sigPodGeo = track(new THREE.BoxGeometry(0.18, 0.085, 0.14));
  const sigHaloGeo = track(new THREE.SphereGeometry(0.24, 10, 8));
  const leftSignalGroup = new THREE.Group();
  const rightSignalGroup = new THREE.Group();
  const sigY = bs === 'bus' ? spec.beltHeight - 0.42 : tlY - 0.02;
  for (const end of [-1, 1]) {
    for (const side of [-1, 1] as const) {
      const grp = side === -1 ? leftSignalGroup : rightSignalGroup;
      const core = new THREE.Mesh(sigPodGeo, side === -1 ? leftSignalMat : rightSignalMat);
      core.position.set(side * (hw * 0.86), sigY, end * (hl - 0.05));
      const halo = new THREE.Mesh(sigHaloGeo, side === -1 ? signalHaloMatL : signalHaloMatR);
      halo.position.copy(core.position);
      grp.add(core, halo);
    }
  }
  leftSignalGroup.visible = false;
  rightSignalGroup.visible = false;
  bodyGroup.add(leftSignalGroup, rightSignalGroup);

  // Iconic Porsche 911 GT3 Full-Width Rear LED Lightbar!
  if (bs === 'coupe') {
    const barMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x8f0d0d,
        emissive: 0xef1b1b,
        emissiveIntensity: 1.15,
        roughness: 0.12,
      })
    );
    taillightMats.push(barMat);
    const bar = new THREE.Mesh(tlGeo, barMat);
    bar.position.set(0, tlY + 0.02, hl - 0.015);
    bodyGroup.add(bar);
  }

  // Headlight SpotLight beam for Night mode
  const headlightBeam = new THREE.SpotLight(0xfff1d4, 0, 76, Math.PI * 0.24, 0.48, 1.3);
  headlightBeam.visible = false;
  headlightBeam.position.set(0, hlY + 0.05, -hl + 0.1);
  headlightBeam.target.position.set(0, -1.2, -hl - 28);
  bodyGroup.add(headlightBeam, headlightBeam.target);

  // Authentic Exhaust Tips per Car (Center twin GT3, Quad M3/GT500/STI, Side G63!)
  const exGeo = track(new THREE.CylinderGeometry(0.052, 0.052, 0.24, 12));
  exGeo.rotateX(Math.PI / 2);
  const exInGeo = track(new THREE.CylinderGeometry(0.038, 0.038, 0.26, 10));
  exInGeo.rotateX(Math.PI / 2);
  const exMat = track(new THREE.MeshStandardMaterial({ color: 0xbac2cc, roughness: 0.18, metalness: 0.95 }));
  const exBlackMat = track(new THREE.MeshStandardMaterial({ color: 0x0a0c0e, roughness: 0.9 }));

  if (bs === 'coupe') {
    for (const ox of [-0.11, 0.11]) {
      const tip = new THREE.Mesh(exGeo, exMat);
      const hole = new THREE.Mesh(exInGeo, exBlackMat);
      tip.position.set(ox, botY + 0.08, hl + 0.06);
      hole.position.copy(tip.position);
      bodyGroup.add(tip, hole);
    }
  } else if (bs === 'sedan' || bs === 'muscle' || bs === 'rally') {
    for (const s of [-1, 1]) {
      for (const ox of [0, 0.14]) {
        const tip = new THREE.Mesh(exGeo, exMat);
        const hole = new THREE.Mesh(exInGeo, exBlackMat);
        tip.position.set(s * (hw * 0.56 + ox * 0.6), botY + 0.08, hl + 0.05);
        hole.position.copy(tip.position);
        bodyGroup.add(tip, hole);
      }
    }
  } else if (bs === 'suv') {
    // G 63 Iconic Twin Side-Exit Chrome Exhausts under running boards!
    for (const s of [-1, 1]) {
      for (const oz of [0.32, 0.52]) {
        const tip = new THREE.Mesh(exGeo, chromeMat);
        tip.rotation.y = Math.PI / 2;
        tip.position.set(s * (hw + 0.04), botY + 0.08, oz);
        bodyGroup.add(tip);
      }
    }
  } else if (bs !== 'semi') {
    for (const s of [-1, 1]) {
      const tip = new THREE.Mesh(exGeo, exMat);
      tip.position.set(s * hw * 0.56, botY + 0.08, hl + 0.05);
      bodyGroup.add(tip);
    }
  }

  // 7. Four Independent Wheels + optional Semi Tandem Rear Axle
  const wheelGroups: THREE.Group[] = [];
  const wheelSpinGroups: THREE.Group[] = [];
  const extraRearSpinGroups: THREE.Group[] = [];
  const wheelOffsets: Array<[number, number, number]> = [
    [-spec.trackWidth * 0.5, -spec.wheelBase * 0.5, -1],
    [spec.trackWidth * 0.5, -spec.wheelBase * 0.5, 1],
    [-spec.trackWidth * 0.5, spec.wheelBase * 0.5, -1],
    [spec.trackWidth * 0.5, spec.wheelBase * 0.5, 1],
  ];
  for (const [wx, wz, side] of wheelOffsets) {
    const w = buildWheelMesh(spec, textures, side);
    w.mount.position.set(wx, -spec.cgHeight + spec.wheelRadius, wz);
    root.add(w.mount);
    wheelGroups.push(w.mount);
    wheelSpinGroups.push(w.spin);
    disposables.push(...w.disposables);
  }
  if (spec.dualRearAxle) {
    const tandemZ = spec.wheelBase * 0.5 + spec.wheelRadius * 2.28;
    for (const side of [-1, 1]) {
      const w = buildWheelMesh(spec, textures, side);
      w.mount.position.set(side * spec.trackWidth * 0.5, -spec.cgHeight + spec.wheelRadius, tandemZ);
      root.add(w.mount);
      extraRearSpinGroups.push(w.spin);
      disposables.push(...w.disposables);
    }
  }

  // 8. Real-Time Soft-Body Node-Beam Skeleton Wireframe Overlay
  const stationsZ = [
    -hl * 0.96,
    -hl * 0.55,
    spec.cabinStart,
    (spec.cabinStart + spec.cabinEnd) * 0.5,
    spec.cabinEnd,
    hl * 0.96,
  ];
  const nodeGrid: number[][][] = [];
  for (let zi = 0; zi < stationsZ.length; zi++) {
    const sz = stationsZ[zi];
    const inCabin = sz >= spec.cabinStart - 0.1 && sz <= spec.cabinEnd + 0.1;
    const ys = inCabin ? [botY + 0.05, spec.beltHeight, spec.roofHeight] : [botY + 0.05, spec.beltHeight];
    const yRows: number[][] = [];
    for (let yi = 0; yi < ys.length; yi++) {
      const sy = ys[yi];
      yRows.push([
        findNearestVertexIndex(bodyBasePos, -hw * 0.90, sy, sz),
        findNearestVertexIndex(bodyBasePos, 0, sy, sz),
        findNearestVertexIndex(bodyBasePos, hw * 0.90, sy, sz),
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
      addBeam(rows[yi][0], rows[yi][1]);
      addBeam(rows[yi][1], rows[yi][2]);
      if (yi + 1 < rows.length) {
        addBeam(rows[yi][0], rows[yi + 1][0]);
        addBeam(rows[yi][1], rows[yi + 1][1]);
        addBeam(rows[yi][2], rows[yi + 1][2]);
        addBeam(rows[yi][0], rows[yi + 1][1]);
        addBeam(rows[yi][2], rows[yi + 1][1]);
      }
    }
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

  // 9. Grounded Ambient Contact Shadow Blob
  const shGeo = track(new THREE.PlaneGeometry(spec.width * 1.48, spec.length * 1.32));
  shGeo.rotateX(-Math.PI / 2);
  const shMat = track(
    new THREE.MeshBasicMaterial({
      map: textures.shadowBlobMap,
      transparent: true,
      depthWrite: false,
      opacity: 0.68,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    })
  );
  const shadowMesh = new THREE.Mesh(shGeo, shMat);
  shadowMesh.position.y = 0.04;
  root.add(shadowMesh);

  // Engine Fire Glow Light (hidden until on fire so daytime shader compilation stays fast)
  const fireLight = new THREE.PointLight(0xff6b1a, 0, 18, 2);
  fireLight.visible = false;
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
  const scrapeDark = new THREE.Color(0x22252a);
  const tmpColor = new THREE.Color();

  // Optional Real-World GLB Model Override (Porsche 911 GT3 RS 992 Weissach, AMG G 63)
  let glbModel: LoadedCarModel | null = null;
  let isDisposed = false;
  let currentIsNight = false;
  let glbHasDeformed = false;
  const glbDeformedSet = new Set<number>();

  const tmpPt = new THREE.Vector3();
  const tmpDir = new THREE.Vector3();
  const tmpTan = new THREE.Vector3();

  // 3D Surface-Projected Scratch & Scrape Decal Pool (works on all real GLB cars + procedural fallback)
  const MAX_SCRATCH_DECALS = 48;
  const scratchGroup = new THREE.Group();
  scratchGroup.name = 'scratchDecals';
  bodyGroup.add(scratchGroup);

  const scratchGeo = new THREE.PlaneGeometry(1, 1);
  const scratchLightMat = new THREE.MeshStandardMaterial({
    map: textures.scratchDecalMap,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    roughness: 0.76,
    metalness: 0.35,
    side: THREE.DoubleSide,
  });
  const scratchHeavyMat = new THREE.MeshStandardMaterial({
    map: textures.scratchDecalMap,
    transparent: true,
    opacity: 0.96,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    roughness: 0.64,
    metalness: 0.48,
    side: THREE.DoubleSide,
  });
  const scrapeLightMat = new THREE.MeshStandardMaterial({
    map: textures.scrapeStreakMap,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    roughness: 0.70,
    metalness: 0.44,
    side: THREE.DoubleSide,
  });
  const scrapeHeavyMat = new THREE.MeshStandardMaterial({
    map: textures.scrapeStreakMap,
    transparent: true,
    opacity: 0.97,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    roughness: 0.58,
    metalness: 0.56,
    side: THREE.DoubleSide,
  });
  disposables.push(scratchGeo, scratchLightMat, scratchHeavyMat, scrapeLightMat, scrapeHeavyMat);

  const scratchPool: THREE.Mesh[] = [];
  for (let i = 0; i < MAX_SCRATCH_DECALS; i++) {
    const m = new THREE.Mesh(scratchGeo, scratchLightMat);
    m.visible = false;
    m.renderOrder = 3;
    m.castShadow = false;
    m.receiveShadow = true;
    scratchGroup.add(m);
    scratchPool.push(m);
  }
  let scratchIdx = 0;
  let lastScratchAt = 0;
  const recentScratchPts: THREE.Vector3[] = [];
  const scratchRaycaster = new THREE.Raycaster();
  scratchRaycaster.near = 0.01;
  scratchRaycaster.far = 3.6;
  const decOriginLocal = new THREE.Vector3();
  const decDirLocal = new THREE.Vector3();
  const decOriginWorld = new THREE.Vector3();
  const decDirWorld = new THREE.Vector3();
  const decInvBody = new THREE.Matrix4();
  const decNormalMat = new THREE.Matrix3();
  const decHitLocal = new THREE.Vector3();
  const decNormLocal = new THREE.Vector3();
  const decAxisX = new THREE.Vector3();
  const decAxisY = new THREE.Vector3();
  const decUpRef = new THREE.Vector3();
  const decBasis = new THREE.Matrix4();
  const decRollQ = new THREE.Quaternion();
  const decZAxis = new THREE.Vector3(0, 0, 1);
  const decFallbackTarget = new THREE.Vector3();

  const stampScratchDecal = (
    localPoint: THREE.Vector3,
    localDir: THREE.Vector3,
    strength: number,
    localTangent?: THREE.Vector3,
    tangentStrength = 0
  ) => {
    const isScrape = tangentStrength >= 0.012 && Boolean(localTangent);
    if (strength < 0.004 && !isScrape) return;

    const now = performance.now();
    // Rate-limit continuous wall grinding so decals form realistic spaced streaks
    if (now - lastScratchAt < 90 && isScrape) return;
    for (let i = Math.max(0, recentScratchPts.length - 4); i < recentScratchPts.length; i++) {
      if (recentScratchPts[i].distanceToSquared(localPoint) < (isScrape ? 0.06 : 0.025)) {
        if (now - lastScratchAt < (isScrape ? 240 : 120)) return;
      }
    }

    lastScratchAt = now;
    recentScratchPts.push(localPoint.clone());
    if (recentScratchPts.length > 6) recentScratchPts.shift();

    // Update bodyGroup world transform for exact GLB raycast snapping
    bodyGroup.updateMatrixWorld(true);
    decInvBody.copy(bodyGroup.matrixWorld).invert();

    decDirLocal.copy(localDir);
    if (decDirLocal.lengthSq() < 1e-4) decDirLocal.set(0, 0, 1);
    else decDirLocal.normalize();

    // Raise hit point slightly from underbody toward actual painted panel band
    const targetY = THREE.MathUtils.clamp(
      localPoint.y > 0.20 ? localPoint.y : spec.beltHeight * 0.55,
      -0.08,
      Math.max(0.32, spec.roofHeight - 0.14)
    );

    // Filter out thin overhanging parts (mirrors, wings, spoilers, badges) so decals sit strictly on solid body panels
    const targets: THREE.Object3D[] = glbModel
      ? glbModel.deformMeshes
          .map((d) => d.mesh)
          .filter((m) => m.visible && !/mirror|spoiler|wing|antenna|wiper|emblem|badge|logo|handle|exhaust|pipe|plate|grille/i.test(m.name))
      : [bodyMesh];

    let snapped = false;
    const tryRaycast = (origL: THREE.Vector3, dirL: THREE.Vector3): boolean => {
      decOriginWorld.copy(origL).applyMatrix4(bodyGroup.matrixWorld);
      decDirWorld.copy(dirL).transformDirection(bodyGroup.matrixWorld).normalize();
      scratchRaycaster.set(decOriginWorld, decDirWorld);
      const hits = scratchRaycaster.intersectObjects(targets, false);
      if (hits.length === 0) return false;
      const hit = hits[0];
      decHitLocal.copy(hit.point).applyMatrix4(decInvBody);
      if (hit.face) {
        decNormalMat.getNormalMatrix(hit.object.matrixWorld);
        decNormLocal.copy(hit.face.normal).applyMatrix3(decNormalMat).normalize();
        // Ensure normal faces outward toward incoming impactor
        if (decNormLocal.dot(decDirWorld) > 0) decNormLocal.negate();
        decNormLocal.transformDirection(decInvBody).normalize();
      } else {
        decNormLocal.copy(dirL).negate();
      }
      return true;
    };

    if (targets.length > 0) {
      // Primary inward ray along impact direction
      decOriginLocal.set(localPoint.x, targetY, localPoint.z).addScaledVector(decDirLocal, -1.45);
      snapped = tryRaycast(decOriginLocal, decDirLocal);

      // Multi-height fallback rays aimed toward the car centerline for rounded bumpers/fenders
      if (!snapped) {
        const altYs = [targetY, Math.max(-0.06, targetY - 0.14), Math.min(spec.roofHeight - 0.18, targetY + 0.18)];
        for (let k = 0; k < altYs.length && !snapped; k++) {
          const ay = altYs[k];
          decFallbackTarget.set(0, ay, THREE.MathUtils.clamp(localPoint.z, -hl * 0.68, hl * 0.68));
          decOriginLocal.set(localPoint.x, ay, localPoint.z);
          decDirLocal.subVectors(decFallbackTarget, decOriginLocal);
          if (decDirLocal.lengthSq() > 1e-4) {
            decDirLocal.normalize();
            decOriginLocal.addScaledVector(decDirLocal, -1.15);
            snapped = tryRaycast(decOriginLocal, decDirLocal);
          }
        }
      }
    }

    // Never drop a floating decal onto the rectangular bounding box if no real panel surface was hit
    if (!snapped) return;

    const decal = scratchPool[scratchIdx];
    scratchIdx = (scratchIdx + 1) % MAX_SCRATCH_DECALS;

    const isHeavy = strength > 0.085 || tangentStrength > 0.095;
    if (isScrape) {
      decal.material = isHeavy ? scrapeHeavyMat : scrapeLightMat;
    } else {
      decal.material = isHeavy ? scratchHeavyMat : scratchLightMat;
    }

    // Flush 5mm offset paired with polygonOffset prevents both z-fighting and hovering
    decal.position.copy(decHitLocal).addScaledVector(decNormLocal, 0.005);

    // Orient decal: +Z along surface normal, +X along scrape tangent if scraping
    if (isScrape && localTangent) {
      decAxisX.copy(localTangent).addScaledVector(decNormLocal, -localTangent.dot(decNormLocal));
      if (decAxisX.lengthSq() < 1e-4) {
        decUpRef.set(0, 1, 0);
        if (Math.abs(decNormLocal.dot(decUpRef)) > 0.9) decUpRef.set(0, 0, 1);
        decAxisX.crossVectors(decUpRef, decNormLocal);
      }
      decAxisX.normalize();
      decAxisY.crossVectors(decNormLocal, decAxisX).normalize();
      decBasis.makeBasis(decAxisX, decAxisY, decNormLocal);
      decal.quaternion.setFromRotationMatrix(decBasis);
      // Slight natural angle wobble
      decRollQ.setFromAxisAngle(decZAxis, (Math.random() - 0.5) * 0.14);
      decal.quaternion.multiply(decRollQ);

      // Compact streak proportions so curved fenders don't leave edges poking off the panel
      const len = THREE.MathUtils.clamp(0.36 + tangentStrength * 2.8 + Math.random() * 0.16, 0.34, 0.92);
      const thick = THREE.MathUtils.clamp(0.08 + tangentStrength * 0.52 + Math.random() * 0.04, 0.08, 0.20);
      decal.scale.set(len, thick, 1);
    } else {
      decUpRef.set(0, 1, 0);
      if (Math.abs(decNormLocal.dot(decUpRef)) > 0.9) decUpRef.set(0, 0, 1);
      decAxisX.crossVectors(decUpRef, decNormLocal).normalize();
      decAxisY.crossVectors(decNormLocal, decAxisX).normalize();
      decBasis.makeBasis(decAxisX, decAxisY, decNormLocal);
      decal.quaternion.setFromRotationMatrix(decBasis);
      decRollQ.setFromAxisAngle(decZAxis, Math.random() * Math.PI * 2);
      decal.quaternion.multiply(decRollQ);

      const wScale = THREE.MathUtils.clamp(0.19 + strength * 1.45 + Math.random() * 0.08, 0.18, 0.52);
      const hScale = wScale * (0.56 + Math.random() * 0.28);
      decal.scale.set(wScale, hScale, 1);
    }

    decal.visible = true;
  };

  const applyProceduralVisibility = (showProcedural: boolean) => {
    for (const child of bodyGroup.children) {
      if (
        child === beamLines ||
        child === fireLight ||
        child === headlightBeam ||
        child === headlightBeam.target ||
        child === scratchGroup ||
        (glbModel && child === glbModel.container)
      ) {
        continue;
      }
      child.visible = showProcedural;
    }
    for (const wg of wheelGroups) {
      wg.visible = showProcedural;
    }
    for (const eg of extraRearSpinGroups) {
      eg.visible = showProcedural;
    }
  };

  if (hasRealCarModel(spec.id)) {
    loadCarModel(effectiveSpec, textures, effectiveSpec.paintColor)
      .then((loaded) => {
        if (!loaded) return;
        if (isDisposed) {
          loaded.disposables.forEach((d) => d.dispose());
          return;
        }
        glbModel = loaded;
        bodyGroup.add(loaded.container);
        // Attach wheels directly to root so tires stay planted flat while body pitches & rolls!
        root.add(loaded.wheelsRoot);
        disposables.push(...loaded.disposables);

        // Wire real GLB emissive materials into lighting system
        for (const m of loaded.headlightMats) headlightMats.push(m);
        for (const m of loaded.taillightMats) taillightMats.push(m);
        for (const m of loaded.blinkerMats) blinkerMats.push(m);

        // Hide procedural body & wheels so only the photorealistic GLB shows
        applyProceduralVisibility(false);

        // Re-apply current day/night lighting state immediately
        setNightLights(currentIsNight);
      })
      .catch(() => {
        // Keep procedural vehicle silently if GLB fails to load
      });
  }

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
    const maxDeform = bs === 'bus' ? 1.4 : 0.92;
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

      const foldWave = Math.sin(bz * 8.2 + bx * 3.8 + localPoint.z * 5.2);
      const sharpNoise = Math.sin(i * 12.9898 + localPoint.z * 9.1) * 0.048;
      const crinkle = (sharpNoise + foldWave * 0.052) * falloff * Math.min(1.6, strength * 2.6);

      let deltaX = localDir.x * strength * falloff + tx * tangentStrength * falloff * 0.6 + crinkle;
      let deltaY = localDir.y * strength * falloff * 0.52 + ty * tangentStrength * falloff * 0.22 + Math.abs(crinkle) * 0.78;
      let deltaZ = localDir.z * strength * falloff + tz * tangentStrength * falloff * 0.6;

      if (isFront && bz < spec.cabinStart + 0.35) {
        if (by > spec.beltHeight - 0.16) {
          const buckleCenter = Math.max(
            0,
            1 - Math.abs(bz - (spec.cabinStart - spec.hoodLength * 0.48)) / Math.max(0.2, spec.hoodLength * 0.58)
          );
          deltaY += Math.abs(strength) * falloff * (0.36 + buckleCenter * 0.58);
        }
        if (Math.abs(bx) > spec.width * 0.28) {
          deltaX += Math.sign(bx) * Math.abs(localDir.z) * strength * falloff * 0.26;
        }
      }
      if (isRear && bz > spec.cabinEnd - 0.25) {
        if (by > spec.beltHeight - 0.14) deltaY += Math.abs(strength) * falloff * 0.36;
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

      pos.setXYZ(i, bx + ox + bodyElastic[i * 3], by + oy + bodyElastic[i * 3 + 1], bz + oz + bodyElastic[i * 3 + 2]);

      const damageAmt = Math.min(1, Math.max(dLen / 0.14, tangentStrength * 2.2));
      tmpColor.setRGB(bodyBaseColors[i * 3], bodyBaseColors[i * 3 + 1], bodyBaseColors[i * 3 + 2]);
      tmpColor.lerp(damageAmt > 0.52 ? scrapeDark : bareSteel, Math.max(0.14, damageAmt * 0.88));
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
      const cy = spec.beltHeight + wsH * 0.44;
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

    if (zone === 'left' && !detachedFlags.doorL) {
      doorLMesh.rotation.y = Math.max(-0.55, doorLMesh.rotation.y - strength * 0.65);
      doorLMesh.rotation.z = THREE.MathUtils.clamp(doorLMesh.rotation.z + (Math.random() - 0.5) * 0.14, -0.18, 0.18);
      doorLMesh.position.x = Math.min(-hw * 0.84, doorLMesh.position.x + strength * 0.16);
    }
    if (zone === 'right' && !detachedFlags.doorR) {
      doorRMesh.rotation.y = Math.min(0.55, doorRMesh.rotation.y + strength * 0.65);
      doorRMesh.rotation.z = THREE.MathUtils.clamp(doorRMesh.rotation.z + (Math.random() - 0.5) * 0.14, -0.18, 0.18);
      doorRMesh.position.x = Math.max(hw * 0.84, doorRMesh.position.x - strength * 0.16);
    }
    if (zone === 'front' && !detachedFlags.hood && hoodMesh.visible) {
      hoodMesh.rotation.x = Math.min(0.66, hoodMesh.rotation.x + strength * 0.46);
      hoodMesh.rotation.z = THREE.MathUtils.clamp(hoodMesh.rotation.z + (localPoint.x > 0 ? -1 : 1) * strength * 0.14, -0.22, 0.22);
      hoodMesh.position.y = Math.min(spec.beltHeight + 0.24, hoodMesh.position.y + strength * 0.08);
      hoodMesh.position.z = Math.min(spec.cabinStart - 0.08, hoodMesh.position.z + strength * 0.10);
    }
    if (zone === 'front' && !detachedFlags.frontBumper) {
      frontBumperMesh.rotation.z = THREE.MathUtils.clamp(frontBumperMesh.rotation.z + (Math.random() - 0.5) * 0.18, -0.28, 0.28);
      frontBumperMesh.rotation.y = THREE.MathUtils.clamp(frontBumperMesh.rotation.y + (localPoint.x > 0 ? -1 : 1) * strength * 0.22, -0.30, 0.30);
      frontBumperMesh.position.z += strength * 0.15;
    }
    if (zone === 'rear' && !detachedFlags.trunk && trunkMesh.visible) {
      trunkMesh.rotation.x = Math.max(-0.56, trunkMesh.rotation.x - strength * 0.40);
    }
    if (zone === 'rear' && !detachedFlags.rearBumper) {
      rearBumperMesh.rotation.z = THREE.MathUtils.clamp(rearBumperMesh.rotation.z + (Math.random() - 0.5) * 0.16, -0.24, 0.24);
      rearBumperMesh.position.z -= strength * 0.14;
    }

    // Also deform & articulate the real-world GLB model if loaded
    if (glbModel) {
      const gMaxDeform = bs === 'suv' ? 0.65 : 0.48;
      for (let mIdx = 0; mIdx < glbModel.deformMeshes.length; mIdx++) {
        const dm = glbModel.deformMeshes[mIdx];
        const pos = dm.geo.attributes.position as THREE.BufferAttribute;
        if (!pos) continue;

        tmpPt.copy(localPoint).applyMatrix4(dm.localToMesh);
        tmpDir.copy(localDir).applyMatrix3(dm.dirToMesh).normalize();
        const hasTan = Boolean(localTangent && tangentStrength > 0.012);
        if (hasTan && localTangent) {
          tmpTan.copy(localTangent).applyMatrix3(dm.dirToMesh).normalize();
        }

        // Convert impact radius approximately into mesh-local units
        const scaleApprox = dm.dirToMesh.elements[0] * dm.dirToMesh.elements[0] +
          dm.dirToMesh.elements[1] * dm.dirToMesh.elements[1] +
          dm.dirToMesh.elements[2] * dm.dirToMesh.elements[2];
        const effRad = radius * Math.sqrt(Math.max(0.01, scaleApprox)) * (hasTan ? 1.25 : 1.08);
        const effRadSq = effRad * effRad;
        const scaledStr = strength * Math.sqrt(Math.max(0.01, scaleApprox)) * 0.72;
        const scaledMax = gMaxDeform * Math.sqrt(Math.max(0.01, scaleApprox));

        let meshChanged = false;
        let bp = dm.basePos;
        let df = dm.deform;
        let activePos = pos;

        if (!dm.cloned || !bp || !df) {
          // Quick hit scan on shared geometry before cloning (saves huge startup RAM/CPU!)
          let anyHit = false;
          for (let i = 0; i < pos.count; i++) {
            const dx = pos.getX(i) - tmpPt.x;
            const dy = pos.getY(i) - tmpPt.y;
            const dz = pos.getZ(i) - tmpPt.z;
            if (dx * dx + dy * dy + dz * dz <= effRadSq) {
              anyHit = true;
              break;
            }
          }
          if (!anyHit) continue;
          const clonedGeo = dm.geo.clone();
          dm.geo = clonedGeo;
          dm.mesh.geometry = clonedGeo;
          dm.cloned = true;
          dm.basePos = new Float32Array(clonedGeo.attributes.position.array);
          dm.deform = new Float32Array(clonedGeo.attributes.position.array.length);
          disposables.push(clonedGeo);
          bp = dm.basePos;
          df = dm.deform;
          activePos = clonedGeo.attributes.position as THREE.BufferAttribute;
        }

        for (let i = 0; i < activePos.count; i++) {
          const i3 = i * 3;
          const bx = bp[i3];
          const by = bp[i3 + 1];
          const bz = bp[i3 + 2];
          const dx = bx - tmpPt.x;
          const dy = by - tmpPt.y;
          const dz = bz - tmpPt.z;
          const dSq = dx * dx + dy * dy + dz * dz;
          if (dSq > effRadSq) continue;

          meshChanged = true;
          const t = 1 - Math.sqrt(dSq) / effRad;
          const falloff = t * t;
          const crinkle = Math.sin(bz * 11.0 + bx * 5.0 + i * 0.13) * 0.032 * falloff * Math.min(1.5, scaledStr * 2.2);

          let nx = df[i3] + tmpDir.x * scaledStr * falloff + crinkle;
          let ny = df[i3 + 1] + tmpDir.y * scaledStr * falloff * 0.55 + Math.abs(crinkle) * 0.75;
          let nz = df[i3 + 2] + tmpDir.z * scaledStr * falloff;
          if (hasTan) {
            nx += tmpTan.x * tangentStrength * falloff * 0.25;
            nz += tmpTan.z * tangentStrength * falloff * 0.25;
          }

          const dLen = Math.hypot(nx, ny, nz);
          if (dLen > scaledMax) {
            const sc = scaledMax / dLen;
            nx *= sc;
            ny *= sc;
            nz *= sc;
          }

          df[i3] = nx;
          df[i3 + 1] = ny;
          df[i3 + 2] = nz;
          activePos.setXYZ(i, bx + nx, by + ny, bz + nz);
        }

        if (meshChanged) {
          glbHasDeformed = true;
          glbDeformedSet.add(mIdx);
          activePos.needsUpdate = true;
          dm.geo.computeVertexNormals();
        }
      }

      // Articulate real GLB hood, doors, and swan-neck wing on impacts
      if (zone === 'front' && glbModel.hoodPart && !detachedFlags.hood) {
        const hp = glbModel.hoodPart;
        hp.obj.rotation.x = THREE.MathUtils.clamp(hp.obj.rotation.x - strength * 0.36, hp.restRot.x - 0.52, hp.restRot.x + 0.52);
        hp.obj.rotation.z = THREE.MathUtils.clamp(hp.obj.rotation.z + (localPoint.x > 0 ? 1 : -1) * strength * 0.08, hp.restRot.z - 0.16, hp.restRot.z + 0.16);
      }
      if (zone === 'left' && glbModel.doorLPart && !detachedFlags.doorL) {
        const dp = glbModel.doorLPart;
        dp.obj.rotation.y = THREE.MathUtils.clamp(dp.obj.rotation.y + strength * 0.42, dp.restRot.y - 0.48, dp.restRot.y + 0.48);
      }
      if (zone === 'right' && glbModel.doorRPart && !detachedFlags.doorR) {
        const dp = glbModel.doorRPart;
        dp.obj.rotation.y = THREE.MathUtils.clamp(dp.obj.rotation.y - strength * 0.42, dp.restRot.y - 0.48, dp.restRot.y + 0.48);
      }
      if (zone === 'rear' && glbModel.wingPart && !detachedFlags.spoiler) {
        const wp = glbModel.wingPart;
        wp.obj.rotation.z = THREE.MathUtils.clamp(wp.obj.rotation.z + (localPoint.x > 0 ? -1 : 1) * strength * 0.14, wp.restRot.z - 0.22, wp.restRot.z + 0.22);
        wp.obj.rotation.x = THREE.MathUtils.clamp(wp.obj.rotation.x + strength * 0.18, wp.restRot.x - 0.28, wp.restRot.x + 0.28);
      }

      if (zone === 'glass' || zone === 'roof' || (zone === 'front' && strength > 0.22)) {
        for (const gm of glbModel.glassMeshes) {
          gm.mesh.material = crackedMat;
        }
      }
    }

    // Push previously stamped decals inward along with any dent beneath them so old scratches never float
    const moveScale = glbModel ? 0.72 : 1.0;
    const effDecRad = radius * 1.15;
    for (let i = 0; i < scratchPool.length; i++) {
      const dm = scratchPool[i];
      if (!dm.visible) continue;
      const dist = dm.position.distanceTo(localPoint);
      if (dist < effDecRad) {
        const t = 1 - dist / effDecRad;
        const falloff = t * t * moveScale;
        dm.position.addScaledVector(localDir, strength * falloff);
      }
    }

    // Stamp new scratch/scrape decal AFTER procedural + GLB vertex deformation so it hugs the crushed panel
    stampScratchDecal(localPoint, localDir, strength, localTangent, tangentStrength);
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
    if (maxEnergy < 0.0025) bodyNeedsElasticStep = false;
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
        m.emissiveIntensity = 1.65;
      } else if (braking) {
        m.emissive.setHex(0xff1e1e);
        m.emissiveIntensity = 2.8;
      } else {
        m.emissive.setHex(0xc91a1a);
        m.emissiveIntensity = 0.75;
      }
    }
  };

  const setHazardLights = (on: boolean) => {
    for (const m of blinkerMats) {
      m.emissiveIntensity = on ? 3.2 : 0;
    }
    leftSignalGroup.visible = on;
    rightSignalGroup.visible = on;
  };

  const setTurnSignals = (leftOn: boolean, rightOn: boolean) => {
    leftSignalGroup.visible = leftOn;
    rightSignalGroup.visible = rightOn;
    const both = leftOn && rightOn;
    for (const m of blinkerMats) {
      m.emissiveIntensity = both ? 3.2 : 0;
    }
  };

  const setNightLights = (isNight: boolean) => {
    currentIsNight = isNight;
    headlightBeam.visible = isNight;
    headlightBeam.intensity = isNight ? 24 : 0;
    headlightMats.forEach((m) => (m.emissiveIntensity = isNight ? 4.2 : 1.35));
  };

  const setShowBeams = (show: boolean) => {
    beamLines.visible = show;
    if (show) updateBeamGeometry();
  };

  const syncFromPhysics = (
    wheelComp: number[],
    steerAngle: number,
    wheelSpin: number,
    wheelToeBend: number[],
    wheelCamberBend: number[],
    detached: boolean[]
  ) => {
    if (!glbModel) return;

    // Steer the real interior steering wheel
    if (glbModel.steeringWheel) {
      glbModel.steeringWheel.obj.rotation.copy(glbModel.steeringWheel.restRot);
      glbModel.steeringWheel.obj.rotateZ(-steerAngle * 3.2);
    }

    // All 4 GLB wheels live in root-aligned wheelsRoot (+X right, +Y up, -Z forward)
    // centered precisely on each tire's mathematical hub!
    for (let i = 0; i < 4; i++) {
      const gw = glbModel.wheels[i];
      if (!gw) continue;

      gw.steerPivot.visible = !detached[i];
      if (!gw.steerPivot.visible) continue;

      gw.steerPivot.position.y = gw.restY + wheelComp[i] * 0.48;
      gw.steerPivot.rotation.set(
        0,
        (i < 2 ? steerAngle : 0) + wheelToeBend[i],
        wheelCamberBend[i]
      );
      // Forward motion increases wheelSpin; negative rotation around +X rolls top toward -Z (forward)
      gw.spinPivot.rotation.x = -wheelSpin;
    }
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
    hoodMesh.visible = bs !== 'bus';
    hoodMesh.rotation.set(0, 0, 0);
    hoodMesh.position.set(0, spec.beltHeight + 0.02, hoodRestZ);
    trunkMesh.visible = bs !== 'bus' && bs !== 'van' && bs !== 'semi' && bs !== 'truck';
    trunkMesh.rotation.set(0, 0, 0);
    trunkMesh.position.set(0, spec.beltHeight + 0.01, trunkRestZ);
    doorLMesh.visible = true;
    doorLMesh.rotation.set(0, 0, 0);
    doorLMesh.position.set(-hw - 0.005, doorRestY, doorRestZ);
    doorRMesh.visible = true;
    doorRMesh.rotation.set(0, 0, 0);
    doorRMesh.position.set(hw + 0.005, doorRestY, doorRestZ);
    frontBumperMesh.visible = true;
    frontBumperMesh.rotation.set(0, 0, 0);
    frontBumperMesh.position.set(0, fbRestY, -hl - 0.01);
    rearBumperMesh.visible = true;
    rearBumperMesh.rotation.set(0, 0, 0);
    rearBumperMesh.position.set(0, fbRestY, hl + 0.01);
    if (spoilerMesh) spoilerMesh.visible = true;
    wheelGroups.forEach((wg) => {
      wg.visible = true;
      wg.rotation.set(0, 0, 0);
    });
    headlightMats.forEach((m) => (m.emissiveIntensity = 1.35));
    fireLight.visible = false;
    fireLight.intensity = 0;
    detachedFlags.hood = false;
    detachedFlags.trunk = false;
    detachedFlags.doorL = false;
    detachedFlags.doorR = false;
    detachedFlags.frontBumper = false;
    detachedFlags.rearBumper = false;
    detachedFlags.spoiler = false;
    detachedFlags.wheels = [false, false, false, false];

    // Clear all scratch & scrape decals back to showroom paint
    for (let i = 0; i < scratchPool.length; i++) {
      scratchPool[i].visible = false;
    }
    scratchIdx = 0;
    lastScratchAt = 0;
    recentScratchPts.length = 0;

    if (glbModel) {
      applyProceduralVisibility(false);
      if (glbHasDeformed) {
        glbDeformedSet.forEach((mIdx) => {
          const dm = glbModel!.deformMeshes[mIdx];
          if (!dm || !dm.cloned || !dm.basePos || !dm.deform) return;
          dm.deform.fill(0);
          const pos = dm.geo.attributes.position as THREE.BufferAttribute;
          pos.array.set(dm.basePos);
          pos.needsUpdate = true;
          dm.geo.computeVertexNormals();
        });
        glbDeformedSet.clear();
        glbHasDeformed = false;
      }
      if (glbModel.hoodPart) {
        glbModel.hoodPart.obj.position.copy(glbModel.hoodPart.restPos);
        glbModel.hoodPart.obj.rotation.copy(glbModel.hoodPart.restRot);
        glbModel.hoodPart.obj.visible = true;
      }
      if (glbModel.doorLPart) {
        glbModel.doorLPart.obj.position.copy(glbModel.doorLPart.restPos);
        glbModel.doorLPart.obj.rotation.copy(glbModel.doorLPart.restRot);
        glbModel.doorLPart.obj.visible = true;
      }
      if (glbModel.doorRPart) {
        glbModel.doorRPart.obj.position.copy(glbModel.doorRPart.restPos);
        glbModel.doorRPart.obj.rotation.copy(glbModel.doorRPart.restRot);
        glbModel.doorRPart.obj.visible = true;
      }
      if (glbModel.wingPart) {
        glbModel.wingPart.obj.position.copy(glbModel.wingPart.restPos);
        glbModel.wingPart.obj.rotation.copy(glbModel.wingPart.restRot);
        glbModel.wingPart.obj.visible = true;
      }
      for (const gm of glbModel.glassMeshes) {
        gm.mesh.material = gm.origMat;
      }
      for (const gw of glbModel.wheels) {
        if (!gw) continue;
        gw.steerPivot.visible = true;
        gw.steerPivot.position.set(gw.restX, gw.restY, gw.restZ);
        gw.steerPivot.rotation.set(0, 0, 0);
        gw.spinPivot.rotation.set(0, 0, 0);
      }
      setNightLights(currentIsNight);
    }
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
    setTurnSignals,
    setNightLights,
    setShowBeams,
    syncFromPhysics,
    resetVisual,
    dispose() {
      isDisposed = true;
      disposables.forEach((d) => d.dispose());
    },
  };
}
