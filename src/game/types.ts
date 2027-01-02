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
  'rally',
  'suv',
  'bus',
];

export type CameraMode = 'chase' | 'orbit' | 'hood' | 'interior' | 'bumper' | 'impact';
export type TrafficMode = 'parked' | 'pileup' | 'headon' | 'traffic' | 'pursuit' | 'mayhem';
export type MapId = 'desert' | 'grid' | 'motorway' | 'gauntlet';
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
    label: 'Tata Altroz',
    category: 'Hot Hatch',
    sound: 'i4',
    mass: 1415,
    width: 1.92,
    height: 1.46,
    length: 4.29,
    wheelRadius: 0.32,
    wheelWidth: 0.24,
    wheelBase: 2.63,
    trackWidth: 1.66,
    suspensionRest: 0.36,
    suspensionStiffness: 39000,
    suspensionDamping: 4600,
    engineForce: 9600,
    brakeForce: 15800,
    maxSpeed: 69,
    steerAngleMax: 0.62,
    drivetrain: 'FWD',
    cgHeight: 0.49,
    paintColor: 0xbd1e24, // Kings Red Metallic
    accentColor: 0x181b20,
    hoodLength: 1.12,
    cabinStart: -0.98,
    cabinEnd: 1.88,
    roofHeight: 0.84,
    beltHeight: 0.28,
    clearance: 0.18,
    bodyStyle: 'hatch',
  },
  sedan: {
    id: 'sedan',
    label: 'Audi S4 B8.5',
    category: 'Sport Sedan',
    sound: 'v6',
    mass: 1730,
    width: 2.04,
    height: 1.43,
    length: 4.79,
    wheelRadius: 0.34,
    wheelWidth: 0.28,
    wheelBase: 2.86,
    trackWidth: 1.78,
    suspensionRest: 0.38,
    suspensionStiffness: 48000,
    suspensionDamping: 5500,
    engineForce: 13800,
    brakeForce: 19600,
    maxSpeed: 80,
    steerAngleMax: 0.58,
    drivetrain: 'AWD',
    cgHeight: 0.49,
    paintColor: 0x16345e, // Midnight Metallic Blue
    accentColor: 0x16191e,
    hoodLength: 1.46,
    cabinStart: -0.92,
    cabinEnd: 1.24,
    roofHeight: 0.78,
    beltHeight: 0.28,
    clearance: 0.19,
    bodyStyle: 'sedan',
  },
  coupe: {
    id: 'coupe',
    label: 'Porsche 911 GT3 RS',
    category: 'Supercar',
    sound: 'v6',
    mass: 1435,
    width: 2.02,
    height: 1.28,
    length: 4.57,
    wheelRadius: 0.34,
    wheelWidth: 0.32,
    wheelBase: 2.46,
    trackWidth: 1.78,
    suspensionRest: 0.34,
    suspensionStiffness: 47000,
    suspensionDamping: 5200,
    engineForce: 14200,
    brakeForce: 20400,
    maxSpeed: 88,
    steerAngleMax: 0.56,
    drivetrain: 'RWD',
    cgHeight: 0.42,
    paintColor: 0x1b3d28, // Oak Green Metallic (matches user GT3 reference)
    accentColor: 0x15181d,
    hoodLength: 1.54,
    cabinStart: -0.76,
    cabinEnd: 1.12,
    roofHeight: 0.65,
    beltHeight: 0.22,
    clearance: 0.16,
    bodyStyle: 'coupe',
  },
  muscle: {
    id: 'muscle',
    label: 'Ford Mustang GT',
    category: 'Muscle',
    sound: 'v8',
    mass: 1892,
    width: 2.08,
    height: 1.38,
    length: 4.81,
    wheelRadius: 0.35,
    wheelWidth: 0.34,
    wheelBase: 2.72,
    trackWidth: 1.82,
    suspensionRest: 0.38,
    suspensionStiffness: 50000,
    suspensionDamping: 5400,
    engineForce: 17600,
    brakeForce: 21000,
    maxSpeed: 82,
    steerAngleMax: 0.54,
    drivetrain: 'RWD',
    cgHeight: 0.48,
    paintColor: 0xc41e25, // Race Red
    accentColor: 0xf4f6f9,
    hoodLength: 1.78,
    cabinStart: -0.62,
    cabinEnd: 1.24,
    roofHeight: 0.72,
    beltHeight: 0.27,
    clearance: 0.19,
    bodyStyle: 'muscle',
  },
  rally: {
    id: 'rally',
    label: 'BMW M3 E30',
    category: 'Rally / DTM',
    sound: 'turbo',
    mass: 1540,
    width: 1.98,
    height: 1.47,
    length: 4.59,
    wheelRadius: 0.33,
    wheelWidth: 0.28,
    wheelBase: 2.65,
    trackWidth: 1.74,
    suspensionRest: 0.46,
    suspensionStiffness: 43000,
    suspensionDamping: 5200,
    engineForce: 14600,
    brakeForce: 19200,
    maxSpeed: 74,
    steerAngleMax: 0.62,
    drivetrain: 'AWD',
    cgHeight: 0.48,
    paintColor: 0xc7261e, // Zinnoberrot Red
    accentColor: 0xd9a82b,
    hoodLength: 1.36,
    cabinStart: -0.88,
    cabinEnd: 1.26,
    roofHeight: 0.80,
    beltHeight: 0.29,
    clearance: 0.25,
    bodyStyle: 'rally',
  },
  suv: {
    id: 'suv',
    label: 'AMG G 63',
    category: 'Luxury SUV',
    sound: 'v8',
    mass: 2485,
    width: 2.12,
    height: 1.96,
    length: 4.87,
    wheelRadius: 0.42,
    wheelWidth: 0.32,
    wheelBase: 2.89,
    trackWidth: 1.84,
    suspensionRest: 0.54,
    suspensionStiffness: 58000,
    suspensionDamping: 6800,
    engineForce: 18400,
    brakeForce: 23500,
    maxSpeed: 64,
    steerAngleMax: 0.54,
    drivetrain: 'AWD',
    cgHeight: 0.74,
    paintColor: 0x20252c, // Obsidian Black Metallic
    accentColor: 0x9aa3ad,
    hoodLength: 1.34,
    cabinStart: -1.08,
    cabinEnd: 2.14,
    roofHeight: 1.14,
    beltHeight: 0.48,
    clearance: 0.34,
    bodyStyle: 'suv',
  },
  truck: {
    id: 'truck',
    label: 'Jeep Off-Road',
    category: 'Off-Road',
    sound: 'v8',
    mass: 2605,
    width: 2.26,
    height: 1.99,
    length: 5.88,
    wheelRadius: 0.45,
    wheelWidth: 0.36,
    wheelBase: 3.69,
    trackWidth: 1.98,
    suspensionRest: 0.56,
    suspensionStiffness: 64000,
    suspensionDamping: 7400,
    engineForce: 19600,
    brakeForce: 24500,
    maxSpeed: 56,
    steerAngleMax: 0.52,
    drivetrain: 'AWD',
    cgHeight: 0.70,
    paintColor: 0x3b6e3c, // Sarge Green
    accentColor: 0x181b20,
    hoodLength: 1.48,
    cabinStart: -1.36,
    cabinEnd: 0.92,
    roofHeight: 1.14,
    beltHeight: 0.48,
    clearance: 0.36,
    bodyStyle: 'truck',
  },
  van: {
    id: 'van',
    label: 'Sprinter Cargo Van',
    category: 'Commercial',
    sound: 'diesel',
    mass: 2950,
    width: 2.16,
    height: 2.58,
    length: 5.93,
    wheelRadius: 0.39,
    wheelWidth: 0.28,
    wheelBase: 3.67,
    trackWidth: 1.88,
    suspensionRest: 0.50,
    suspensionStiffness: 68000,
    suspensionDamping: 8100,
    engineForce: 16800,
    brakeForce: 25500,
    maxSpeed: 48,
    steerAngleMax: 0.54,
    drivetrain: 'RWD',
    cgHeight: 0.92,
    paintColor: 0xe3e7ec, // Arctic White
    accentColor: 0x20242a,
    hoodLength: 0.94,
    cabinStart: -1.96,
    cabinEnd: 2.74,
    roofHeight: 1.62,
    beltHeight: 0.62,
    clearance: 0.26,
    bodyStyle: 'van',
  },
  bus: {
    id: 'bus',
    label: 'London Double-Decker',
    category: 'Heavy',
    sound: 'diesel',
    mass: 11400,
    width: 2.65,
    height: 4.18,
    length: 10.60,
    wheelRadius: 0.52,
    wheelWidth: 0.36,
    wheelBase: 6.10,
    trackWidth: 2.24,
    suspensionRest: 0.56,
    suspensionStiffness: 250000,
    suspensionDamping: 28000,
    engineForce: 51000,
    brakeForce: 76000,
    maxSpeed: 38,
    steerAngleMax: 0.50,
    drivetrain: 'RWD',
    cgHeight: 1.16,
    paintColor: 0xc81e1e, // Classic London Red
    accentColor: 0x1e242c,
    hoodLength: 0.52,
    cabinStart: -4.78,
    cabinEnd: 5.05,
    roofHeight: 2.18,
    beltHeight: 0.86,
    clearance: 0.32,
    bodyStyle: 'bus',
  },
  semi: {
    id: 'semi',
    label: 'Heavy Cargo Truck',
    category: 'Heavy Truck',
    sound: 'diesel',
    mass: 8600,
    width: 2.59,
    height: 3.45,
    length: 7.75,
    wheelRadius: 0.55,
    wheelWidth: 0.38,
    wheelBase: 4.90,
    trackWidth: 2.28,
    suspensionRest: 0.62,
    suspensionStiffness: 220000,
    suspensionDamping: 24000,
    engineForce: 58000,
    brakeForce: 72000,
    maxSpeed: 46,
    steerAngleMax: 0.48,
    drivetrain: 'RWD',
    cgHeight: 1.18,
    paintColor: 0x183c66, // Patriot Blue
    accentColor: 0xd9e0e8,
    hoodLength: 2.20,
    cabinStart: -1.62,
    cabinEnd: 1.18,
    roofHeight: 2.52,
    beltHeight: 0.90,
    clearance: 0.38,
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

export type FsdIntent = 'off' | 'cruising' | 'lane-change' | 'braking' | 'evading' | 'reversing' | 'stopped';
export type FsdVersion = 'v3' | 'v4' | 'v5';
export type FsdProfile = 'chill' | 'standard' | 'hurry';
export type TurnSignal = 'off' | 'left' | 'right';

export interface FsdDecisionLogEntry {
  timeMs: number;
  intent: FsdIntent;
  reason: string;
  speedKmh: number;
}

export interface FsdRiskLogEntry {
  timeMs: number;
  source: string;
  ttcSec: number;
  clearanceM: number;
}

export interface FsdDiagnosticsSnapshot {
  avgUpdateMs: number;
  peakUpdateMs: number;
  lastUpdateMs: number;
  trackedTraffic: number;
  nearbyObstacles: number;
  roadZone: string;
  activeRampId: string | null;
  laneTargetX: number;
  overtakeState: string;
  minTtcSec: number | null;
  threatCount: number;
  threatSource: string;
  decisionReason: string;
  decisionConfidencePct: number;
  reverseGuardActive: boolean;
  wrapEventsDetected: number;
  hazardMemoryCount: number;
  safetyMarginM: number;
  wallMarginM: number;
  brakingLeadSec: number;
  dodgeAggression: number;
  demoKm: number;
  demoLessons: number;
  profile: FsdProfile;
  signalState: 'none' | 'green' | 'amber' | 'red';
  smoothnessPct: number;
  cornerPacePct: number;
  plannerMode?: string;
  cutInRisk?: boolean;
  idmAccelMs2?: number;
  latGBudget?: number;
  candidatesEvaluated?: number;
  selectedOffsetM?: number;
  decisionLogs: FsdDecisionLogEntry[];
  riskLogs: FsdRiskLogEntry[];
}

export interface FsdLearningHudState {
  active: boolean;
  demoKm: number;
  sessionMeters: number;
  lessonsLearned: number;
  sessionLessons: number;
  brakingLeadSec: number;
  safetyMarginM: number;
  wallMarginM: number;
  dodgeAggression: number;
  pacePct: number;
  smoothnessPct: number;
  cornerPacePct: number;
  suggestedProfile: FsdProfile;
  lastLesson: string;
}

export type NavManeuver =
  | 'none'
  | 'straight'
  | 'slight-left'
  | 'left'
  | 'slight-right'
  | 'right'
  | 'uturn'
  | 'exit-right'
  | 'exit-left'
  | 'merge'
  | 'arrived';

export interface NavSnapshot {
  active: boolean;
  currentRoad: string;
  zoneDetail: string;
  heading: string;
  playerX: number;
  playerZ: number;
  playerYaw: number;
  destinationId: string | null;
  destinationName: string;
  distanceM: number;
  etaSec: number;
  maneuver: NavManeuver;
  instruction: string;
  nextRoad: string;
  targetX: number;
  targetZ: number;
  arrived: boolean;
}

export interface FsdHudState {
  enabled: boolean;
  intent: FsdIntent;
  episodes: number;
  crashesLearned: number;
  nearMisses: number;
  stuckRecoveries: number;
  hazardCells: number;
  cleanKm: number;
  confidencePct: number;
  targetSpeedKmh: number;
  speedLimitKmh: number;
  speedOffsetKmh: number;
  setSpeedKmh: number;
  speedGainPct: number;
  lastLesson: string;
  surfaceCaution: SurfaceType;
  lastDangerSource: string;
  lastDangerSpeedKmh: number;
  sessionCrashes: number;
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
  turnSignal: TurnSignal;
  nearbyRamp: { name: string; kind: 'merge' | 'exit'; distM: number } | null;
  copilotAssist: boolean;
  blindSpotLeft: boolean;
  blindSpotRight: boolean;
  fsdAttentionNudge: boolean;
  turnBlinkOn: boolean;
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
  lowPowerMode: boolean;
  fsd: FsdHudState;
  fsdVersion: FsdVersion;
  fsdProfile: FsdProfile;
  fsdDiagnostics: FsdDiagnosticsSnapshot | null;
  fsdLearning: FsdLearningHudState;
  nav: NavSnapshot;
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
