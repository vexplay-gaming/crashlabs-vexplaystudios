import { FsdProfile } from '../game/types';

export type VisionSourceKind = 'none' | 'video' | 'camera';
export type VisionViewMode = 'ar' | 'twin' | 'split';
export type TwinCameraPreset = 'chase' | 'elevated' | 'top' | 'side';
export type DetectorSource = 'auto' | 'local' | 'gemini';
export type AutoAiIntervalSec = 0 | 4 | 8;

export type VisionObjectClass =
  | 'car'
  | 'truck'
  | 'bus'
  | 'motorcycle'
  | 'bicycle'
  | 'person'
  | 'cone'
  | 'traffic_light'
  | 'stop_sign';

export interface CameraCalibration {
  cameraHeightM: number; // mount height above road (default 1.35m)
  fovDeg: number; // vertical FOV approx or horizontal FOV mapped cleanly (default 72° H-FOV)
  horizonY: number; // normalized [0.25..0.68], default 0.46
  egoSpeedKmh: number; // user/GPS ego speed
  laneWidthM: number; // typical 3.5m
}

export interface RawDetection {
  label: VisionObjectClass;
  xMin: number; // normalized [0..1]
  yMin: number;
  xMax: number;
  yMax: number;
  confidence: number;
  source: 'local' | 'gemini';
  brakeLights?: boolean;
}

export interface TrailPoint {
  xM: number;
  zM: number;
}

export interface TrackedObject {
  id: number;
  label: VisionObjectClass;
  source: 'local' | 'gemini';
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  confidence: number;
  xM: number; // lateral offset relative to ego centerline (+right, -left)
  zM: number; // forward distance from ego bumper (positive = ahead)
  widthM: number;
  lengthM: number;
  heightM: number;
  vxMs: number; // lateral velocity (+moving right)
  vzMs: number; // relative longitudinal velocity (-approaching, +pulling away)
  ttcSec: number | null;
  cutInRisk: boolean;
  threatLevel: 'none' | 'low' | 'medium' | 'high';
  brakeLights: boolean;
  ageFrames: number;
  missedFrames: number;
  history: TrailPoint[];
  predicted: TrailPoint[]; // future 0..2.4s in ego-relative coordinates
}

export interface LaneEstimate {
  detected: boolean;
  confidence: number; // 0..1
  horizonY: number; // normalized [0..1]
  leftBottomX: number; // normalized [0..1] at frame bottom y=1
  rightBottomX: number; // normalized [0..1] at frame bottom y=1
  vanishX: number; // normalized [0..1] vanishing point X
  laneOffsetM: number; // estimated ego offset from lane center (+right, -left)
  curvature: number; // approx 1/m (+curving right, -curving left)
}

export interface SceneHazard {
  label: string;
  severity: 'low' | 'medium' | 'high';
  location: 'left' | 'center' | 'right';
}

export interface GeminiSceneObject {
  label: 'car' | 'truck' | 'bus' | 'motorcycle' | 'bicycle' | 'person' | 'cone' | 'traffic_light';
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  confidence: number;
  brakeLights?: boolean;
}

export interface GeminiSceneAnalysis {
  trafficLight: 'none' | 'red' | 'amber' | 'green';
  stopSign: boolean;
  crosswalk: boolean;
  constructionZone: boolean;
  roadCondition: 'dry' | 'wet' | 'snow_ice' | 'night' | 'fog' | 'unknown';
  speedLimitKmh: number;
  laneCount: number;
  egoLaneIndex: number;
  recommendedAction: 'proceed' | 'slow_down' | 'stop' | 'yield' | 'change_left' | 'change_right';
  sceneSummary: string;
  hazards: SceneHazard[];
  objects: GeminiSceneObject[];
}

export interface GpsSpeedSample {
  timeSec: number;
  speedKmh: number;
  steeringDeg?: number;
}

export interface ShadowTrajectoryPoint {
  xM: number; // ego-relative lateral (+right)
  zM: number; // ego-relative forward (+ahead)
}

export interface ShadowTrajectoryCandidate {
  id: number;
  offsetM: number;
  cost: number;
  blocked: boolean;
  selected: boolean;
  points: ShadowTrajectoryPoint[];
}

export interface ShadowPlanOutput {
  steerDeg: number;
  profile: FsdProfile;
  plannerMode: 'quintic-follow' | 'quintic-yield' | 'quintic-nudge' | 'quintic-stop' | 'quintic-cruise';
  candidates: ShadowTrajectoryCandidate[];
  selectedOffsetM: number;
  idmAccelMs2: number;
  targetSpeedKmh: number;
  effectiveLimitKmh: number;
  stopBarDistM: number | null;
  stopReason: 'none' | 'red-light' | 'amber-light' | 'stop-sign' | 'lead-vehicle' | 'crosswalk';
  cutInRisk: boolean;
  cutInId: number | null;
  leadId: number | null;
  leadDistM: number | null;
  leadTtcSec: number | null;
  latGBudget: number;
  signalPhase: 'none' | 'red' | 'amber' | 'green';
  shadowAgreementPct: number; // how closely current human speed aligns with FSD 5.0 target
  recommendedAction: string;
  decisionReason: string;
  signalIntent: 'off' | 'left' | 'right';
  perceptionQualityPct: number;
  predictionQualityPct: number;
  decisionQualityPct: number;
  sourceAgreementPct: number;
  blockedCandidates: number;
}

export interface ShadowTelemetry {
  detectorReady: boolean;
  detectorLoading: boolean;
  detectorFps: number;
  trackedCount: number;
  laneConfidencePct: number;
  laneCurvature: number;
  egoSpeedKmh: number;
  humanSteeringDeg: number | null;
  aiLatencyMs: number | null;
  aiError: string | null;
  aiLastAtMs: number | null;
  plan: ShadowPlanOutput;
}

export const DEFAULT_CALIBRATION: CameraCalibration = {
  cameraHeightM: 1.35,
  fovDeg: 72,
  horizonY: 0.46,
  egoSpeedKmh: 50,
  laneWidthM: 3.5,
};

export const CLASS_DIMENSIONS: Record<VisionObjectClass, { w: number; l: number; h: number; color: string; hex: number }> = {
  car: { w: 1.9, l: 4.5, h: 1.48, color: '#38bdf8', hex: 0x38bdf8 },
  truck: { w: 2.45, l: 7.4, h: 2.95, color: '#a78bfa', hex: 0xa78bfa },
  bus: { w: 2.55, l: 10.2, h: 3.2, color: '#818cf8', hex: 0x818cf8 },
  motorcycle: { w: 0.85, l: 2.15, h: 1.32, color: '#22d3ee', hex: 0x22d3ee },
  bicycle: { w: 0.65, l: 1.75, h: 1.25, color: '#2dd4bf', hex: 0x2dd4bf },
  person: { w: 0.6, l: 0.6, h: 1.72, color: '#f59e0b', hex: 0xf59e0b },
  cone: { w: 0.45, l: 0.45, h: 0.78, color: '#fb923c', hex: 0xfb923c },
  traffic_light: { w: 0.45, l: 0.45, h: 1.0, color: '#e2e8f0', hex: 0xe2e8f0 },
  stop_sign: { w: 0.75, l: 0.15, h: 0.75, color: '#ef4444', hex: 0xef4444 },
};
