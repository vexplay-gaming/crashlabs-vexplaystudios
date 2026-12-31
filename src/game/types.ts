export type VehicleType =
  | 'hatch'
  | 'sedan'
  | 'coupe'
  | 'muscle'
  | 'rally'
  | 'suv'
  | 'truck'
  | 'van'
  | 'bus'
  | 'semi';

export const VEHICLE_ORDER: VehicleType[] = [
  'hatch',
  'sedan',
  'coupe',
  'muscle',
  'rally',
  'suv',
  'truck',
  'van',
  'bus',
  'semi',
];

export type CameraMode = 'chase' | 'orbit' | 'hood' | 'interior' | 'bumper' | 'impact';
export type TrafficMode = 'parked' | 'pileup' | 'headon' | 'traffic' | 'pursuit';
export type MapId = 'desert' | 'grid';
export type TimeOfDay = 'day' | 'sunset' | 'night';
export type EngineSoundType = 'i4' | 'turbo' | 'v6' | 'v8' | 'diesel';

export interface VehicleSpec {
  id: VehicleType;
  label: string;
  category: string;
  sound: EngineSoundType;
  mass: number;
  width: number;
  height: number;
  length: number;
  wheelRadius: number;
  wheelWidth: number;
  wheelBase: number;
  trackWidth: number;
  suspensionRest: number;
  suspensionStiffness: number;
  suspensionDamping: number;
  engineForce: number;
  brakeForce: number;
  maxSpeed: number; // m/s
  steerAngleMax: number;
  drivetrain: 'RWD' | 'AWD' | 'FWD';
  cgHeight: number;
  paintColor: number;
  accentColor: number;
  hoodLength: number;
  cabinStart: number; // relative to center Z (-front, +rear)
  cabinEnd: number;
  roofHeight: number;
  beltHeight: number;
  clearance: number;
  dualRearAxle?: boolean;
  bodyStyle: 'hatch' | 'sedan' | 'coupe' | 'muscle' | 'rally' | 'suv' | 'truck' | 'van' | 'bus' | 'semi';
}

export const VEHICLE_SPECS: Record<VehicleType, VehicleSpec> = {
  hatch: {
    id: 'hatch',
    label: 'Compact Hatch',
    category: 'Compact',
    sound: 'i4',
    mass: 1120,
    width: 2.02,
    height: 1.44,
    length: 3.92,
    wheelRadius: 0.31,
    wheelWidth: 0.24,
    wheelBase: 2.48,
    trackWidth: 1.78,
    suspensionRest: 0.36,
    suspensionStiffness: 34000,
    suspensionDamping: 4100,
    engineForce: 7900,
    brakeForce: 13800,
    maxSpeed: 54,
    steerAngleMax: 0.62,
    drivetrain: 'FWD',
    cgHeight: 0.48,
    paintColor: 0x26998a,
    accentColor: 0x22262c,
    hoodLength: 1.04,
    cabinStart: -0.92,
    cabinEnd: 1.74,
    roofHeight: 0.84,
    beltHeight: 0.28,
    clearance: 0.20,
    bodyStyle: 'hatch',
  },
  sedan: {
    id: 'sedan',
    label: 'City Sedan',
    category: 'Sedan',
    sound: 'i4',
    mass: 1620,
    width: 2.16,
    height: 1.44,
    length: 4.64,
    wheelRadius: 0.35,
    wheelWidth: 0.30,
    wheelBase: 2.82,
    trackWidth: 1.92,
    suspensionRest: 0.42,
    suspensionStiffness: 44000,
    suspensionDamping: 5100,
    engineForce: 11200,
    brakeForce: 17400,
    maxSpeed: 64,
    steerAngleMax: 0.58,
    drivetrain: 'AWD',
    cgHeight: 0.52,
    paintColor: 0x2f5f8f,
    accentColor: 0x262c34,
    hoodLength: 1.32,
    cabinStart: -0.98,
    cabinEnd: 1.18,
    roofHeight: 0.80,
    beltHeight: 0.30,
    clearance: 0.23,
    bodyStyle: 'sedan',
  },
  coupe: {
    id: 'coupe',
    label: 'GT Coupe',
    category: 'Sports',
    sound: 'v6',
    mass: 1380,
    width: 2.18,
    height: 1.30,
    length: 4.38,
    wheelRadius: 0.34,
    wheelWidth: 0.34,
    wheelBase: 2.66,
    trackWidth: 1.94,
    suspensionRest: 0.38,
    suspensionStiffness: 42000,
    suspensionDamping: 4600,
    engineForce: 12400,
    brakeForce: 17200,
    maxSpeed: 76,
    steerAngleMax: 0.56,
    drivetrain: 'RWD',
    cgHeight: 0.44,
    paintColor: 0xc9312b,
    accentColor: 0x1c2026,
    hoodLength: 1.48,
    cabinStart: -0.78,
    cabinEnd: 1.05,
    roofHeight: 0.66,
    beltHeight: 0.24,
    clearance: 0.20,
    bodyStyle: 'coupe',
  },
  muscle: {
    id: 'muscle',
    label: 'V8 Muscle',
    category: 'Muscle',
    sound: 'v8',
    mass: 1780,
    width: 2.24,
    height: 1.36,
    length: 4.86,
    wheelRadius: 0.36,
    wheelWidth: 0.36,
    wheelBase: 2.86,
    trackWidth: 1.98,
    suspensionRest: 0.40,
    suspensionStiffness: 46000,
    suspensionDamping: 4900,
    engineForce: 16200,
    brakeForce: 18500,
    maxSpeed: 74,
    steerAngleMax: 0.54,
    drivetrain: 'RWD',
    cgHeight: 0.48,
    paintColor: 0xd95f18,
    accentColor: 0x14161a,
    hoodLength: 1.76,
    cabinStart: -0.66,
    cabinEnd: 1.18,
    roofHeight: 0.72,
    beltHeight: 0.28,
    clearance: 0.22,
    bodyStyle: 'muscle',
  },
  rally: {
    id: 'rally',
    label: 'Rally Turbo',
    category: 'Rally',
    sound: 'turbo',
    mass: 1260,
    width: 2.18,
    height: 1.42,
    length: 4.28,
    wheelRadius: 0.34,
    wheelWidth: 0.32,
    wheelBase: 2.58,
    trackWidth: 1.96,
    suspensionRest: 0.48,
    suspensionStiffness: 38000,
    suspensionDamping: 4800,
    engineForce: 13800,
    brakeForce: 18000,
    maxSpeed: 68,
    steerAngleMax: 0.62,
    drivetrain: 'AWD',
    cgHeight: 0.47,
    paintColor: 0x1a5fd1,
    accentColor: 0xe3b127,
    hoodLength: 1.24,
    cabinStart: -0.88,
    cabinEnd: 1.38,
    roofHeight: 0.80,
    beltHeight: 0.29,
    clearance: 0.28,
    bodyStyle: 'rally',
  },
  suv: {
    id: 'suv',
    label: 'Trail SUV',
    category: 'Off-Road',
    sound: 'v8',
    mass: 2320,
    width: 2.30,
    height: 1.88,
    length: 4.92,
    wheelRadius: 0.44,
    wheelWidth: 0.36,
    wheelBase: 2.94,
    trackWidth: 2.02,
    suspensionRest: 0.56,
    suspensionStiffness: 52000,
    suspensionDamping: 6200,
    engineForce: 16400,
    brakeForce: 21500,
    maxSpeed: 54,
    steerAngleMax: 0.55,
    drivetrain: 'AWD',
    cgHeight: 0.72,
    paintColor: 0x2f6a45,
    accentColor: 0x1e2226,
    hoodLength: 1.32,
    cabinStart: -1.12,
    cabinEnd: 2.18,
    roofHeight: 1.12,
    beltHeight: 0.46,
    clearance: 0.36,
    bodyStyle: 'suv',
  },
  truck: {
    id: 'truck',
    label: 'Pickup Truck',
    category: 'Utility',
    sound: 'v8',
    mass: 2550,
    width: 2.38,
    height: 1.84,
    length: 5.26,
    wheelRadius: 0.44,
    wheelWidth: 0.38,
    wheelBase: 3.24,
    trackWidth: 2.10,
    suspensionRest: 0.54,
    suspensionStiffness: 62000,
    suspensionDamping: 7200,
    engineForce: 18200,
    brakeForce: 23000,
    maxSpeed: 54,
    steerAngleMax: 0.52,
    drivetrain: 'AWD',
    cgHeight: 0.68,
    paintColor: 0xd98a1c,
    accentColor: 0x1a1e24,
    hoodLength: 1.38,
    cabinStart: -1.16,
    cabinEnd: 0.65,
    roofHeight: 1.06,
    beltHeight: 0.46,
    clearance: 0.34,
    bodyStyle: 'truck',
  },
  van: {
    id: 'van',
    label: 'Cargo Van',
    category: 'Commercial',
    sound: 'diesel',
    mass: 2840,
    width: 2.36,
    height: 2.28,
    length: 5.44,
    wheelRadius: 0.40,
    wheelWidth: 0.30,
    wheelBase: 3.36,
    trackWidth: 2.08,
    suspensionRest: 0.50,
    suspensionStiffness: 66000,
    suspensionDamping: 7800,
    engineForce: 16200,
    brakeForce: 24500,
    maxSpeed: 48,
    steerAngleMax: 0.54,
    drivetrain: 'RWD',
    cgHeight: 0.86,
    paintColor: 0xd9dee4,
    accentColor: 0x262b32,
    hoodLength: 0.90,
    cabinStart: -1.80,
    cabinEnd: 2.52,
    roofHeight: 1.56,
    beltHeight: 0.64,
    clearance: 0.28,
    bodyStyle: 'van',
  },
  bus: {
    id: 'bus',
    label: 'City Bus',
    category: 'Heavy',
    sound: 'diesel',
    mass: 10800,
    width: 2.66,
    height: 3.05,
    length: 10.60,
    wheelRadius: 0.54,
    wheelWidth: 0.38,
    wheelBase: 6.20,
    trackWidth: 2.34,
    suspensionRest: 0.58,
    suspensionStiffness: 240000,
    suspensionDamping: 26000,
    engineForce: 48000,
    brakeForce: 72000,
    maxSpeed: 38,
    steerAngleMax: 0.50,
    drivetrain: 'RWD',
    cgHeight: 1.15,
    paintColor: 0xdba822,
    accentColor: 0x212730,
    hoodLength: 0.52,
    cabinStart: -4.78,
    cabinEnd: 5.05,
    roofHeight: 2.15,
    beltHeight: 0.88,
    clearance: 0.34,
    bodyStyle: 'bus',
  },
  semi: {
    id: 'semi',
    label: 'Heavy Semi',
    category: 'Heavy',
    sound: 'diesel',
    mass: 8400,
    width: 2.68,
    height: 3.35,
    length: 7.45,
    wheelRadius: 0.56,
    wheelWidth: 0.42,
    wheelBase: 4.70,
    trackWidth: 2.36,
    suspensionRest: 0.62,
    suspensionStiffness: 210000,
    suspensionDamping: 22000,
    engineForce: 54000,
    brakeForce: 68000,
    maxSpeed: 44,
    steerAngleMax: 0.48,
    drivetrain: 'RWD',
    cgHeight: 1.18,
    paintColor: 0x224a78,
    accentColor: 0xc2c9d1,
    hoodLength: 2.10,
    cabinStart: -1.62,
    cabinEnd: 1.10,
    roofHeight: 2.48,
    beltHeight: 0.92,
    clearance: 0.40,
    dualRearAxle: true,
    bodyStyle: 'semi',
  },
};

export interface DamageZones {
  front: number; // 0 = pristine, 1 = destroyed
  rear: number;
  left: number;
  right: number;
  roof: number;
  engine: number;
  glass: number;
  wheels: [number, number, number, number]; // FL, FR, RL, RR
}

export type SurfaceType = 'tarmac' | 'wet' | 'gravel' | 'ice' | 'sand' | 'steel';

export interface SurfaceInfo {
  height: number;
  nx: number;
  ny: number;
  nz: number;
  surface: SurfaceType;
  friction: number;
  rollingDrag: number;
}

export interface HudSnapshot {
  speedKmh: number;
  rpmRatio: number;
  gear: string;
  impacts: number;
  peakG: number;
  bestG: number;
  damage: DamageZones;
  wheelsDetached: [boolean, boolean, boolean, boolean];
  partsDetached: number;
  integrityPct: number;
  onFire: boolean;
  engineStalled: boolean;
  flipped: boolean;
  hazardsOn: boolean;
  lastImpactG: number;
  lastImpactSpeedKmh: number;
  lastImpactZone: string;
  lastImpactAt: number; // performance.now timestamp
  timeScale: number;
  showBeams: boolean;
  surface: SurfaceType;
  longG: number;
  latG: number;
  driftAngleDeg: number;
  wheelLoads: [number, number, number, number];
  wheelSlips: [number, number, number, number];
  drivetrain: 'RWD' | 'AWD' | 'FWD';
  tcEnabled: boolean;
  absEnabled: boolean;
  manualGearbox: boolean;
  pitchDeg: number;
  rollDeg: number;
  chassisFlexPct: number;
  trafficMode: TrafficMode;
  cameraMode: CameraMode;
  mapId: MapId;
  timeOfDay: TimeOfDay;
  vehicleType: VehicleType;
  gamepadConnected: boolean;
  gamepadName: string;
}

export interface ControlInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1..1 (left negative, right positive)
  handbrake: boolean;
}

export interface StaticBoxCollider {
  id: string;
  cx: number;
  cy: number;
  cz: number;
  hx: number;
  hy: number;
  hz: number;
  rotY: number;
  friction: number;
  restitution: number;
  kind: 'wall' | 'barrier' | 'pillar' | 'building' | 'fence' | 'bollard';
}

export interface DynamicPropData {
  id: number;
  kind: 'barrel' | 'cone' | 'crate';
  radius: number;
  height: number;
  mass: number;
  color: number;
}
