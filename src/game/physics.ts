import * as THREE from 'three';
import { CrashAudioEngine } from './audio';
import { CarVisual, createCarVisual } from './carMesh';
import { FsdController, FsdDynamicProp, FsdVehicleSnapshot } from './fsd';
import { Fsd4Controller } from './fsd4';
import type { Fsd4ExtendedContext, FsdDriver } from './fsd4/types';
import { Fsd5Controller } from './fsd5';
import {
  buildNavRoutePoints,
  computeNavSnapshot,
  NAV_DESTINATIONS,
  getNavDestinationById,
  type RouteWaypoint,
} from './navigation';
import { createSkySystem, SkySystem } from './sky';
import { createProceduralTextures, ProceduralTextures } from './textures';
import {
  CameraMode,
  ControlInput,
  DamageZones,
  FsdProfile,
  FsdVersion,
  HudSnapshot,
  MapId,
  StaticBoxCollider,
  SurfaceType,
  TimeOfDay,
  TrafficMode,
  TurnSignal,
  VEHICLE_ORDER,
  VEHICLE_SPECS,
  VehicleSpec,
  VehicleType,
} from './types';
import { CrashVfxSystem } from './vfx';
import {
  buildProvingGround,
  getMotorwayRampCenterX,
  MOTORWAY_ACCESS_X,
  MOTORWAY_LANES_NORTH,
  MOTORWAY_LANES_SOUTH,
  MOTORWAY_RAMPS,
  MOTORWAY_WRAP_Z,
  querySurfaceInfo,
  setActiveWorldMap,
  WorldData,
  WORLD_BOUND,
} from './world';

const GRAVITY = 9.81;

interface GamepadRumbleActuator {
  effects?: string[];
  playEffect?: (
    type: string,
    params: {
      startDelay?: number;
      duration: number;
      weakMagnitude?: number;
      strongMagnitude?: number;
      leftTrigger?: number;
      rightTrigger?: number;
    }
  ) => Promise<string> | string;
  pulse?: (value: number, duration: number) => Promise<boolean> | boolean;
}

type GamepadExtended = Gamepad & {
  vibrationActuator?: GamepadRumbleActuator | null;
  hapticActuators?: GamepadRumbleActuator[];
};

const SURFACE_PACEJKA: Record<
  SurfaceType,
  { B: number; C: number; E: number; muScale: number }
> = {
  tarmac: { B: 11.2, C: 1.55, E: 0.45, muScale: 1.06 },
  steel: { B: 10.2, C: 1.48, E: 0.35, muScale: 0.94 },
  wet: { B: 6.2, C: 1.32, E: 0.05, muScale: 0.58 },
  gravel: { B: 4.8, C: 1.25, E: -0.20, muScale: 0.62 },
  ice: { B: 2.8, C: 1.15, E: -0.45, muScale: 0.25 },
  sand: { B: 4.2, C: 1.20, E: -0.25, muScale: 0.56 },
};

function pacejkaLat(slipRad: number, B: number, C: number, E: number): number {
  const bx = B * slipRad;
  return Math.sin(C * Math.atan(bx - E * (bx - Math.atan(bx))));
}

const TIME_SCALES = [1, 0.5, 0.25, 0.1];

interface VehicleBody {
  id: string;
  isPlayer: boolean;
  spec: VehicleSpec;
  visual: CarVisual;
  drivetrain: 'RWD' | 'AWD' | 'FWD';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  yawRate: number;
  pitch: number;
  pitchVel: number;
  roll: number;
  rollVel: number;
  steerAngle: number;
  wheelSpin: number;
  wheelComp: [number, number, number, number];
  wheelLoads: [number, number, number, number];
  wheelSlips: [number, number, number, number];
  wheelGroundY: [number, number, number, number];
  wheelToeBend: [number, number, number, number];
  wheelCamberBend: [number, number, number, number];
  grounded: boolean;
  airTime: number;
  flipped: boolean;
  onFire: boolean;
  engineStalled: boolean;
  fireTimer: number;
  surface: SurfaceType;
  longAccelFilt: number;
  latAccelFilt: number;
  longG: number;
  latG: number;
  driftAngleDeg: number;
  rpmRatio: number;
  gearIdx: number; // 0=N, 1..6 forward, -1=R
  gear: string;
  prevThrottle: number;
  damage: DamageZones;
  trafficWaypoint: number;
  aiRole: 'swerver' | 'brakechecker' | 'rammer' | 'wrongway' | 'weaver' | 'blocker' | 'cutoff' | 'tailgater';
  aiTargetLaneX: number;
  aiTimer: number;
  aiDesiredSpeed: number;
  aiBrakeCheckActive: boolean;
  aiSwerveDir: number;
  aiOncomingSide: boolean;
}

interface DynamicProp {
  mesh: THREE.Mesh;
  kind: 'barrel' | 'cone' | 'crate';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  radius: number;
  halfH: number;
  mass: number;
}

function detectGpuProfile(): { isSoftwareGl: boolean; isLowPower: boolean } {
  let isSoftwareGl = false;
  let lowGpu = false;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) {
      isSoftwareGl = true;
      lowGpu = true;
    } else {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        const info = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
        isSoftwareGl = /swiftshader|llvmpipe|software/i.test(info);
        lowGpu = isSoftwareGl || /intel.*(uhd|hd graphics|iris|celeron|pentium)|mali|adreno|powervr|videocore|mesa/i.test(info);
      }
      const loseExt = gl.getExtension('WEBGL_lose_context');
      if (loseExt) loseExt.loseContext();
    }
  } catch {
    // ignore probe errors
  }

  let saved: string | null = null;
  try {
    saved = localStorage.getItem('crashlab_perf_mode');
  } catch {
    // ignore
  }
  if (saved === 'fast') return { isSoftwareGl, isLowPower: true };
  if (saved === 'high') return { isSoftwareGl, isLowPower: false };

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isChromeOs = /\bCrOS\b/i.test(ua);
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 8 : 8;
  const mem = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory || 8 : 8;
  const isLowPower = isSoftwareGl || isChromeOs || lowGpu || cores <= 4 || mem <= 4;
  return { isSoftwareGl, isLowPower };
}

export class CrashLabEngine {
  private container: HTMLElement;
  private onHudUpdate: (hud: HudSnapshot) => void;
  private isSoftwareGl: boolean;
  private lowPowerMode: boolean;
  private lastFixedDt = 1 / 60;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private fillLight: THREE.DirectionalLight;

  private textures: ProceduralTextures;
  private sky: SkySystem;
  private pmremGenerator: THREE.PMREMGenerator;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private startElapsed = performance.now();
  private world: WorldData;
  private vfx: CrashVfxSystem;
  private audio: CrashAudioEngine;
  private fsdV3!: FsdController;
  private fsdV4!: Fsd4Controller;
  private fsdV5!: Fsd5Controller;
  private fsd!: FsdDriver;
  private fsdVersion: FsdVersion = 'v5';
  private navDestId: string | null = null;
  private navGroup = new THREE.Group();
  private navLine!: THREE.Line;
  private navLinePositions = new Float32Array(28 * 3);
  private navLineMat!: THREE.LineBasicMaterial;
  private navBeaconRing!: THREE.Mesh;
  private navBeaconMat!: THREE.MeshBasicMaterial;
  private navBeaconBeam!: THREE.Mesh;
  private navBeaconBeamMat!: THREE.MeshBasicMaterial;
  private _navRouteBuf: RouteWaypoint[] = [];
  private _lastNavUpdateMs = 0;
  private _wasManualOverride = false;
  private _lastFsdControl: ControlInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  private _fsd4ExtCtx: Fsd4ExtendedContext = {
    manualGearbox: false,
    gearIdx: 0,
    longG: 0,
    latG: 0,
    steerAngle: 0,
    grounded: true,
    tcEnabled: true,
    absEnabled: true,
    wheelDamageFL: 0,
    wheelDamageFR: 0,
    wheelDamageRL: 0,
    wheelDamageRR: 0,
    damageLeft: 0,
    damageRight: 0,
    damageFront: 0,
    damageRear: 0,
    wheelDetachedCount: 0,
  };
  private _fsdPlayerSnap: FsdVehicleSnapshot = {
    id: 'player', x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, yawRate: 0,
    width: 2, length: 4.5, maxSpeed: 60, cgHeight: 0.5, surface: 'tarmac',
    engineStalled: false, flipped: false, damageEngine: 0,
  };
  private _fsdTrafficSnaps: FsdVehicleSnapshot[] = [];
  private _fsdPropSnaps: FsdDynamicProp[] = [];

  private playerVehicle!: VehicleBody;
  private trafficVehicles: VehicleBody[] = [];
  private vehicles: VehicleBody[] = [];
  private props: DynamicProp[] = [];
  private propDisposables: Array<{ dispose: () => void }> = [];

  private input: ControlInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  private keys = new Set<string>();
  private cameraMode: CameraMode = 'chase';
  private trafficMode: TrafficMode = 'parked';
  private mapId: MapId = 'desert';
  private timeOfDay: TimeOfDay = 'day';
  private tcEnabled = true;
  private absEnabled = true;
  private manualGearbox = false;
  private timeScale = 1.0;
  private showBeams = false;
  private hazardsOn = false;
  private hazardTimer = 0;
  private turnSignal: TurnSignal = 'off';
  private signalBlinkOn = false;
  private hornActive = false;
  private hitStopTimer = 0;
  private currentVehicleType: VehicleType = 'coupe';
  private customPaintColor: number | null = null;

  private orbitYaw = 0.65;
  private orbitPitch = 0.30;
  private orbitDist = 10.2;
  private isDraggingOrbit = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  private camPos = new THREE.Vector3(0, 4.2, 52);
  private camLook = new THREE.Vector3(0, 1.2, 40);
  private camShake = 0;
  private camFov = 62;
  private impactCamTimer = 0;
  private impactCamPoint = new THREE.Vector3();

  private impacts = 0;
  private peakG = 0;
  private bestG = 0;
  private lastImpactG = 0;
  private lastImpactSpeedKmh = 0;
  private lastImpactZone = 'FRONT';
  private lastImpactAt = 0;
  private scrapeIntensity = 0;
  private lastTurboAt = 0;

  private crashTestActive = false;
  private crashTestTimer = 0;

  private gamepadConnected = false;
  private gamepadName = '';
  private gamepadInput: ControlInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  private prevGpButtons: boolean[] = [];
  private lastScrapeRumbleAt = 0;
  private lastLightImpactAudioAt = 0;
  private lastLightHudAt = 0;
  private lastPropScratchAt = 0;
  // Unified physics-driven haptic mixer state (zero allocations)
  private hapticImpStrong = 0;
  private hapticImpWeak = 0;
  private hapticPulseStrong = 0;
  private hapticPulseWeak = 0;
  private hapticEchoTimer = 0;
  private hapticEchoStrong = 0;
  private hapticEchoWeak = 0;
  private hapticLastPushAt = 0;
  private hapticLastStrong = 0;
  private hapticLastWeak = 0;
  private hapticLastLt = 0;
  private hapticLastRt = 0;
  private hapticTriggerSupported: boolean | null = null;
  private hapticPrevWheelComp = [0, 0, 0, 0];
  private hapticLastJointIdx = 0;
  private hapticForcePush = false;

  private frameId = 0;
  private lastTime = 0;
  private accumulator = 0;
  private hudTimer = 0;
  private disposed = false;
  private paused = false;
  private contextLost = false;
  private resizeObserver: ResizeObserver;

  private _v1 = new THREE.Vector3();
  private _v2 = new THREE.Vector3();
  private _v3 = new THREE.Vector3();
  private _v4 = new THREE.Vector3();
  private _q1 = new THREE.Quaternion();
  private _axis = new THREE.Vector3(0, 1, 0);
  private _sat = { overlap: 0, nx: 0, nz: 0, hitWx: 0, hitWz: 0 };
  private _satDots = [0, 0, 0, 0];
  private _satCxs = [0, 0, 0, 0];
  private _satCzs = [0, 0, 0, 0];
  private _satAxesX = [0, 0, 0, 0];
  private _satAxesZ = [0, 0, 0, 0];
  private _satAxesRefA = [true, true, false, false];
  private _mwAvoid = { x: 0, speed: 0, slamBrake: false, steerBias: 0 };

  constructor(container: HTMLElement, onHudUpdate: (hud: HudSnapshot) => void) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    const gpuProfile = detectGpuProfile();
    this.isSoftwareGl = gpuProfile.isSoftwareGl;
    this.lowPowerMode = gpuProfile.isLowPower;
    this.lastFixedDt = this.lowPowerMode ? 1 / 60 : 1 / 90;

    try {
      const saved = Number(localStorage.getItem('crashlab_best_g') || '0');
      if (Number.isFinite(saved) && saved > 0) this.bestG = saved;
    } catch {
      // ignore
    }

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9abed8);
    this.scene.fog = new THREE.FogExp2(0xbed1df, 0.0028);

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(62, w / h, 0.15, 920);
    this.camera.position.copy(this.camPos);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.lowPowerMode,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(
      this.isSoftwareGl || this.lowPowerMode ? 1 : Math.min(window.devicePixelRatio || 1, 1.5)
    );
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    const useShadows = !this.isSoftwareGl && !this.lowPowerMode;
    this.renderer.shadowMap.enabled = useShadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);

    this.sky = createSkySystem();
    this.scene.add(this.sky.mesh);

    this.hemiLight = new THREE.HemisphereLight(0xcce2f5, 0xa89275, 0.92);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 2.45);
    this.sunLight.position.set(56, 72, 44);
    this.sunLight.castShadow = useShadows;
    this.sunLight.shadow.mapSize.width = 1024;
    this.sunLight.shadow.mapSize.height = 1024;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 180;
    const d = 36;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.fillLight = new THREE.DirectionalLight(0x88b0d4, 0.50);
    this.fillLight.position.set(-45, 25, -40);
    this.scene.add(this.fillLight);

    const maxAniso = this.lowPowerMode ? 2 : Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.textures = createProceduralTextures(maxAniso);
    this.world = buildProvingGround(this.textures, this.mapId);
    this.scene.add(this.world.group);

    this.vfx = new CrashVfxSystem(this.textures, (x, z) => querySurfaceInfo(x, z, this.mapId).height);
    this.scene.add(this.vfx.group);

    this.audio = new CrashAudioEngine();
    this.fsdV3 = new FsdController();
    this.fsdV4 = new Fsd4Controller();
    this.fsdV5 = new Fsd5Controller();
    this.fsd = this.fsdV3;
    this.scene.add(this.fsdV3.pathGroup);
    this.scene.add(this.fsdV4.pathGroup);
    this.scene.add(this.fsdV5.pathGroup);

    // 3D GPS Navigation Route Line + Destination Beacon
    const navGeo = new THREE.BufferGeometry();
    navGeo.setAttribute('position', new THREE.BufferAttribute(this.navLinePositions, 3));
    navGeo.setDrawRange(0, 0);
    this.navLineMat = new THREE.LineBasicMaterial({
      color: 0xa78bfa,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.navLine = new THREE.Line(navGeo, this.navLineMat);
    this.navLine.frustumCulled = false;
    this.navGroup.add(this.navLine);

    const ringGeo = new THREE.RingGeometry(2.6, 3.6, 32);
    ringGeo.rotateX(-Math.PI / 2);
    this.navBeaconMat = new THREE.MeshBasicMaterial({
      color: 0xa78bfa,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.navBeaconRing = new THREE.Mesh(ringGeo, this.navBeaconMat);
    this.navGroup.add(this.navBeaconRing);

    const beamGeo = new THREE.CylinderGeometry(0.18, 0.75, 22, 12, 1, true);
    this.navBeaconBeamMat = new THREE.MeshBasicMaterial({
      color: 0x8b5cf6,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.navBeaconBeam = new THREE.Mesh(beamGeo, this.navBeaconBeamMat);
    this.navGroup.add(this.navBeaconBeam);
    this.navGroup.visible = false;
    this.scene.add(this.navGroup);

    this.spawnVehicles();
    this.spawnProps();
    this.applyTimeOfDay(this.timeOfDay);

    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    this.lastTime = performance.now();
    this.pushHud();
    this.tick();
  }

  private emptyDamage(): DamageZones {
    return {
      front: 0, rear: 0, left: 0, right: 0, roof: 0, engine: 0, glass: 0,
      wheels: [0, 0, 0, 0],
    };
  }

  private createVehicleBody(
    id: string,
    type: VehicleType,
    isPlayer: boolean,
    x: number,
    z: number,
    yaw: number,
    overrideColor?: number
  ): VehicleBody {
    const spec = VEHICLE_SPECS[type];
    const visual = createCarVisual(spec, this.textures, overrideColor);
    visual.setShowBeams(this.showBeams);
    visual.setNightLights(this.timeOfDay === 'night' && isPlayer);
    const gy = querySurfaceInfo(x, z, this.mapId).height;
    visual.root.position.set(x, gy + spec.cgHeight, z);
    visual.root.rotation.y = yaw;
    this.scene.add(visual.root);

    return {
      id,
      isPlayer,
      spec,
      visual,
      drivetrain: spec.drivetrain,
      x,
      y: gy + spec.cgHeight,
      z,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw,
      yawRate: 0,
      pitch: 0,
      pitchVel: 0,
      roll: 0,
      rollVel: 0,
      steerAngle: 0,
      wheelSpin: 0,
      wheelComp: [0, 0, 0, 0],
      wheelLoads: [1, 1, 1, 1],
      wheelSlips: [0, 0, 0, 0],
      wheelGroundY: [gy, gy, gy, gy],
      wheelToeBend: [0, 0, 0, 0],
      wheelCamberBend: [0, 0, 0, 0],
      grounded: true,
      airTime: 0,
      flipped: false,
      onFire: false,
      engineStalled: false,
      fireTimer: 0,
      surface: 'tarmac',
      longAccelFilt: 0,
      latAccelFilt: 0,
      longG: 0,
      latG: 0,
      driftAngleDeg: 0,
      rpmRatio: 0.14,
      gearIdx: 0,
      gear: 'N',
      prevThrottle: 0,
      damage: this.emptyDamage(),
      trafficWaypoint: 0,
      aiRole: 'swerver',
      aiTargetLaneX: x,
      aiTimer: 1 + Math.random() * 2,
      aiDesiredSpeed: 32 + Math.random() * 14,
      aiBrakeCheckActive: false,
      aiSwerveDir: Math.random() < 0.5 ? -1 : 1,
      aiOncomingSide: x < 0,
    };
  }

  private spawnVehicles() {
    for (const v of this.vehicles) {
      this.scene.remove(v.visual.root);
      v.visual.dispose();
    }
    this.vehicles = [];
    this.trafficVehicles = [];

    const isMw = (this.(mapId === 'motorway' || mapId === 'gauntlet') || this.mapId === 'gauntlet');
    const pSpec = VEHICLE_SPECS[this.currentVehicleType];
    this.playerVehicle = this.createVehicleBody(
      'player',
      this.currentVehicleType,
      true,
      isMw ? MOTORWAY_LANES_NORTH[1] : 0,
      isMw ? 160 : this.currentVehicleType === 'bus' ? 56 : 48,
      0,
      this.customPaintColor ?? pSpec.paintColor
    );
    this.vehicles.push(this.playerVehicle);

    this.spawnTrafficFleet();
  }

  private spawnTrafficFleet() {
    for (const tv of this.trafficVehicles) {
      this.scene.remove(tv.visual.root);
      tv.visual.dispose();
    }
    this.trafficVehicles = [];
    this.vehicles = [this.playerVehicle];

    const isMw = (this.(mapId === 'motorway' || mapId === 'gauntlet') || this.mapId === 'gauntlet');
    type SpawnCfg = {
      id: string;
      type: VehicleType;
      x: number;
      z: number;
      yaw: number;
      color: number;
      role?: VehicleBody['aiRole'];
      spd?: number;
      oncoming?: boolean;
    };

    const configs: SpawnCfg[] =
      this.trafficMode === 'mayhem' && isMw
        ? this.lowPowerMode
          ? [
              // Chromebook / Fast mode: 4 lighter polished real GLBs ALL travelling the RIGHT way in your carriageway
              { id: 'mw1', type: 'sedan', x: MOTORWAY_LANES_NORTH[2], z: 118, yaw: 0, color: 0x16345e, role: 'cutoff', spd: 32 },
              { id: 'mw2', type: 'rally', x: MOTORWAY_LANES_NORTH[1], z: 76, yaw: 0, color: 0xc7261e, role: 'brakechecker', spd: 28 },
              { id: 'mw3', type: 'suv', x: MOTORWAY_LANES_NORTH[1], z: 184, yaw: 0, color: 0x1d2128, role: 'tailgater', spd: 42 },
              { id: 'mw4', type: 'bus', x: MOTORWAY_LANES_NORTH[0], z: 42, yaw: 0, color: 0xc81e1e, role: 'blocker', spd: 25 },
            ]
          : [
              // High mode: 5 polished real GLBs ALL travelling the RIGHT way in your carriageway
              { id: 'mw1', type: 'coupe', x: MOTORWAY_LANES_NORTH[2], z: 118, yaw: 0, color: 0xc41e25, role: 'cutoff', spd: 34 },
              { id: 'mw2', type: 'sedan', x: MOTORWAY_LANES_NORTH[1], z: 76, yaw: 0, color: 0x16345e, role: 'brakechecker', spd: 28 },
              { id: 'mw3', type: 'suv', x: MOTORWAY_LANES_NORTH[2], z: 154, yaw: 0, color: 0x1d2128, role: 'rammer', spd: 36 },
              { id: 'mw4', type: 'rally', x: MOTORWAY_LANES_NORTH[1], z: 184, yaw: 0, color: 0xc7261e, role: 'tailgater', spd: 44 },
              { id: 'mw5', type: 'bus', x: MOTORWAY_LANES_NORTH[0], z: 36, yaw: 0, color: 0xc81e1e, role: 'blocker', spd: 25 },
            ]
        : this.trafficMode === 'mayhem'
          ? [
              { id: 'ch1', type: 'coupe', x: -18, z: -8, yaw: 0, color: 0xc41e25, role: 'rammer', spd: 34 },
              { id: 'ch2', type: 'suv', x: 18, z: -22, yaw: Math.PI, color: 0x1d2128, role: 'cutoff', spd: 36 },
              { id: 'ch3', type: 'rally', x: -8, z: -38, yaw: 0.4, color: 0xc7261e, role: 'weaver', spd: 38 },
              { id: 'ch4', type: 'sedan', x: 12, z: -4, yaw: 0, color: 0x16345e, role: 'brakechecker', spd: 28 },
            ]
          : this.trafficMode === 'pileup'
            ? [
                { id: 't1', type: 'sedan', x: -3.2, z: -2, yaw: Math.PI * 0.45, color: 0xb8c0c8 },
                { id: 't2', type: 'hatch', x: 3.0, z: -12, yaw: -Math.PI * 0.48, color: 0x26998a },
                { id: 't3', type: 'suv', x: 0.0, z: -22, yaw: Math.PI * 0.5, color: 0x20252c },
              ]
            : this.trafficMode === 'headon'
              ? [{ id: 't1', type: 'bus', x: isMw ? MOTORWAY_LANES_NORTH[1] : 0, z: isMw ? 40 : -64, yaw: Math.PI, color: 0xc81e1e }]
              : this.trafficMode === 'pursuit'
                ? [
                    { id: 't1', type: 'suv', x: isMw ? MOTORWAY_LANES_NORTH[0] : -24, z: isMw ? 120 : -16, yaw: isMw ? 0 : Math.PI, color: 0x2f6a45, role: 'rammer' },
                    { id: 't2', type: 'rally', x: isMw ? MOTORWAY_LANES_NORTH[2] : 24, z: isMw ? 110 : -28, yaw: isMw ? 0 : Math.PI, color: 0xc7261e, role: 'rammer' },
                  ]
                : this.trafficMode === 'traffic' && isMw
                  ? this.lowPowerMode
                    ? [
                        // Normal divided motorway traffic (Fast mode: highway cruisers + 1 real on-ramp merger + 1 southbound across median)
                        { id: 'n1', type: 'bus', x: MOTORWAY_LANES_NORTH[2], z: 108, yaw: 0, color: 0xc81e1e, spd: 21 },
                        { id: 'n2', type: 'sedan', x: MOTORWAY_LANES_NORTH[1], z: 66, yaw: 0, color: 0xb8c0c8, spd: 26 },
                        { id: 'n3', type: 'rally', x: MOTORWAY_LANES_NORTH[0], z: 12, yaw: 0, color: 0x2b507a, spd: 32 },
                        { id: 'n4', type: 'suv', x: MOTORWAY_ACCESS_X, z: 214, yaw: 0, color: 0x20252c, spd: 22 },
                        { id: 's1', type: 'sedan', x: MOTORWAY_LANES_SOUTH[1], z: -18, yaw: Math.PI, color: 0xd9e0e8, spd: 27, oncoming: true },
                      ]
                    : [
                        // Normal divided motorway traffic (High mode: cruisers + real on-ramp merger + real Exit 1A exiter + southbound across median)
                        { id: 'n1', type: 'bus', x: MOTORWAY_LANES_NORTH[2], z: 108, yaw: 0, color: 0xc81e1e, spd: 21 },
                        { id: 'n2', type: 'sedan', x: MOTORWAY_LANES_NORTH[1], z: 64, yaw: 0, color: 0xb8c0c8, spd: 26 },
                        { id: 'n3', type: 'coupe', x: MOTORWAY_LANES_NORTH[0], z: 24, yaw: 0, color: 0x1e4d34, spd: 33 },
                        { id: 'n4', type: 'suv', x: MOTORWAY_ACCESS_X, z: 214, yaw: 0, color: 0x20252c, spd: 22 },
                        { id: 'n5', type: 'rally', x: MOTORWAY_LANES_NORTH[2], z: -34, yaw: 0, color: 0xc7261e, spd: 25 },
                        { id: 's1', type: 'sedan', x: MOTORWAY_LANES_SOUTH[1], z: -10, yaw: Math.PI, color: 0xd9e0e8, spd: 28, oncoming: true },
                        { id: 's2', type: 'suv', x: MOTORWAY_LANES_SOUTH[2], z: -120, yaw: Math.PI, color: 0x2f3b48, spd: 25, oncoming: true },
                      ]
                : this.trafficMode === 'traffic'
                  ? [
                      { id: 't1', type: 'sedan', x: -30, z: -10, yaw: 0, color: 0xb8c0c8 },
                      { id: 't2', type: 'hatch', x: 30, z: 24, yaw: Math.PI, color: 0x1a5fd1 },
                    ]
                  : [
                      // T-bone target parked right in runway
                      { id: 't1', type: 'sedan', x: isMw ? MOTORWAY_LANES_NORTH[1] : 0, z: isMw ? 80 : 6, yaw: Math.PI * 0.5, color: 0xb8c0c8 },
                    ];

    for (const c of configs) {
      const tv = this.createVehicleBody(c.id, c.type, false, c.x, c.z, c.yaw, c.color);
      if (c.role) tv.aiRole = c.role;
      if (c.spd) tv.aiDesiredSpeed = c.spd;
      tv.aiOncomingSide = Boolean(c.oncoming);
      tv.aiTargetLaneX = c.x;
      // Commit initial role long enough for each dashcam maneuver to play out fully
      if (this.trafficMode === 'mayhem') {
        tv.aiTimer = 4.5 + Math.random() * 2.5;
      }
      if (isMw && this.trafficMode === 'traffic') {
        if (c.x > 25) tv.trafficWaypoint = 1; // merging IN from East access road
        else if (c.id === 'n5') tv.trafficWaypoint = 2; // exiting OFF Exit 1A to East access road
      }
      // Give motorway traffic an immediate rolling start so highway flow looks natural from frame 1
      if (isMw && (this.trafficMode === 'mayhem' || this.trafficMode === 'traffic')) {
        const dir = c.yaw > Math.PI * 0.5 && c.yaw < Math.PI * 1.5 ? 1 : -1;
        tv.vz = dir * (c.spd ?? 26) * (this.trafficMode === 'traffic' ? 0.92 : 0.72);
      }
      this.trafficVehicles.push(tv);
      this.vehicles.push(tv);
    }
  }

  private spawnProps() {
    for (const p of this.props) this.scene.remove(p.mesh);
    this.propDisposables.forEach((d) => d.dispose());
    this.props = [];
    this.propDisposables = [];

    const barrelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.96, 12);
    const coneGeo = new THREE.ConeGeometry(0.28, 0.68, 10);
    const crateGeo = new THREE.BoxGeometry(1.12, 1.12, 1.12);
    this.propDisposables.push(barrelGeo, coneGeo, crateGeo);

    for (const sp of this.world.propSpawns) {
      let geo: THREE.BufferGeometry = barrelGeo;
      let radius = 0.44;
      let halfH = 0.48;
      let mass = 42;
      if (sp.kind === 'cone') {
        geo = coneGeo;
        radius = 0.28;
        halfH = 0.34;
        mass = 8;
      } else if (sp.kind === 'crate') {
        geo = crateGeo;
        radius = 0.58;
        halfH = 0.56;
        mass = 75;
      }
      const mat = new THREE.MeshStandardMaterial({
        color: sp.color,
        roughness: sp.kind === 'barrel' ? 0.42 : 0.78,
        metalness: sp.kind === 'barrel' ? 0.55 : 0.05,
      });
      this.propDisposables.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(sp.x, sp.y, sp.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);

      this.props.push({
        mesh, kind: sp.kind, x: sp.x, y: sp.y, z: sp.z,
        vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, radius, halfH, mass,
      });
    }
  }

  private applyTimeOfDay(tod: TimeOfDay) {
    this.timeOfDay = tod;
    const isGrid = this.mapId === 'grid';
    const isMw = (this.(mapId === 'motorway' || mapId === 'gauntlet') || this.mapId === 'gauntlet');
    this.sky.setTimeOfDay(tod, isGrid);
    if (tod === 'day') {
      this.scene.background = new THREE.Color(isGrid ? 0x6f8296 : isMw ? 0x8db9e0 : 0x9abed8);
      this.scene.fog = new THREE.FogExp2(isGrid ? 0x8f9fad : isMw ? 0xbbd5e8 : 0xc3d9e8, isMw ? 0.0024 : 0.0019);
      this.sunLight.color.setHex(0xfff1d6);
      this.sunLight.intensity = 2.45;
      this.hemiLight.color.setHex(0xcce2f5);
      this.hemiLight.groundColor.setHex(isMw ? 0x4e6642 : 0xa89275);
      this.hemiLight.intensity = 0.92;
      this.fillLight.intensity = 0.48;
      this.renderer.toneMappingExposure = 1.06;
    } else if (tod === 'sunset') {
      this.scene.background = new THREE.Color(0xc4724e);
      this.scene.fog = new THREE.FogExp2(0xc47e56, 0.0024);
      this.sunLight.color.setHex(0xff9c54);
      this.sunLight.intensity = 2.25;
      this.hemiLight.color.setHex(0xf2aa79);
      this.hemiLight.groundColor.setHex(0x523930);
      this.hemiLight.intensity = 0.70;
      this.fillLight.intensity = 0.34;
      this.renderer.toneMappingExposure = 1.05;
    } else {
      this.scene.background = new THREE.Color(0x0a101b);
      this.scene.fog = new THREE.FogExp2(0x101c30, 0.0036);
      this.sunLight.color.setHex(0x95b2db);
      this.sunLight.intensity = 0.55;
      this.hemiLight.color.setHex(0x2d4366);
      this.hemiLight.groundColor.setHex(0x101318);
      this.hemiLight.intensity = 0.48;
      this.fillLight.intensity = 0.22;
      this.renderer.toneMappingExposure = 1.18;
    }

    // Build realistic sky-tinted PMREM environment map for metallic clearcoat reflections
    if (!this.isSoftwareGl) {
      const envScene = new THREE.Scene();
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(20, 16, 12),
        new THREE.MeshBasicMaterial({
          color: tod === 'day' ? 0x9ec6ea : tod === 'sunset' ? 0xde8d5c : 0x18253a,
          side: THREE.BackSide,
        })
      );
      envScene.add(dome);
      const groundDisc = new THREE.Mesh(
        new THREE.PlaneGeometry(40, 40),
        new THREE.MeshBasicMaterial({
          color: tod === 'day' ? 0x73695e : tod === 'sunset' ? 0x3b2c25 : 0x0b0e14,
          side: THREE.DoubleSide,
        })
      );
      groundDisc.rotation.x = Math.PI / 2;
      groundDisc.position.y = -4;
      envScene.add(groundDisc);
      const sunPanel = new THREE.Mesh(
        new THREE.SphereGeometry(2.6, 8, 8),
        new THREE.MeshBasicMaterial({
          color: tod === 'day' ? 0xfff6dc : tod === 'sunset' ? 0xffb36b : 0xaec9f0,
        })
      );
      sunPanel.position.copy(this.sky.sunDir).multiplyScalar(14);
      envScene.add(sunPanel);
      const fillBand = new THREE.Mesh(
        new THREE.BoxGeometry(18, 2.2, 1),
        new THREE.MeshBasicMaterial({ color: tod === 'day' ? 0xffffff : tod === 'sunset' ? 0xffc796 : 0x3f5e88 })
      );
      fillBand.position.set(-10, 6, 8);
      fillBand.lookAt(0, 0, 0);
      envScene.add(fillBand);
      const nextRT = this.pmremGenerator.fromScene(envScene, 0.04);
      if (this.envRenderTarget) this.envRenderTarget.dispose();
      this.envRenderTarget = nextRT;
      this.scene.environment = nextRT.texture;
      dome.geometry.dispose();
      (dome.material as THREE.Material).dispose();
      groundDisc.geometry.dispose();
      (groundDisc.material as THREE.Material).dispose();
      sunPanel.geometry.dispose();
      (sunPanel.material as THREE.Material).dispose();
      fillBand.geometry.dispose();
      (fillBand.material as THREE.Material).dispose();
    }

    const isNight = tod === 'night';
    for (const v of this.vehicles) {
      v.visual.setNightLights(isNight && v.isPlayer);
    }
  }

  // ===== Public Control API =====
  public setVehicleType(type: VehicleType) {
    if (this.currentVehicleType === type) return;
    this.currentVehicleType = type;
    this.customPaintColor = null;
    this.hazardsOn = false;
    this.spawnVehicles();
    this.pushHud();
  }

  public setPaintColor(hex: number) {
    this.customPaintColor = hex;
    this.spawnVehicles();
    this.pushHud();
  }

  public setDrivetrain(dt: 'RWD' | 'AWD' | 'FWD') {
    this.playerVehicle.drivetrain = dt;
    this.pushHud();
  }

  public setTcEnabled(enabled: boolean) {
    this.tcEnabled = enabled;
    this.pushHud();
  }

  public setAbsEnabled(enabled: boolean) {
    this.absEnabled = enabled;
    this.pushHud();
  }

  public setManualGearbox(enabled: boolean) {
    this.manualGearbox = enabled;
    if (enabled && this.playerVehicle.gearIdx === 0) {
      this.playerVehicle.gearIdx = 1;
    }
    this.pushHud();
  }

  public shiftGear(delta: number) {
    if (!this.manualGearbox) return;
    const v = this.playerVehicle;
    const next = THREE.MathUtils.clamp(v.gearIdx + delta, -1, 6);
    if (next !== v.gearIdx) {
      v.gearIdx = next;
      this.audio.playGearShift();
      this.addHapticPulse(delta > 0 ? 0.24 : 0.16, 0.18);
      this.pushHud();
    }
  }

  public setCameraMode(mode: CameraMode) {
    this.cameraMode = mode;
    if (mode !== 'impact') this.impactCamTimer = 0;
    this.pushHud();
  }

  public cycleCamera() {
    const order: CameraMode[] = ['chase', 'orbit', 'hood', 'interior', 'bumper', 'impact'];
    this.setCameraMode(order[(order.indexOf(this.cameraMode) + 1) % order.length]);
  }

  public setTrafficMode(mode: TrafficMode) {
    this.trafficMode = mode;
    this.spawnTrafficFleet();
    this.pushHud();
  }

  public setLowPowerMode(enabled: boolean) {
    if (this.lowPowerMode === enabled) return;
    this.lowPowerMode = enabled;
    this.lastFixedDt = enabled ? 1 / 60 : 1 / 90;
    try {
      localStorage.setItem('crashlab_perf_mode', enabled ? 'fast' : 'high');
    } catch {
      // ignore
    }
    this.renderer.setPixelRatio(
      this.isSoftwareGl || enabled ? 1 : Math.min(window.devicePixelRatio || 1, 1.5)
    );
    const useShadows = !this.isSoftwareGl && !enabled;
    this.renderer.shadowMap.enabled = useShadows;
    this.sunLight.castShadow = useShadows;
    this.renderer.shadowMap.needsUpdate = true;
    this.handleResize();
    this.spawnTrafficFleet();
    this.pushHud();
  }

  public setMapId(mapId: MapId) {
    if (this.mapId === mapId) return;
    this.mapId = mapId;
    if ((mapId === 'motorway' || mapId === 'gauntlet')) {
      // Default to normal divided-highway traffic (user can still pick Chaos/Pursuit manually)
      this.trafficMode = 'traffic';
    }
    setActiveWorldMap(mapId);
    this.scene.remove(this.world.group);
    this.world.dispose();
    this.world = buildProvingGround(this.textures, mapId);
    this.scene.add(this.world.group);
    this.vfx.clearDynamic();
    this.fsd.resetRuntimeState();
    this.navDestId = null;
    this.navGroup.visible = false;
    this.fsdV4.setNavDestination(null);
    this.fsdV5.setNavDestination(null);
    this.spawnProps();
    this.spawnVehicles();
    this.applyTimeOfDay(this.timeOfDay);
    this.pushHud();
  }

  public setTimeOfDay(tod: TimeOfDay) {
    this.applyTimeOfDay(tod);
    this.pushHud();
  }

  public setTimeScale(scale: number) {
    this.timeScale = scale;
    this.pushHud();
  }

  public cycleTimeScale() {
    const idx = TIME_SCALES.indexOf(this.timeScale);
    this.timeScale = TIME_SCALES[(idx + 1) % TIME_SCALES.length];
    this.pushHud();
  }

  public setShowBeams(show: boolean) {
    this.showBeams = show;
    for (const v of this.vehicles) v.visual.setShowBeams(show);
    this.pushHud();
  }

  public setHazards(on: boolean) {
    this.hazardsOn = on;
    if (on) {
      this.turnSignal = 'off';
      this.hazardTimer = 0;
      this.signalBlinkOn = true;
      this.fsd.requestLaneChange(null, this.mapId, this.playerVehicle.x);
      this.playerVehicle.visual.setTurnSignals(true, true);
    } else {
      this.signalBlinkOn = false;
      this.playerVehicle.visual.setTurnSignals(false, false);
    }
    this.pushHud();
  }

  public setTurnSignal(sig: TurnSignal) {
    this.turnSignal = sig;
    if (sig !== 'off') {
      this.hazardsOn = false;
      this.hazardTimer = 0;
      this.signalBlinkOn = true;
      this.playerVehicle.visual.setTurnSignals(sig === 'left', sig === 'right');
      if (this.fsd.isEnabled()) {
        this.fsd.requestLaneChange(sig, this.mapId, this.playerVehicle.x);
      }
    } else {
      this.signalBlinkOn = false;
      this.playerVehicle.visual.setTurnSignals(false, false);
      this.fsd.requestLaneChange(null, this.mapId, this.playerVehicle.x);
    }
    this.pushHud();
  }

  public copilotAssist = true;

  private lastRumbleMs = 0;

  private vibrateGamepad(strong: number, weak: number, durationMs: number) {
    const now = performance.now();
    if (now - this.lastRumbleMs < Math.max(140, durationMs)) return;
    this.lastRumbleMs = now;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (!gp || !gp.connected) continue;
      const actuator = (gp as Gamepad & {
        vibrationActuator?: {
          playEffect?: (type: string, params: Record<string, number>) => Promise<string>;
        };
      }).vibrationActuator;
      if (actuator?.playEffect) {
        actuator
          .playEffect('dual-rumble', {
            startDelay: 0,
            duration: durationMs,
            weakMagnitude: Math.max(0, Math.min(1, weak)),
            strongMagnitude: Math.max(0, Math.min(1, strong)),
          })
          .catch(() => {});
        break;
      }
    }
  }

  public toggleCopilotAssist() {
    this.copilotAssist = !this.copilotAssist;
    this.pushHud();
  }

  public toggleTurnSignal(dir: 'left' | 'right') {
    this.setTurnSignal(this.turnSignal === dir ? 'off' : dir);
  }

  public adjustFsdSpeedOffset(deltaKmh: number) {
    this.fsd.adjustSpeedOffset(deltaKmh);
    this.pushHud();
  }

  public resetFsdSpeedOffset() {
    this.fsd.resetSpeedOffset();
    this.pushHud();
  }

  public setFsdVersion(version: FsdVersion) {
    if (this.fsdVersion === version) return;
    const wasEnabled = this.fsd.isEnabled();
    // Disable outgoing controller and hide its path line without resetting the car or world
    this.fsd.setEnabled(false);
    this.fsd.pathGroup.visible = false;
    this.fsd.requestLaneChange(null, this.mapId, this.playerVehicle.x);

    this.fsdVersion = version;
    this.fsd = version === 'v5' ? this.fsdV5 : version === 'v4' ? this.fsdV4 : this.fsdV3;
    this.fsd.resetRuntimeState();
    if (version === 'v4') {
      this.fsdV4.setNavDestination(this.navDestId);
    } else if (version === 'v5') {
      this.fsdV5.setNavDestination(this.navDestId);
    }
    this.fsd.pathGroup.visible = wasEnabled;
    if (wasEnabled) {
      this.fsd.setEnabled(true);
      if (this.turnSignal !== 'off') {
        this.fsd.requestLaneChange(this.turnSignal, this.mapId, this.playerVehicle.x);
      }
    }
    this._wasManualOverride = false;
    this.pushHud();
  }

  public setFsdProfile(profile: FsdProfile) {
    this.fsdV4.setProfile(profile);
    this.fsdV5.setProfile(profile);
    this.pushHud();
  }

  public setFsdEnabled(enabled: boolean) {
    if (enabled) {
      this.crashTestActive = false;
      this.audio.unlock();
      if (this.fsdV4.isLearningMode()) this.fsdV4.setLearningMode(false);
      if (this.fsdV5.isLearningMode()) this.fsdV5.setLearningMode(false);
    }
    this.fsd.setEnabled(enabled);
    if (enabled && this.turnSignal !== 'off') {
      this.fsd.requestLaneChange(this.turnSignal, this.mapId, this.playerVehicle.x);
    } else if (!enabled) {
      this.fsd.requestLaneChange(null, this.mapId, this.playerVehicle.x);
    }
    this.pushHud();
  }

  public setFsdLearningMode(active: boolean, testFsdAfter = false) {
    const useV5 = this.fsdVersion === 'v5';
    const learner = useV5 ? this.fsdV5 : this.fsdV4;
    if (active) {
      this.crashTestActive = false;
      this.audio.unlock();
      this.fsd.setEnabled(false);
      this.fsd.pathGroup.visible = false;
      this.fsd.requestLaneChange(null, this.mapId, this.playerVehicle.x);
      this.fsdV4.setLearningMode(false);
      this.fsdV5.setLearningMode(false);
      this.fsdVersion = useV5 ? 'v5' : 'v4';
      this.fsd = learner;
      learner.setLearningMode(true);
    } else {
      this.fsdV4.setLearningMode(false);
      this.fsdV5.setLearningMode(false);
      if (testFsdAfter) {
        this.fsdVersion = useV5 ? 'v5' : 'v4';
        this.fsd = learner;
        learner.setEnabled(true);
        if (this.turnSignal !== 'off') {
          learner.requestLaneChange(this.turnSignal, this.mapId, this.playerVehicle.x);
        }
      }
    }
    this.pushHud();
  }

  public resetFsdMemory() {
    this.fsd.resetMemory();
    this.pushHud();
  }

  public setNavDestination(destId: string | null) {
    this.navDestId = destId;
    this._lastNavUpdateMs = 0;
    this.fsdV4.setNavDestination(destId);
    this.fsdV5.setNavDestination(destId);
    this.navGroup.visible = Boolean(destId && getNavDestinationById(this.mapId, destId));
    this.updateNavVisual(performance.now());
    this.pushHud();
  }

  private updateNavVisual(now: number) {
    const dest = getNavDestinationById(this.mapId, this.navDestId);
    if (!dest) {
      this.navGroup.visible = false;
      return;
    }
    this.navGroup.visible = true;
    const pulse = 1 + Math.sin(now * 0.005) * 0.14;
    this.navBeaconRing.scale.set(pulse, pulse, pulse);
    const destH = querySurfaceInfo(dest.x, dest.z, this.mapId).height;
    this.navBeaconRing.position.set(dest.x, destH + 0.16, dest.z);
    this.navBeaconBeam.position.set(dest.x, destH + 11.0, dest.z);

    if (now - this._lastNavUpdateMs < 50) return;
    this._lastNavUpdateMs = now;

    const p = this.playerVehicle;
    const pts = buildNavRoutePoints(this.mapId, p.x, p.z, dest, this._navRouteBuf);
    const attr = this.navLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    const maxPts = 28;
    const count = Math.min(maxPts, pts.length);
    for (let i = 0; i < count; i++) {
      const pt = pts[i];
      const y = querySurfaceInfo(pt.x, pt.z, this.mapId).height + 0.24;
      this.navLinePositions[i * 3] = pt.x;
      this.navLinePositions[i * 3 + 1] = y;
      this.navLinePositions[i * 3 + 2] = pt.z;
    }
    this.navLine.geometry.setDrawRange(0, count);
    attr.needsUpdate = true;
  }

  public setHorn(active: boolean) {
    this.audio.unlock();
    this.hornActive = active;
    const isHeavy = this.playerVehicle.spec.id === 'bus' || this.playerVehicle.spec.id === 'semi';
    this.audio.setHorn(active, isHeavy);
  }

  public setMuted(muted: boolean) {
    this.audio.setMuted(muted);
  }

  public setTouchInput(partial: Partial<ControlInput>) {
    this.audio.unlock();
    Object.assign(this.input, partial);
  }

  public repairPlayer() {
    const v = this.playerVehicle;
    v.damage = this.emptyDamage();
    v.onFire = false;
    v.engineStalled = false;
    v.flipped = false;
    v.pitch = 0;
    v.pitchVel = 0;
    v.roll = 0;
    v.rollVel = 0;
    v.vy = 0;
    v.vx = 0;
    v.vz = 0;
    v.yawRate = 0;
    v.wheelToeBend = [0, 0, 0, 0];
    v.wheelCamberBend = [0, 0, 0, 0];
    v.visual.wheelDetached = [false, false, false, false];
    v.y = querySurfaceInfo(v.x, v.z, this.mapId).height + v.spec.cgHeight + 0.1;
    v.visual.resetVisual();
    v.visual.setNightLights(this.timeOfDay === 'night');
    this.hazardsOn = false;
    this.turnSignal = 'off';
    this.signalBlinkOn = false;
    v.visual.setTurnSignals(false, false);
    this.crashTestActive = false;
    this.fsd.resetRuntimeState();
    this.pushHud();
  }

  public resetWorld() {
    this.impacts = 0;
    this.peakG = 0;
    this.lastImpactG = 0;
    this.lastImpactAt = 0;
    this.hazardsOn = false;
    this.turnSignal = 'off';
    this.signalBlinkOn = false;
    this.playerVehicle.visual.setTurnSignals(false, false);
    this.crashTestActive = false;
    this.vfx.clearDynamic();
    this.fsd.resetRuntimeState();
    this.spawnProps();
    this.spawnVehicles();
    this.pushHud();
  }

  public triggerCrashTest() {
    this.audio.unlock();
    this.repairPlayer();
    const v = this.playerVehicle;
    v.x = 0;
    v.z = this.currentVehicleType === 'bus' ? 58 : 54;
    v.yaw = 0;
    v.vx = 0;
    v.vz = -Math.min(28, v.spec.maxSpeed * 0.55);
    v.vy = 0;
    v.y = querySurfaceInfo(v.x, v.z, this.mapId).height + v.spec.cgHeight;
    if (this.trafficMode === 'parked' || this.trafficMode === 'pileup') {
      this.spawnTrafficFleet();
    }
    this.crashTestActive = true;
    this.crashTestTimer = 6.0;
    this.pushHud();
  }

  // ===== Event Binding =====
  private onKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
      e.preventDefault();
    }
    this.audio.unlock();
    if (!this.keys.has(code)) {
      if (code === 'KeyR') this.setFsdEnabled(!this.fsd.isEnabled());
      else if (code === 'KeyV') this.repairPlayer();
      else if (code === 'KeyC') this.cycleCamera();
      else if (code === 'KeyT') this.setTcEnabled(!this.tcEnabled);
      else if (code === 'KeyF') this.cycleTimeScale();
      else if (code === 'KeyB') this.setShowBeams(!this.showBeams);
      else if (code === 'KeyJ') this.setHazards(!this.hazardsOn);
      else if (code === 'KeyL') this.setHorn(true);
      else if (code === 'KeyQ') {
        if (this.manualGearbox && !this.fsd.isEnabled()) this.shiftGear(-1);
        else this.toggleTurnSignal('left');
      } else if (code === 'KeyE') {
        if (this.manualGearbox && !this.fsd.isEnabled()) this.shiftGear(1);
        else this.toggleTurnSignal('right');
      } else if (code === 'Minus' || code === 'BracketLeft') this.adjustFsdSpeedOffset(-5);
      else if (code === 'Equal' || code === 'BracketRight') this.adjustFsdSpeedOffset(5);
      else if (code === 'KeyX') this.triggerCrashTest();
      else if (code === 'KeyP') this.setFsdEnabled(!this.fsd.isEnabled());
    }
    this.keys.add(code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'KeyL') this.setHorn(false);
    this.keys.delete(e.code);
  };

  private onPointerDown = (e: PointerEvent) => {
    this.audio.unlock();
    if (this.cameraMode === 'orbit' || e.button === 2) {
      this.isDraggingOrbit = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.isDraggingOrbit) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.orbitYaw -= dx * 0.007;
    this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.006, 0.08, 1.25);
  };

  private onPointerUp = () => {
    this.isDraggingOrbit = false;
  };

  private onWheel = (e: WheelEvent) => {
    if (this.cameraMode === 'orbit') {
      this.orbitDist = THREE.MathUtils.clamp(this.orbitDist + e.deltaY * 0.01, 5.2, 28);
    }
  };

  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
  };

  private onContextRestored = () => {
    this.contextLost = false;
  };

  private onGamepadConnected = (e: GamepadEvent) => {
    this.gamepadConnected = true;
    this.gamepadName = e.gamepad.id.replace(/\s*\(.*?\)\s*/g, '').trim() || 'Controller';
    this.triggerRumble(0.28, 0.45, 110);
    this.pushHud();
  };

  private onGamepadDisconnected = () => {
    const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
    const stillConnected = Array.from(pads).find((p) => p && p.connected);
    if (!stillConnected) {
      this.gamepadConnected = false;
      this.gamepadName = '';
      this.gamepadInput.throttle = 0;
      this.gamepadInput.brake = 0;
      this.gamepadInput.steer = 0;
      this.gamepadInput.handbrake = false;
      this.prevGpButtons.length = 0;
      this.pushHud();
    }
  };

  private getActiveGamepad(): GamepadExtended | null {
    if (typeof navigator.getGamepads !== 'function') return null;
    const pads = navigator.getGamepads();
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected) return p as GamepadExtended;
    }
    return null;
  }

  private addHapticPulse(strong: number, weak: number) {
    this.hapticPulseStrong = Math.min(1, Math.max(this.hapticPulseStrong, strong));
    this.hapticPulseWeak = Math.min(1, Math.max(this.hapticPulseWeak, weak));
    if (strong > 0.25 || weak > 0.25) this.hapticForcePush = true;
  }

  private pushHapticActuator(strong: number, weak: number, leftTrig: number, rightTrig: number, durationMs: number) {
    const gp = this.getActiveGamepad();
    if (!gp) return;
    const s = THREE.MathUtils.clamp(strong, 0, 1);
    const w = THREE.MathUtils.clamp(weak, 0, 1);
    const lt = THREE.MathUtils.clamp(leftTrig, 0, 1);
    const rt = THREE.MathUtils.clamp(rightTrig, 0, 1);
    const dur = Math.max(25, Math.round(durationMs));

    const act = gp.vibrationActuator;
    if (act && typeof act.playEffect === 'function') {
      const canTrig =
        this.hapticTriggerSupported === true ||
        (this.hapticTriggerSupported === null &&
          Array.isArray(act.effects) &&
          act.effects.includes('trigger-rumble'));

      if (canTrig && (lt > 0.01 || rt > 0.01 || s > 0.01 || w > 0.01)) {
        this.hapticTriggerSupported = true;
        try {
          const res = act.playEffect('trigger-rumble', {
            startDelay: 0,
            duration: dur,
            strongMagnitude: s,
            weakMagnitude: w,
            leftTrigger: lt,
            rightTrigger: rt,
          });
          if (res && typeof (res as Promise<string>).catch === 'function') {
            (res as Promise<string>).catch(() => {
              this.hapticTriggerSupported = false;
            });
          }
          return;
        } catch {
          this.hapticTriggerSupported = false;
        }
      }

      try {
        const res = act.playEffect('dual-rumble', {
          startDelay: 0,
          duration: dur,
          weakMagnitude: Math.min(1, w + Math.max(lt, rt) * 0.28),
          strongMagnitude: s,
        });
        if (res && typeof (res as Promise<string>).catch === 'function') {
          (res as Promise<string>).catch(() => {});
        }
      } catch {
        // ignore
      }
      return;
    }

    const legacy = gp.hapticActuators?.[0];
    if (legacy && typeof legacy.pulse === 'function' && (s > 0.01 || w > 0.01)) {
      try {
        const res = legacy.pulse(Math.max(s, w), dur);
        if (res && typeof (res as Promise<boolean>).catch === 'function') {
          (res as Promise<boolean>).catch(() => {});
        }
      } catch {
        // ignore
      }
    }
  }

  private triggerRumble(strong: number, weak: number, durationMs: number, delayMs = 0) {
    if (delayMs > 0) {
      this.hapticEchoTimer = delayMs * 0.001;
      this.hapticEchoStrong = Math.min(1, Math.max(this.hapticEchoStrong, strong));
      this.hapticEchoWeak = Math.min(1, Math.max(this.hapticEchoWeak, weak));
      return;
    }
    const boost = durationMs > 160 ? 1.0 : 0.85;
    this.hapticImpStrong = Math.min(1, Math.max(this.hapticImpStrong, strong * boost));
    this.hapticImpWeak = Math.min(1, Math.max(this.hapticImpWeak, weak * boost));
    this.hapticForcePush = true;
  }

  private triggerImpactRumble(v: VehicleBody, localPt: THREE.Vector3, impactSpeed: number) {
    if (!v.isPlayer || impactSpeed <= 0.55) return;
    // Scale smoothly from subtle light parking bump (~0.10) up to full crash crunch (1.0)
    const normImpact = impactSpeed < 3.0
      ? THREE.MathUtils.clamp(0.08 + (impactSpeed - 0.55) * 0.095, 0.08, 0.32)
      : THREE.MathUtils.clamp(0.28 + (impactSpeed - 3.0) / 24, 0.28, 1.0);

    const hw = Math.max(0.2, v.spec.width * 0.5);
    const hl = Math.max(0.4, v.spec.length * 0.5);
    const leftBias = THREE.MathUtils.clamp(-localPt.x / hw, -1, 1); // +1 left (heavy), -1 right (sharp)
    const isFrontHit = localPt.z < -hl * 0.42;
    const isRearHit = localPt.z > hl * 0.42;

    if (isRearHit) {
      // Initial rear bumper crunch -> delayed whiplash chassis thump (no cancelled playEffect!)
      const lWeight = leftBias >= 0 ? 1 : THREE.MathUtils.lerp(1, 0.42, -leftBias);
      const rWeight = leftBias <= 0 ? 1 : THREE.MathUtils.lerp(1, 0.42, leftBias);
      this.hapticImpStrong = Math.min(1, Math.max(this.hapticImpStrong, normImpact * 0.88 * lWeight));
      this.hapticImpWeak = Math.min(1, Math.max(this.hapticImpWeak, normImpact * 0.92 * rWeight));
      this.hapticEchoTimer = 0.13;
      this.hapticEchoStrong = Math.min(1, Math.max(this.hapticEchoStrong, normImpact * 0.62 * lWeight));
      this.hapticEchoWeak = Math.min(1, Math.max(this.hapticEchoWeak, normImpact * 0.46 * rWeight));
      this.hapticForcePush = true;
      return;
    }

    if (isFrontHit) {
      const strong = normImpact * (leftBias >= 0 ? 1.0 : THREE.MathUtils.lerp(1.0, 0.48, -leftBias));
      const weak = normImpact * (leftBias <= 0 ? 1.0 : THREE.MathUtils.lerp(1.0, 0.48, leftBias));
      this.hapticImpStrong = Math.min(1, Math.max(this.hapticImpStrong, strong));
      this.hapticImpWeak = Math.min(1, Math.max(this.hapticImpWeak, weak));
      if (impactSpeed > 10) {
        // Big frontal crash adds delayed secondary body-rebound rattle
        this.hapticEchoTimer = 0.16;
        this.hapticEchoStrong = Math.min(1, normImpact * 0.45);
        this.hapticEchoWeak = Math.min(1, normImpact * 0.58);
      }
      this.hapticForcePush = true;
      return;
    }

    if (Math.abs(leftBias) > 0.25) {
      // Side T-bone / guardrail slap feels strongly directional
      if (leftBias > 0) {
        this.hapticImpStrong = Math.min(1, Math.max(this.hapticImpStrong, normImpact));
        this.hapticImpWeak = Math.min(1, Math.max(this.hapticImpWeak, normImpact * THREE.MathUtils.lerp(0.68, 0.24, leftBias)));
      } else {
        this.hapticImpStrong = Math.min(1, Math.max(this.hapticImpStrong, normImpact * THREE.MathUtils.lerp(0.68, 0.24, -leftBias)));
        this.hapticImpWeak = Math.min(1, Math.max(this.hapticImpWeak, normImpact));
      }
      this.hapticForcePush = true;
      return;
    }

    this.hapticImpStrong = Math.min(1, Math.max(this.hapticImpStrong, normImpact * 0.92));
    this.hapticImpWeak = Math.min(1, Math.max(this.hapticImpWeak, normImpact * 0.56));
    this.hapticForcePush = true;
  }

  private updateHaptics(
    nowMs: number,
    dt: number,
    p: VehicleBody,
    ctrl: ControlInput,
    maxSlip: number,
    speed: number
  ) {
    // Smooth exponential decay on active impact & mechanical pulse envelopes
    this.hapticImpStrong *= Math.exp(-dt * 4.8);
    this.hapticImpWeak *= Math.exp(-dt * 6.6);
    this.hapticPulseStrong *= Math.exp(-dt * 16.0);
    this.hapticPulseWeak *= Math.exp(-dt * 19.0);
    if (this.hapticImpStrong < 0.01) this.hapticImpStrong = 0;
    if (this.hapticImpWeak < 0.01) this.hapticImpWeak = 0;
    if (this.hapticPulseStrong < 0.01) this.hapticPulseStrong = 0;
    if (this.hapticPulseWeak < 0.01) this.hapticPulseWeak = 0;

    if (this.hapticEchoTimer > 0) {
      this.hapticEchoTimer -= dt;
      if (this.hapticEchoTimer <= 0) {
        this.hapticImpStrong = Math.min(1, Math.max(this.hapticImpStrong, this.hapticEchoStrong));
        this.hapticImpWeak = Math.min(1, Math.max(this.hapticImpWeak, this.hapticEchoWeak));
        this.hapticEchoStrong = 0;
        this.hapticEchoWeak = 0;
        this.hapticForcePush = true;
      }
    }

    if (!this.gamepadConnected) return;

    const t = nowMs * 0.001;
    let strong = Math.max(this.hapticImpStrong, this.hapticPulseStrong);
    let weak = Math.max(this.hapticImpWeak, this.hapticPulseWeak);
    let leftTrig = 0;
    let rightTrig = 0;

    // 1. Engine character rumble (idle thrum, load growl, redline buzz, misfire shudder)
    if (!p.engineStalled) {
      const heavyEngine = p.spec.sound === 'diesel' || p.spec.sound === 'v8' ? 1.45 : p.spec.sound === 'v6' ? 1.0 : 0.85;
      const idleThrum = (0.015 + ctrl.throttle * 0.045) * heavyEngine;
      const rpmBuzz = p.rpmRatio > 0.72 ? THREE.MathUtils.clamp((p.rpmRatio - 0.72) / 0.28, 0, 1) * 0.14 : 0;
      const rpmPulse = 0.7 + 0.3 * Math.sin(t * (14 + p.rpmRatio * 48));
      strong += idleThrum * rpmPulse;
      weak += rpmBuzz * (0.65 + 0.35 * Math.sin(t * 72));
      if (p.rpmRatio > 0.90 && ctrl.throttle > 0.5) {
        rightTrig = Math.max(rightTrig, 0.22 * (Math.sin(t * 54) * 0.5 + 0.5));
      }
      if (p.damage.engine > 0.55) {
        const misfire = Math.sin(t * 17) * Math.sin(t * 7.3);
        if (misfire > 0.55) {
          strong += 0.18 * (p.damage.engine - 0.4);
          weak += 0.12 * (p.damage.engine - 0.4);
        }
      }
    }

    // 2. Suspension compression spikes (bumps, curbs, landings, ramp entries)
    for (let i = 0; i < 4; i++) {
      const dComp = p.wheelComp[i] - this.hapticPrevWheelComp[i];
      this.hapticPrevWheelComp[i] = p.wheelComp[i];
      if (dComp > 0.045 && p.grounded) {
        const bump = THREE.MathUtils.clamp((dComp - 0.045) * 4.5, 0.06, 0.45);
        if (i % 2 === 0) strong = Math.max(strong, bump);
        else weak = Math.max(weak, bump * 0.92);
      }
    }

    // 3. Road / Surface Texture (distinct per-surface feel!)
    if (p.grounded && speed > 2.2) {
      const spdNorm = THREE.MathUtils.clamp((speed - 2.2) / 34, 0, 1);
      if (p.surface === 'gravel') {
        const chop = 0.45 + 0.55 * Math.abs(Math.sin(t * 28 + p.z * 0.9));
        strong += spdNorm * 0.22 * chop;
        weak += spdNorm * 0.34 * (0.4 + 0.6 * Math.abs(Math.cos(t * 43 + p.x * 1.1)));
      } else if (p.surface === 'sand') {
        const bog = 0.65 + 0.35 * Math.sin(t * 12);
        strong += spdNorm * 0.28 * bog;
        weak += spdNorm * 0.12;
      } else if (p.surface === 'wet') {
        const hydro = Math.sin(t * 36) * 0.5 + 0.5;
        weak += spdNorm * 0.14 * hydro;
        strong += spdNorm * 0.05;
      } else if (p.surface === 'steel') {
        weak += spdNorm * 0.26 * (0.7 + 0.3 * Math.sin(t * 90));
        strong += spdNorm * 0.09;
      } else if (p.surface === 'ice') {
        weak += spdNorm * 0.05;
      } else {
        // Subtle tarmac grain at high speed
        weak += spdNorm * spdNorm * 0.085;
        // Rhythmic expansion-joint ticks on the Motorway deck (~every 28m)
        if ((this.(mapId === 'motorway' || mapId === 'gauntlet') || this.mapId === 'gauntlet') && speed > 9) {
          const jIdx = Math.floor(p.z / 28);
          if (jIdx !== this.hapticLastJointIdx) {
            this.hapticLastJointIdx = jIdx;
            const jHit = THREE.MathUtils.clamp(speed / 48, 0.06, 0.20);
            this.addHapticPulse(jHit, jHit * 0.72);
          }
        }
      }
    }

    // 4. Tire slip / drift chatter + wheelspin RT feedback
    if (p.grounded && speed > 2.5 && maxSlip > 6.5) {
      const slipAmt = THREE.MathUtils.clamp((maxSlip - 6.5) / 22, 0, 1);
      const surfMult = p.surface === 'ice' ? 0.32 : p.surface === 'wet' ? 0.65 : p.surface === 'sand' ? 0.55 : 1.0;
      const chatter = 0.72 + 0.28 * Math.sin(t * 46);
      weak += slipAmt * 0.34 * surfMult * chatter;
      strong += slipAmt * 0.12 * surfMult;
      if (ctrl.throttle > 0.35) {
        rightTrig = Math.max(rightTrig, slipAmt * 0.55 * surfMult);
      }
    }

    // 5. ABS pulsing brake feedback (realistic ~14 Hz brake pedal pulse!)
    if (p.grounded && ctrl.brake > 0.32 && speed > 4.5) {
      const hardBrake = THREE.MathUtils.clamp((ctrl.brake - 0.32) / 0.68, 0, 1);
      const slippingHard = maxSlip > 8 || p.surface === 'wet' || p.surface === 'ice' || p.surface === 'gravel';
      if (this.absEnabled && (slippingHard || hardBrake > 0.55)) {
        const absPulse = Math.sin(t * 88) > 0 ? 1.0 : 0.18;
        leftTrig = Math.max(leftTrig, hardBrake * (slippingHard ? 0.72 : 0.38) * absPulse);
        weak += hardBrake * 0.16 * absPulse;
        strong += hardBrake * 0.07 * absPulse;
      } else {
        leftTrig = Math.max(leftTrig, hardBrake * (slippingHard ? 0.48 : 0.24));
        strong += hardBrake * 0.08;
      }
    }

    // 6. Continuous metal scraping against walls / barriers / cars
    if (this.scrapeIntensity > 0.03) {
      const grind = 0.58 + 0.42 * Math.abs(Math.sin(t * 64 + p.x * 2));
      weak += this.scrapeIntensity * 0.68 * grind;
      strong += this.scrapeIntensity * 0.28;
    }

    // 7. Damaged or detached wheel wobble / rim hop (rhythmic at wheel spin rate!)
    if (p.grounded && speed > 1.8) {
      const wheelPhase = p.wheelSpin;
      const spdFactor = THREE.MathUtils.clamp(speed / 24, 0.25, 1.0);
      for (let i = 0; i < 4; i++) {
        if (p.visual.wheelDetached[i]) {
          const hop = Math.abs(Math.sin(wheelPhase + i * 0.9));
          strong += (0.28 + hop * 0.30) * spdFactor;
          weak += (0.36 + hop * 0.24) * spdFactor;
          break;
        } else if (p.damage.wheels[i] > 0.45) {
          const wobble = Math.max(0, Math.sin(wheelPhase + i * 1.4));
          const mag = (p.damage.wheels[i] - 0.4) * 0.38 * spdFactor * wobble;
          if (i % 2 === 0) strong += mag;
          else weak += mag;
        }
      }
    }

    strong = THREE.MathUtils.clamp(strong, 0, 1);
    weak = THREE.MathUtils.clamp(weak, 0, 1);
    leftTrig = THREE.MathUtils.clamp(leftTrig, 0, 1);
    rightTrig = THREE.MathUtils.clamp(rightTrig, 0, 1);

    // Rate-limit actuator IPC (~25 Hz) while immediately flushing big impact spikes
    const deltaMax = Math.max(
      Math.abs(strong - this.hapticLastStrong),
      Math.abs(weak - this.hapticLastWeak),
      Math.abs(leftTrig - this.hapticLastLt),
      Math.abs(rightTrig - this.hapticLastRt)
    );
    const elapsed = nowMs - this.hapticLastPushAt;
    const active = strong > 0.015 || weak > 0.015 || leftTrig > 0.015 || rightTrig > 0.015;
    const wasActive = this.hapticLastStrong > 0.015 || this.hapticLastWeak > 0.015 || this.hapticLastLt > 0.015 || this.hapticLastRt > 0.015;

    if (this.hapticForcePush || (active && (elapsed >= 42 || deltaMax > 0.14)) || (!active && wasActive)) {
      this.hapticForcePush = false;
      this.hapticLastPushAt = nowMs;
      this.hapticLastStrong = strong;
      this.hapticLastWeak = weak;
      this.hapticLastLt = leftTrig;
      this.hapticLastRt = rightTrig;
      this.pushHapticActuator(strong, weak, leftTrig, rightTrig, active ? 70 : 25);
    }
  }

  private pollGamepad(rawDt: number) {
    const gp = this.getActiveGamepad();
    if (!gp) {
      if (this.gamepadConnected) {
        this.gamepadConnected = false;
        this.gamepadName = '';
        this.gamepadInput.throttle = 0;
        this.gamepadInput.brake = 0;
        this.gamepadInput.steer = 0;
        this.gamepadInput.handbrake = false;
        this.prevGpButtons.length = 0;
        this.pushHud();
      }
      return;
    }
    if (!this.gamepadConnected) {
      this.gamepadConnected = true;
      this.gamepadName = gp.id.replace(/\s*\(.*?\)\s*/g, '').trim() || 'Controller';
      this.pushHud();
    }

    const rawSteer = gp.axes[0] ?? 0;
    const dead = 0.10;
    let steer = 0;
    if (Math.abs(rawSteer) > dead) {
      const mag = (Math.abs(rawSteer) - dead) / (1 - dead);
      steer = Math.sign(rawSteer) * Math.pow(Math.min(1, mag), 1.25);
    }

    if (this.cameraMode === 'orbit') {
      const rx = gp.axes[2] ?? 0;
      const ry = gp.axes[3] ?? 0;
      if (Math.abs(rx) > 0.12) this.orbitYaw -= rx * 2.1 * rawDt;
      if (Math.abs(ry) > 0.12) {
        this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + ry * 1.4 * rawDt, 0.08, 1.25);
      }
    }

    const buttons = gp.buttons;
    const throttle = buttons[7] ? buttons[7].value : 0;
    const brake = buttons[6] ? buttons[6].value : 0;
    const handbrake = Boolean(buttons[0]?.pressed);

    this.gamepadInput.steer = steer;
    this.gamepadInput.throttle = throttle > 0.03 ? throttle : 0;
    this.gamepadInput.brake = brake > 0.03 ? brake : 0;
    this.gamepadInput.handbrake = handbrake;

    const justPressed = (idx: number) => Boolean(buttons[idx]?.pressed) && !this.prevGpButtons[idx];
    if (justPressed(1)) { this.audio.unlock(); this.triggerCrashTest(); }
    else if (justPressed(2)) { this.audio.unlock(); this.repairPlayer(); }
    else if (justPressed(3)) this.cycleCamera();
    else if (justPressed(4)) {
      // LB: Left turn indicator / FSD lane change left
      this.toggleTurnSignal('left');
      this.triggerRumble(0.14, 0.18, 45);
    } else if (justPressed(5)) {
      // RB: Right turn indicator / FSD lane change right
      this.toggleTurnSignal('right');
      this.triggerRumble(0.14, 0.18, 45);
    } else if (justPressed(10)) this.setTcEnabled(!this.tcEnabled);
    else if (justPressed(11)) {
      // R3: Engage / toggle FSD on controller
      const next = !this.fsd.isEnabled();
      this.setFsdEnabled(next);
      if (next) {
        this.triggerRumble(0.22, 0.34, 70);
        this.triggerRumble(0.18, 0.42, 65, 110);
      } else {
        this.triggerRumble(0.16, 0.22, 75);
      }
    } else if (justPressed(12)) {
      if (this.fsd.isEnabled()) this.adjustFsdSpeedOffset(5);
      else this.setShowBeams(!this.showBeams);
    } else if (justPressed(13)) {
      if (this.fsd.isEnabled()) this.adjustFsdSpeedOffset(-5);
      else this.setHazards(!this.hazardsOn);
    } else if (justPressed(14)) {
      const idx = VEHICLE_ORDER.indexOf(this.currentVehicleType);
      this.setVehicleType(VEHICLE_ORDER[(idx + VEHICLE_ORDER.length - 1) % VEHICLE_ORDER.length]);
    } else if (justPressed(15)) {
      const idx = VEHICLE_ORDER.indexOf(this.currentVehicleType);
      this.setVehicleType(VEHICLE_ORDER[(idx + 1) % VEHICLE_ORDER.length]);
    }

    if (throttle > 0.1 || brake > 0.1 || handbrake) this.audio.unlock();
    for (let i = 0; i < buttons.length; i++) this.prevGpButtons[i] = Boolean(buttons[i]?.pressed);
  }

  private bindEvents() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('gamepadconnected', this.onGamepadConnected);
    window.addEventListener('gamepaddisconnected', this.onGamepadDisconnected);
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.onPointerDown);
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('wheel', this.onWheel, { passive: true });
    dom.addEventListener('webglcontextlost', this.onContextLost);
    dom.addEventListener('webglcontextrestored', this.onContextRestored);
  }

  private handleResize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  public setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) {
      this.audio.updateContinuous(0, 0, 0, 0, false, 0, 0, this.playerVehicle.spec.sound, false);
    } else {
      this.lastTime = performance.now();
    }
  }

  private tick = () => {
    if (this.disposed) return;
    if (this.paused) {
      this.lastTime = performance.now();
      this.frameId = requestAnimationFrame(this.tick);
      return;
    }
    const now = performance.now();
    const rawDt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    if (this.hitStopTimer > 0) this.hitStopTimer = Math.max(0, this.hitStopTimer - rawDt);
    const effTimeScale = this.hitStopTimer > 0 ? Math.min(this.timeScale, 0.22) : this.timeScale;
    const scaledDt = rawDt * effTimeScale;

    this.pollGamepad(rawDt);
    this.scrapeIntensity = Math.max(0, this.scrapeIntensity - rawDt * 4.5);

    // Auto-cancel turn indicator once FSD completes the requested lane change
    // Keep it ON when near a merge or exit ramp so the driver can signal through the ramp
    if (this.fsd.consumeLaneChangeCompleted() && this.turnSignal !== 'off' && !this.getNearbyRamp()) {
      this.turnSignal = 'off';
      this.signalBlinkOn = false;
      this.playerVehicle.visual.setTurnSignals(false, false);
      this.pushHud();
    }

    // Hazards / manual or FSD 4.0/5.0 auto turn indicators flash at ~1.5 Hz
    const activeSignal =
      this.turnSignal !== 'off'
        ? this.turnSignal
        : this.fsdVersion === 'v5' && this.fsdV5.isEnabled()
          ? this.fsdV5.getAutoSignal()
          : this.fsdVersion === 'v4' && this.fsdV4.isEnabled()
            ? this.fsdV4.getAutoSignal()
            : 'off';

    if (this.hazardsOn || activeSignal !== 'off') {
      this.hazardTimer += rawDt;
      const blinkOn = Math.floor(this.hazardTimer * 3) % 2 === 0;
      if (blinkOn !== this.signalBlinkOn) {
        this.signalBlinkOn = blinkOn;
        if (this.hazardsOn) {
          this.playerVehicle.visual.setTurnSignals(blinkOn, blinkOn);
        } else {
          this.playerVehicle.visual.setTurnSignals(
            blinkOn && activeSignal === 'left',
            blinkOn && activeSignal === 'right'
          );
        }
        this.pushHud();
      }
    } else if (this.signalBlinkOn) {
      this.signalBlinkOn = false;
      this.playerVehicle.visual.setTurnSignals(false, false);
      this.pushHud();
    }

    const simTimeSec = (now - this.startElapsed) * 0.001;
    this.world.updateSignals?.(simTimeSec);
    this.fsdV4.setSimTimeSec(simTimeSec);
    this.fsdV5.setSimTimeSec(simTimeSec);

    const fixedDt = this.lowPowerMode ? 1 / 60 : 1 / 90;
    const maxSteps = this.lowPowerMode ? 3 : 4;
    this.lastFixedDt = fixedDt;
    this.accumulator += scaledDt;
    let steps = 0;
    while (this.accumulator >= fixedDt && steps < maxSteps) {
      this.stepPhysics(fixedDt);
      this.accumulator -= fixedDt;
      steps++;
    }

    for (const v of this.vehicles) v.visual.updateSoftBody(scaledDt);
    this.vfx.update(scaledDt);
    if (this.navDestId) this.updateNavVisual(now);

    this.updateCamera(rawDt);
    this.sky.update(simTimeSec, this.camera.position);
    const snap = 0.5;
    const tx = Math.round(this.playerVehicle.x / snap) * snap;
    const tz = Math.round(this.playerVehicle.z / snap) * snap;
    this.sunLight.position.set(
      tx + this.sky.sunDir.x * 84,
      this.sky.sunDir.y * 84,
      tz + this.sky.sunDir.z * 84
    );
    this.sunLight.target.position.set(tx, 0, tz);
    this.sunLight.target.updateMatrixWorld();

    // Audio & continuous haptics
    const p = this.playerVehicle;
    const ctrl = this.getCombinedControl(p);
    // Turbo flutter on lift-off!
    if ((p.spec.sound === 'turbo' || p.spec.sound === 'v6') && p.prevThrottle > 0.7 && ctrl.throttle < 0.15 && p.rpmRatio > 0.55 && now - this.lastTurboAt > 850) {
      this.lastTurboAt = now;
      this.audio.playTurboFlutter();
    }
    p.prevThrottle = ctrl.throttle;

    const maxSlip = Math.max(
      Math.abs(p.wheelSlips[0]), Math.abs(p.wheelSlips[1]), Math.abs(p.wheelSlips[2]), Math.abs(p.wheelSlips[3])
    );
    const speed = Math.hypot(p.vx, p.vz);
    const skidAudio =
      p.grounded && speed > 2.5
        ? THREE.MathUtils.clamp((maxSlip - 7) / 22, 0, 1) * (p.surface === 'gravel' || p.surface === 'sand' ? 0.45 : p.surface === 'ice' ? 0.3 : 1.0)
        : 0;
    this.audio.updateContinuous(
      p.rpmRatio, ctrl.throttle, skidAudio, this.scrapeIntensity, true, p.damage.engine, effTimeScale, p.spec.sound, p.engineStalled
    );
    if (this.hornActive) {
      this.audio.setHorn(true, p.spec.id === 'bus' || p.spec.id === 'semi');
    }

    this.updateHaptics(now, rawDt, p, ctrl, maxSlip, speed);

    if (!this.contextLost) {
      this.renderer.render(this.scene, this.camera);
    }

    this.hudTimer += rawDt;
    if (this.hudTimer >= (this.lowPowerMode ? 0.10 : 0.065)) {
      this.hudTimer = 0;
      this.pushHud();
    }

    if (this.isSoftwareGl) this.afterDraw(this.tick);
    else this.frameId = requestAnimationFrame(this.tick);
  };

  private syncFsdSnapshots(p: VehicleBody) {
    const ps = this._fsdPlayerSnap;
    ps.id = p.id;
    ps.x = p.x; ps.y = p.y; ps.z = p.z;
    ps.vx = p.vx; ps.vy = p.vy; ps.vz = p.vz;
    ps.yaw = p.yaw; ps.yawRate = p.yawRate;
    ps.width = p.spec.width; ps.length = p.spec.length;
    ps.maxSpeed = p.spec.maxSpeed; ps.cgHeight = p.spec.cgHeight;
    ps.surface = p.surface;
    ps.engineStalled = p.engineStalled;
    ps.flipped = p.flipped;
    ps.damageEngine = p.damage.engine;

    const tList = this.trafficVehicles;
    this._fsdTrafficSnaps.length = tList.length;
    for (let i = 0; i < tList.length; i++) {
      const tv = tList[i];
      let slot = this._fsdTrafficSnaps[i];
      if (!slot) {
        slot = {
          id: tv.id, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, yawRate: 0,
          width: tv.spec.width, length: tv.spec.length, maxSpeed: tv.spec.maxSpeed, cgHeight: tv.spec.cgHeight,
          surface: tv.surface, engineStalled: false, flipped: false, damageEngine: 0,
        };
        this._fsdTrafficSnaps[i] = slot;
      }
      slot.id = tv.id;
      slot.x = tv.x; slot.y = tv.y; slot.z = tv.z;
      slot.vx = tv.vx; slot.vy = tv.vy; slot.vz = tv.vz;
      slot.yaw = tv.yaw; slot.yawRate = tv.yawRate;
      slot.width = tv.spec.width; slot.length = tv.spec.length;
      slot.maxSpeed = tv.spec.maxSpeed; slot.cgHeight = tv.spec.cgHeight;
      slot.surface = tv.surface;
      slot.engineStalled = tv.engineStalled;
      slot.flipped = tv.flipped;
      slot.damageEngine = tv.damage.engine;
      slot.aiRole = this.trafficMode === 'mayhem' || this.trafficMode === 'pursuit' ? tv.aiRole : undefined;
    }

    const pList = this.props;
    this._fsdPropSnaps.length = pList.length;
    for (let i = 0; i < pList.length; i++) {
      const pr = pList[i];
      let slot = this._fsdPropSnaps[i];
      if (!slot) {
        slot = { x: 0, z: 0, radius: pr.radius };
        this._fsdPropSnaps[i] = slot;
      }
      slot.x = pr.x;
      slot.z = pr.z;
      slot.radius = pr.radius;
    }
  }

  private getCombinedControl(v: VehicleBody, fsdStepDt = 0): ControlInput {
    if (!v.isPlayer) return this.getTrafficControl(v);

    const gpActive =
      this.gamepadInput.throttle > 0.08 ||
      this.gamepadInput.brake > 0.08 ||
      Math.abs(this.gamepadInput.steer) > 0.22 ||
      this.gamepadInput.handbrake;
    if (this.crashTestActive) {
      this.crashTestTimer -= 1 / 120;
      if (this.crashTestTimer <= 0 || this.keys.size > 0 || gpActive) {
        this.crashTestActive = false;
      } else {
        return { throttle: 1, brake: 0, steer: 0, handbrake: false };
      }
    }
    const kbThrottle = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
    const kbBrake = this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0;
    const kbLeft = this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0;
    const kbRight = this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0;
    const kbSteer = kbRight - kbLeft;
    const kbHandbrake = this.keys.has('Space');
    const manualOverride =
      kbThrottle > 0 || kbBrake > 0 || kbSteer !== 0 || kbHandbrake ||
      this.input.throttle > 0.05 || this.input.brake > 0.05 ||
      Math.abs(this.input.steer) > 0.05 || this.input.handbrake ||
      gpActive;

    if (this.fsd.isEnabled() && !manualOverride) {
      this._wasManualOverride = false;
      if (fsdStepDt > 0) {
        this.syncFsdSnapshots(v);
        if (this.fsdVersion === 'v4' || this.fsdVersion === 'v5') {
          const ext = this._fsd4ExtCtx;
          ext.manualGearbox = this.manualGearbox;
          ext.gearIdx = v.gearIdx;
          ext.longG = v.longG;
          ext.latG = v.latG;
          ext.steerAngle = v.steerAngle;
          ext.grounded = v.grounded;
          ext.tcEnabled = this.tcEnabled;
          ext.absEnabled = this.absEnabled;
          ext.wheelDamageFL = v.damage.wheels[0];
          ext.wheelDamageFR = v.damage.wheels[1];
          ext.wheelDamageRL = v.damage.wheels[2];
          ext.wheelDamageRR = v.damage.wheels[3];
          ext.damageLeft = v.damage.left;
          ext.damageRight = v.damage.right;
          ext.damageFront = v.damage.front;
          ext.damageRear = v.damage.rear;
          ext.wheelDetachedCount =
            (v.visual.wheelDetached[0] ? 1 : 0) +
            (v.visual.wheelDetached[1] ? 1 : 0) +
            (v.visual.wheelDetached[2] ? 1 : 0) +
            (v.visual.wheelDetached[3] ? 1 : 0);
          if (this.fsdVersion === 'v5') this.fsdV5.setExtendedContext(ext);
          else this.fsdV4.setExtendedContext(ext);
        }
        this._lastFsdControl = this.fsd.computeControl(
          fsdStepDt,
          this.mapId,
          this._fsdPlayerSnap,
          this._fsdTrafficSnaps,
          this.world.colliders,
          this._fsdPropSnaps
        );
      }
      return this._lastFsdControl;
    }

    if (manualOverride && this.fsd.isEnabled() && !this._wasManualOverride) {
      this._wasManualOverride = true;
      if (this.fsdVersion === 'v5') this.fsdV5.notifyManualOverride();
      else if (this.fsdVersion === 'v4') this.fsdV4.notifyManualOverride();
    }

    const manualSteer = kbSteer !== 0 ? kbSteer : Math.abs(this.gamepadInput.steer) > 0.01 ? this.gamepadInput.steer : this.input.steer;
    const manualThrottle = v.engineStalled ? 0 : Math.max(kbThrottle, this.input.throttle, this.gamepadInput.throttle);
    const manualBrake = Math.max(kbBrake, this.input.brake, this.gamepadInput.brake);
    const manualHandbrake = kbHandbrake || this.input.handbrake || this.gamepadInput.handbrake;

    if (this.copilotAssist && fsdStepDt > 0 && v.speed > 2.5 && !manualHandbrake) {
      this.syncFsdSnapshots(v);
      const assist = this.fsd.computeControl(
        fsdStepDt,
        this.mapId,
        this._fsdPlayerSnap,
        this._fsdTrafficSnaps,
        this.world.colliders,
        this._fsdPropSnaps
      );
      const steerBlend = Math.abs(manualSteer) > 0.05 ? 0.22 : 0.35;
      const collabSteer = Math.max(-1, Math.min(1, manualSteer * (1 - steerBlend) + assist.steer * steerBlend));
      const collabBrake =
        assist.brake > 0.45 && manualThrottle < 0.2
          ? Math.max(manualBrake, assist.brake * 0.65)
          : manualBrake;
      if (assist.brake > 0.72 && v.speed > 5) {
        this.vibrateGamepad(0.55, 0.85, 130);
      }
      return {
        throttle: manualThrottle,
        brake: collabBrake,
        steer: collabSteer,
        handbrake: manualHandbrake,
      };
      if (manualBrake > 0.85 && v.speed > 8) {
        this.vibrateGamepad(0.25, 0.65, 90);
      }
    }

    return {
      throttle: v.engineStalled ? 0 : Math.max(kbThrottle, this.input.throttle, this.gamepadInput.throttle),
      brake: Math.max(kbBrake, this.input.brake, this.gamepadInput.brake),
      steer: kbSteer !== 0 ? kbSteer : Math.abs(this.gamepadInput.steer) > 0.01 ? this.gamepadInput.steer : this.input.steer,
      handbrake: kbHandbrake || this.input.handbrake || this.gamepadInput.handbrake,
    };
  }

  private getTrafficControl(v: VehicleBody): ControlInput {
    if (this.trafficMode === 'parked' || this.trafficMode === 'pileup') {
      return { throttle: 0, brake: 0.4, steer: 0, handbrake: true };
    }
    if (this.trafficMode === 'headon') {
      if (v.z > 42 || v.damage.front > 0.35 || v.engineStalled) {
        return { throttle: 0, brake: 0.8, steer: 0, handbrake: true };
      }
      const errX = -v.x;
      const desiredYaw = Math.PI + THREE.MathUtils.clamp(errX * 0.04, -0.35, 0.35);
      let dYaw = desiredYaw - v.yaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      return { throttle: 0.88, brake: 0, steer: THREE.MathUtils.clamp(-dYaw * 2.2, -1, 1), handbrake: false };
    }
    if (this.trafficMode === 'pursuit' && !v.engineStalled) {
      const p = this.playerVehicle;
      return this.steerTowardWithAiAvoidance(v, p.x, p.z, 0.88, true);
    }

    if (this.trafficMode === 'mayhem' && !v.engineStalled) {
      return this.getMayhemAiControl(v);
    }

    if ((this.(mapId === 'motorway' || mapId === 'gauntlet') || this.mapId === 'gauntlet') && this.trafficMode === 'traffic' && !v.engineStalled) {
      return this.getNormalMotorwayControl(v);
    }

    // Circuit waypoints
    const pts: Array<[number, number]> = (this.(mapId === 'motorway' || mapId === 'gauntlet') || this.mapId === 'gauntlet')
      ? [[8.4, -260], [-8.4, -260], [-8.4, 260], [8.4, 260]]
      : [[-32, -55], [32, -55], [40, 26], [-32, 26]];
    const [tx, tz] = pts[v.trafficWaypoint % pts.length];
    const dx = tx - v.x;
    const dz = tz - v.z;
    if (dx * dx + dz * dz < 14 * 14) v.trafficWaypoint = (v.trafficWaypoint + 1) % pts.length;
    return this.steerTowardWithAiAvoidance(v, tx, tz, 0.62, false);
  }

  private getNormalMotorwayControl(v: VehicleBody): ControlInput {
    const dt = this.lastFixedDt;
    const travellingSouth = v.aiOncomingSide;
    const myDirZ = travellingSouth ? 1 : -1;
    const lanes = travellingSouth ? MOTORWAY_LANES_SOUTH : MOTORWAY_LANES_NORTH;
    const minX = travellingSouth ? -15.2 : 2.6;
    const maxX = travellingSouth ? -2.6 : 15.2;

    const speed = Math.hypot(v.vx, v.vz);
    v.aiTimer -= dt;

    // Handle real on-ramp MERGE (waypoint === 1) & off-ramp EXIT 1A (waypoint === 2) on East side!
    if (!travellingSouth && v.trafficWaypoint === 1) {
      const ramp = MOTORWAY_RAMPS[0]; // east_on: zStart=108..zEnd=208
      const desiredX = v.z > ramp.zEnd
        ? MOTORWAY_ACCESS_X
        : v.z > ramp.zStart
          ? getMotorwayRampCenterX(ramp, v.z)
          : MOTORWAY_LANES_NORTH[2];
      const desiredSpd = v.z > ramp.zStart + 25 ? 21 : 25;
      if (v.z <= ramp.zStart - 8) {
        v.trafficWaypoint = 0;
        v.aiTargetLaneX = MOTORWAY_LANES_NORTH[2];
      }
      const errX = desiredX - v.x;
      const desiredYaw = THREE.MathUtils.clamp(-errX * 0.085, -0.45, 0.45);
      let dYaw = desiredYaw - v.yaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      const spdErr = desiredSpd - speed;
      return {
        throttle: spdErr > 0.5 ? THREE.MathUtils.clamp(0.2 + spdErr * 0.08, 0.16, 0.72) : 0.12,
        brake: spdErr < -2.5 ? THREE.MathUtils.clamp((-spdErr - 2.5) * 0.08, 0.08, 0.6) : 0,
        steer: THREE.MathUtils.clamp(-dYaw * 2.4, -0.75, 0.75),
        handbrake: false,
      };
    }

    if (!travellingSouth && v.trafficWaypoint === 2) {
      const ramp = MOTORWAY_RAMPS[1]; // east_off: zStart=-172..zEnd=-72
      const desiredX = v.z > ramp.zEnd
        ? MOTORWAY_LANES_NORTH[2]
        : v.z > ramp.zStart
          ? getMotorwayRampCenterX(ramp, v.z)
          : MOTORWAY_ACCESS_X;
      const desiredSpd = v.z > ramp.zEnd ? 24 : 18.5;
      const errX = desiredX - v.x;
      const desiredYaw = THREE.MathUtils.clamp(-errX * 0.085, -0.45, 0.45);
      let dYaw = desiredYaw - v.yaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      const spdErr = desiredSpd - speed;
      return {
        throttle: spdErr > 0.5 ? THREE.MathUtils.clamp(0.18 + spdErr * 0.08, 0.14, 0.66) : 0.08,
        brake: spdErr < -2.0 ? THREE.MathUtils.clamp((-spdErr - 2.0) * 0.09, 0.1, 0.68) : 0,
        steer: THREE.MathUtils.clamp(-dYaw * 2.4, -0.75, 0.75),
        handbrake: false,
      };
    }

    // Look ahead along our current lane against ALL vehicles (including player) for polite headway keeping
    let blockerSpeed = Infinity;
    let blockerGap = Infinity;
    const allVehicles = this.vehicles;
    const vHalfL = v.spec.length * 0.5;
    const vHalfW = v.spec.width * 0.5;

    for (let i = 0; i < allVehicles.length; i++) {
      const other = allVehicles[i];
      if (other === v) continue;
      // Ignore cars across the median or off on the access road
      if ((other.x < 0) !== travellingSouth || Math.abs(other.x) > 19) continue;
      const along = (other.z - v.z) * myDirZ;
      const lat = Math.abs(other.x - v.aiTargetLaneX);
      const latLimit = vHalfW + other.spec.width * 0.5 + 0.9;
      if (along > 0 && along < 62 && lat < latLimit) {
        const gap = along - (vHalfL + other.spec.length * 0.5);
        if (gap < blockerGap) {
          blockerGap = gap;
          blockerSpeed = Math.max(0, other.vz * myDirZ);
        }
      }
    }

    // Smoothly change to an adjacent open lane on the same carriageway to pass slower cars
    if (blockerGap < 28 && blockerSpeed < v.aiDesiredSpeed - 3.5 && v.aiTimer <= 0) {
      let bestLane = v.aiTargetLaneX;
      let bestGap = blockerGap;
      for (let li = 0; li < lanes.length; li++) {
        const candX = lanes[li];
        if (Math.abs(candX - v.aiTargetLaneX) < 1.5 || Math.abs(candX - v.aiTargetLaneX) > 4.6) continue;
        let laneClear = true;
        let candMinGap = 75;
        for (let i = 0; i < allVehicles.length; i++) {
          const other = allVehicles[i];
          if (other === v || (other.x < 0) !== travellingSouth || Math.abs(other.x) > 19) continue;
          if (Math.abs(other.x - candX) > 2.6) continue;
          const along = (other.z - v.z) * myDirZ;
          const lenSum = vHalfL + other.spec.length * 0.5;
          // Ensure adjacent lane is open beside us and ahead
          if (along > -(lenSum + 8) && along < lenSum + 14) {
            laneClear = false;
            break;
          }
          if (along > 0) candMinGap = Math.min(candMinGap, along - lenSum);
        }
        if (laneClear && candMinGap > bestGap + 12) {
          bestGap = candMinGap;
          bestLane = candX;
        }
      }
      if (bestLane !== v.aiTargetLaneX) {
        v.aiTargetLaneX = bestLane;
        v.aiTimer = 3.5 + Math.random() * 2.0;
      } else {
        v.aiTimer = 0.8;
      }
    }

    // Calculate polite target speed with safe following distance
    let targetSpeed = v.aiDesiredSpeed;
    const safeGap = Math.max(11, speed * 0.85);
    if (blockerGap < 42) {
      if (blockerGap <= 7) {
        targetSpeed = 0;
      } else if (blockerGap < safeGap) {
        targetSpeed = Math.min(targetSpeed, blockerSpeed * Math.max(0.2, (blockerGap - 5) / safeGap));
      } else {
        targetSpeed = Math.min(targetSpeed, blockerSpeed + (blockerGap - safeGap) * 0.35);
      }
    }

    const targetX = THREE.MathUtils.clamp(v.aiTargetLaneX, minX, maxX);
    const dirHeading = travellingSouth ? Math.PI : 0;
    const errX = targetX - v.x;
    // Calm, realistic highway steering gain
    const steerAngleGoal = travellingSouth
      ? THREE.MathUtils.clamp(errX * 0.068, -0.32, 0.32)
      : THREE.MathUtils.clamp(-errX * 0.068, -0.32, 0.32);
    const desiredYaw = dirHeading + steerAngleGoal;
    let dYaw = desiredYaw - v.yaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;

    const spdErr = targetSpeed - speed;
    const throttle = spdErr > 0.6 ? THREE.MathUtils.clamp(0.18 + spdErr * 0.08, 0.16, 0.72) : spdErr > -1.2 ? 0.14 : 0;
    const brake = blockerGap <= 7 && speed > 1.5
      ? 0.9
      : spdErr < -2.2
        ? THREE.MathUtils.clamp((-spdErr - 2.2) * 0.085, 0.08, 0.78)
        : 0;

    return {
      throttle,
      brake,
      steer: THREE.MathUtils.clamp(-dYaw * 2.2, -0.65, 0.65),
      handbrake: false,
    };
  }

  private steerTowardWithAiAvoidance(
    v: VehicleBody,
    goalX: number,
    goalZ: number,
    baseThrottle: number,
    aggressive: boolean
  ): ControlInput {
    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;
    const speed = Math.hypot(v.vx, v.vz);

    let tx = goalX;
    let tz = goalZ;
    let brake = 0;
    let throttle = v.engineStalled ? 0 : baseThrottle;
    let forceSide = 0;

    // Zero-alloc separation & forward-cone avoidance against other AI cars only (never avoid player)
    const fleet = this.trafficVehicles;
    for (let i = 0; i < fleet.length; i++) {
      const other = fleet[i];
      if (other === v) continue;
      const ox = other.x - v.x;
      const oz = other.z - v.z;
      const distSq = ox * ox + oz * oz;
      if (distSq > 34 * 34 || distSq < 0.001) continue;
      const dist = Math.sqrt(distSq);

      const widthSum = (v.spec.width + other.spec.width) * 0.5;
      const lenSum = (v.spec.length + other.spec.length) * 0.5;
      const fwdProj = ox * fwdX + oz * fwdZ;
      const latProj = ox * rightX + oz * rightZ;

      // Forward-cone dodge & headway braking
      const lookAhead = aggressive ? Math.max(18, speed * 0.85) : Math.max(14, speed * 0.75);
      const latSafe = widthSum + 2.6;
      if (fwdProj > -lenSum * 0.3 && fwdProj < lookAhead + lenSum && Math.abs(latProj) < latSafe) {
        const urgency = 1 - THREE.MathUtils.clamp(fwdProj / (lookAhead + lenSum), 0, 1);
        let dodgeDir: number;
        if (Math.abs(latProj) < 0.65) {
          dodgeDir = v.id < other.id ? -1 : 1;
        } else {
          dodgeDir = latProj > 0 ? -1 : 1;
        }
        const push = (5.5 + urgency * 12.0) * dodgeDir;
        tx += rightX * push;
        tz += rightZ * push;
        forceSide += dodgeDir * (0.35 + urgency * 0.65);

        if (fwdProj > 0 && fwdProj < lenSum + 10.5 && Math.abs(latProj) < widthSum + 1.1) {
          throttle = Math.min(throttle, 0.08);
          brake = Math.max(brake, urgency > 0.45 ? 0.95 : 0.5);
        }
      }

      // Close-range radial repulsion so chasing AI fan out around the player instead of dogpiling
      const safeR = widthSum + lenSum + 4.5;
      if (dist < safeR) {
        const rep = ((safeR - dist) / safeR) * 14.0;
        tx -= (ox / dist) * rep;
        tz -= (oz / dist) * rep;
      }
    }

    const desiredYaw = Math.atan2(-(tx - v.x), -(tz - v.z));
    let dYaw = desiredYaw - v.yaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;

    if (brake === 0 && Math.abs(dYaw) > (aggressive ? 1.3 : 0.7)) {
      throttle = Math.min(throttle, aggressive ? 0.52 : 0.35);
      if (!aggressive && Math.abs(dYaw) > 1.2) brake = 0.3;
      if (manualBrake > 0.85 && v.speed > 8) {
        this.vibrateGamepad(0.25, 0.65, 90);
      }
    }

    return {
      throttle: brake > 0.6 ? 0 : throttle,
      brake,
      steer: THREE.MathUtils.clamp(-dYaw * (aggressive ? 2.5 : 2.0) + forceSide * 0.45, -1, 1),
      handbrake: aggressive && Math.abs(dYaw) > 1.7 && speed > 14 && brake < 0.5,
    };
  }

  private applyMotorwayAiAvoidance(
    v: VehicleBody,
    desiredX: number,
    desiredSpeed: number,
    travellingSouth: boolean,
    minX: number,
    maxX: number
  ): { x: number; speed: number; slamBrake: boolean; steerBias: number } {
    const myDirZ = travellingSouth ? 1 : -1;
    const widthSelf = v.spec.width * 0.5;
    const lenSelf = v.spec.length * 0.5;
    const fleet = this.trafficVehicles;

    // Quick check if current desiredX is clear of all other AI cars
    let needDodge = false;
    let maxSpeedCap = desiredSpeed;
    let slamBrake = false;
    let steerBias = 0;

    for (let i = 0; i < fleet.length; i++) {
      const other = fleet[i];
      if (other === v) continue;
      const dxDes = other.x - desiredX;
      const dz = other.z - v.z; // positive => other is south of v
      const along = dz * myDirZ; // positive => other is ahead of v
      const latNow = Math.abs(other.x - v.x);
      // Tight AI-to-AI buffer: prevent contact between teammates WITHOUT neutralizing aggressive cut-offs on the player!
      const latSafe = widthSelf + other.spec.width * 0.5 + 0.85;
      const lenSum = lenSelf + other.spec.length * 0.5;

      const otherDirZ = Math.cos(other.yaw) < 0 ? 1 : -1;
      const isHeadOn = otherDirZ !== myDirZ;
      const aheadWindow = isHeadOn ? 44 : 16;

      if (along > -(lenSum + 2.5) && along < aheadWindow + lenSum) {
        if (Math.abs(dxDes) < latSafe || (latNow < latSafe && along > -lenSum)) {
          needDodge = true;
        }
        // Speed / headway guard strictly against fellow AI cars directly ahead
        if (along > 0 && latNow < widthSelf + other.spec.width * 0.5 + 0.65) {
          const otherSpeed = Math.hypot(other.vx, other.vz);
          if (isHeadOn) {
            if (along < lenSum + 14) {
              maxSpeedCap = Math.min(maxSpeedCap, Math.max(10, desiredSpeed * 0.45));
              if (along < lenSum + 9) slamBrake = true;
            }
          } else {
            if (along < lenSum + 10) {
              maxSpeedCap = Math.min(maxSpeedCap, Math.max(6, otherSpeed - 2));
            }
            if (along < lenSum + 5.5) {
              slamBrake = true;
            }
          }
        }
      }
    }

    const out = this._mwAvoid;
    if (!needDodge) {
      out.x = desiredX;
      out.speed = maxSpeedCap;
      out.slamBrake = slamBrake;
      out.steerBias = steerBias;
      return out;
    }

    // Score candidate lanes across the carriageway to pick the cleanest open lane closest to desiredX
    let bestX = desiredX;
    let bestScore = Infinity;
    const span = maxX - minX;
    const steps = 6;
    for (let s = 0; s <= steps; s++) {
      const cx = minX + (span * s) / steps;
      let score = Math.abs(cx - desiredX) * 2.2;

      for (let i = 0; i < fleet.length; i++) {
        const other = fleet[i];
        if (other === v) continue;
        const along = (other.z - v.z) * myDirZ;
        const lenSum = lenSelf + other.spec.length * 0.5;
        const otherDirZ = Math.cos(other.yaw) < 0 ? 1 : -1;
        const isHeadOn = otherDirZ !== myDirZ;
        const aheadWindow = isHeadOn ? 46 : 18;
        if (along < -(lenSum + 3.0) || along > aheadWindow + lenSum) continue;

        const latClear = widthSelf + other.spec.width * 0.5 + 1.05;
        const latDist = Math.abs(other.x - cx);
        if (latDist < latClear) {
          const proximity = 1 - THREE.MathUtils.clamp(Math.abs(along) / (aheadWindow + lenSum), 0, 1);
          score += (latClear - latDist) * (45 + proximity * 190) + (isHeadOn ? 140 : 60);
        }
        // Symmetric head-on tie-breaker so two AI cars split opposite directions instead of both picking same side
        if (isHeadOn && Math.abs(other.x - v.x) < 1.25) {
          const preferSide = v.id < other.id ? -1 : 1;
          if ((cx - v.x) * preferSide > 0) score -= 6;
        }
      }

      if (score < bestScore) {
        bestScore = score;
        bestX = cx;
      }
    }

    // Add decisive lateral bias so the car gets out of the teammate's lane cleanly
    const shift = bestX - v.x;
    if (Math.abs(shift) > 0.5) {
      steerBias = Math.sign(shift) * (travellingSouth ? -0.34 : 0.34);
    }

    out.x = THREE.MathUtils.clamp(bestX, minX, maxX);
    out.speed = maxSpeedCap;
    out.slamBrake = slamBrake;
    out.steerBias = steerBias;
    return out;
  }

  private getMayhemAiControl(v: VehicleBody): ControlInput {
    const dt = this.lastFixedDt;
    const p = this.playerVehicle;
    const dxP = p.x - v.x;
    const dzP = p.z - v.z; // positive => player is south/behind v when heading north (-Z)
    const distP = Math.hypot(dxP, dzP);
    const speed = Math.hypot(v.vx, v.vz);
    const isMw = (this.(mapId === 'motorway' || mapId === 'gauntlet') || this.mapId === 'gauntlet');

    const nowMs = performance.now();
    const pSpeed = Math.hypot(p.vx, p.vz);
    const playerOnNorth = p.x >= 0;

    v.aiTimer -= dt;
    // Allow early role switch only if the car got left way behind/far ahead relative to a committed maneuver
    const outOfRange = isMw && (dzP > 110 || dzP < -75);
    if (v.aiTimer <= 0 || (outOfRange && v.aiTimer < 2.2)) {
      // Commit to full dashcam road-rage maneuvers (3.5s–6.5s) instead of nervously flipping every second!
      v.aiBrakeCheckActive = false;
      v.aiSwerveDir = Math.random() < 0.5 ? -1 : 1;
      v.aiTimer = 3.5 + Math.random() * 3.0;
      v.visual.setHazardLights(false);
      const roll = Math.random();

      if (!isMw) {
        if (roll < 0.22) v.aiRole = 'rammer';
        else if (roll < 0.40) v.aiRole = 'cutoff';
        else if (roll < 0.56) v.aiRole = 'tailgater';
        else if (roll < 0.72) v.aiRole = 'brakechecker';
        else if (roll < 0.86) v.aiRole = 'swerver';
        else v.aiRole = 'weaver';
      } else {
        // Player heading north (-Z): dzP > 0 means AI is AHEAD of player
        const aiAhead = dzP > 6;
        const aiBeside = Math.abs(dzP) <= 10;
        const aiBehind = dzP < -6;

        // Keep highway traffic flowing in the same direction (no random wrong-way U-turns into your lane)
        if (aiBehind) {
          // Behind you: angry tailgater/bump-drafter, high-speed gap-squeezer, or PIT rammer
          if (roll < 0.48) v.aiRole = 'tailgater';
          else if (roll < 0.76) v.aiRole = 'weaver';
          else v.aiRole = 'rammer';
        } else if (aiBeside) {
          // Door-to-door: squeeze/PIT sideswipe, sudden cut-off, or panic over-correct
          if (roll < 0.55) v.aiRole = 'rammer';
          else if (roll < 0.82) v.aiRole = 'cutoff';
          else v.aiRole = 'swerver';
        } else if (aiAhead) {
          // Ahead of you: last-second no-signal cut-off, hard brake-check, mirror-blocker, or panic fishtail
          if (roll < 0.30) v.aiRole = 'cutoff';
          else if (roll < 0.58) v.aiRole = 'brakechecker';
          else if (roll < 0.78) v.aiRole = 'blocker';
          else v.aiRole = 'swerver';
        } else {
          v.aiRole = roll < 0.5 ? 'cutoff' : 'weaver';
        }
      }
    }

    if (!isMw) {
      // On Desert / Grid Lab arenas: genuinely distinct dashcam attack trajectories targeting ONLY the player
      const pCos = Math.cos(p.yaw);
      const pSin = Math.sin(p.yaw);
      const pFwdX = -pSin;
      const pFwdZ = -pCos;
      const pRightX = pCos;
      const pRightZ = -pSin;

      if (v.aiRole === 'brakechecker') {
        if (distP < 24 && distP > 5) {
          // Hard brake-check with flashing hazards & white tire-lockup smoke!
          v.visual.setHazardLights(Math.floor(nowMs * 0.012) % 2 === 0);
          if (speed > 8 && Math.random() < 0.25) {
            this.vfx.emitPuff(
              'smoke',
              v.x + (Math.random() - 0.5) * 1.3,
              v.y - v.spec.cgHeight + 0.25,
              v.z + (Math.random() - 0.5) * 1.3,
              -v.vx * 0.15,
              0.7 + Math.random() * 0.5,
              -v.vz * 0.15,
              0.55,
              2.6,
              0.65,
              0xe8ecf2
            );
          }
          return { throttle: 0, brake: 1, steer: Math.sin(nowMs * 0.014) * 0.18, handbrake: speed > 18 };
        }
        // Sprint directly into the player's forward lane
        const tx = p.x + pFwdX * 16;
        const tz = p.z + pFwdZ * 16;
        return this.steerTowardWithAiAvoidance(v, tx, tz, 1.0, true);
      }

      if (v.aiRole === 'swerver') {
        // Violent pendulum fishtail with handbrake kicks + tire smoke
        const wave = Math.sin(nowMs * 0.0085 + v.aiSwerveDir);
        const tx = p.x + pRightX * wave * 9.5 + pFwdX * 6;
        const tz = p.z + pRightZ * wave * 9.5 + pFwdZ * 6;
        const ctrl = this.steerTowardWithAiAvoidance(v, tx, tz, 0.96, true);
        if (Math.abs(wave) > 0.82 && speed > 12) {
          ctrl.handbrake = true;
          v.visual.setHazardLights(Math.floor(nowMs * 0.01) % 2 === 0);
          if (Math.random() < 0.24) {
            this.vfx.emitPuff(
              'smoke',
              v.x + (Math.random() - 0.5) * 1.2,
              v.y - v.spec.cgHeight + 0.24,
              v.z + (Math.random() - 0.5) * 1.2,
              -v.vx * 0.12,
              0.65,
              -v.vz * 0.12,
              0.52,
              2.4,
              0.58,
              0xe6eaef
            );
          }
        }
        return ctrl;
      }

      if (v.aiRole === 'rammer') {
        // T-bone angle: aim straight into the player's side door perpendicular to their path
        const sideDot = (v.x - p.x) * pRightX + (v.z - p.z) * pRightZ;
        const attackSide = sideDot >= 0 ? 1 : -1;
        const tx = p.x + p.vx * 0.32 + (distP > 11 ? pRightX * attackSide * 2.2 : 0);
        const tz = p.z + p.vz * 0.32 + (distP > 11 ? pRightZ * attackSide * 2.2 : 0);
        return this.steerTowardWithAiAvoidance(v, tx, tz, 1.0, true);
      }

      if (v.aiRole === 'cutoff') {
        // Cross perpendicularly 7–10m ahead of the player's nose
        const lead = distP > 16 ? 10 : 7;
        const crossSide = v.aiSwerveDir * (distP > 14 ? 8 : -2);
        const tx = p.x + pFwdX * lead + pRightX * crossSide;
        const tz = p.z + pFwdZ * lead + pRightZ * crossSide;
        return this.steerTowardWithAiAvoidance(v, tx, tz, 1.0, true);
      }

      if (v.aiRole === 'tailgater') {
        // Hunt 5–7m behind player's rear bumper, then boost in to rear-end
        const rearDist = distP > 10 ? 6.5 : 0.8;
        const tx = p.x - pFwdX * rearDist + p.vx * 0.25;
        const tz = p.z - pFwdZ * rearDist + p.vz * 0.25;
        if (distP < 12) v.visual.setHazardLights(Math.floor(nowMs * 0.01) % 2 === 0);
        return this.steerTowardWithAiAvoidance(v, tx, tz, 1.0, true);
      }

      // 'weaver': wide fast flanking arc (±12m) slashing past the player's front bumper
      const flank = Math.sin(nowMs * 0.0046 + v.aiSwerveDir) * 12;
      const tx = p.x + pFwdX * 8 + pRightX * flank;
      const tz = p.z + pFwdZ * 8 + pRightZ * flank;
      return this.steerTowardWithAiAvoidance(v, tx, tz, 1.0, true);
    }

    // === Motorway Real-Life Dashcam Aggressive AI (Targets ONLY the player, dodges fellow AI) ===
    const lanes = v.aiOncomingSide ? MOTORWAY_LANES_SOUTH : MOTORWAY_LANES_NORTH;
    const minX = v.aiOncomingSide ? -15.6 : 2.3;
    const maxX = v.aiOncomingSide ? -2.3 : 15.6;

    // Head southbound for oncoming wrong-way lunatics, northbound for same-direction road rage
    const travellingSouth = v.aiRole === 'wrongway' || (v.aiOncomingSide && v.x < -0.5);
    let targetX = THREE.MathUtils.clamp(v.aiTargetLaneX, minX, maxX);
    let targetSpeed = v.aiDesiredSpeed;
    let slamBrake = false;
    let fakeBrakeTap = false;
    let panicHandbrake = false;
    let steerBias = 0;

    if (travellingSouth && v.x > 0.5) {
      // Wrong-way game of chicken inside YOUR carriageway with sharp last-second feint (still dodges AI!)
      const feint = distP < 48 && distP > 14 ? Math.sin(nowMs * 0.0075 + v.aiSwerveDir) * 2.8 : 0;
      const rawTargetX = THREE.MathUtils.clamp(p.x + p.vx * 0.30 + feint, 2.3, 15.6);
      const safe = this.applyMotorwayAiAvoidance(v, rawTargetX, 40, true, 2.3, 15.6);
      v.visual.setHazardLights(distP < 65 && Math.floor(nowMs * 0.009) % 2 === 0);
      const desiredYaw = Math.PI + THREE.MathUtils.clamp((safe.x - v.x) * 0.14, -0.62, 0.62);
      let dYaw = desiredYaw - v.yaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      return {
        throttle: safe.slamBrake ? 0 : speed < safe.speed ? 1.0 : 0.48,
        brake: safe.slamBrake ? 0.9 : 0,
        steer: THREE.MathUtils.clamp(-dYaw * 3.1 + safe.steerBias, -1, 1),
        handbrake: false,
      };
    }

    if (v.aiRole === 'cutoff') {
      // Classic dashcam "no-signal swoop & dive": whips diagonally across lanes inches off your front bumper!
      if (!travellingSouth && playerOnNorth) {
        if (dzP > 2 && dzP < 34) {
          targetX = THREE.MathUtils.clamp(p.x + p.vx * 0.16, 2.4, 15.4);
          steerBias = Math.sign(targetX - v.x) * 0.44;
          targetSpeed = Math.max(20, pSpeed - 2);
          if (dzP < 16 && Math.abs(dxP) < 2.8) {
            fakeBrakeTap = true; // lift/tap brakes mid-cut-off!
            v.visual.setHazardLights(Math.floor(nowMs * 0.012) % 2 === 0);
          }
        } else if (dzP >= -16 && dzP <= 2) {
          // Surge past your front fender in the adjacent lane to set up the swoop
          targetX = p.x + (p.x > 8.4 ? -4.2 : 4.2);
          targetSpeed = Math.max(34, pSpeed + 16);
        } else {
          targetX = p.x + (p.x > 8.4 ? -4.2 : 4.2);
          targetSpeed = Math.max(28, pSpeed + 2);
        }
      }
    } else if (v.aiRole === 'tailgater') {
      // Angry bumper-rider: locks 6m behind you, weaves left/right checking mirrors, then bump-drafts!
      if (!travellingSouth && playerOnNorth) {
        if (dzP < -2 && dzP > -58) {
          const impatientPeek = dzP > -18 ? Math.sin(nowMs * 0.0068 + v.aiSwerveDir) * 1.7 : 0;
          targetX = THREE.MathUtils.clamp(p.x + impatientPeek, 2.4, 15.4);
          // Surge hard to close the gap right onto your rear bumper
          targetSpeed = dzP > -10 ? pSpeed + 7.5 : Math.max(36, pSpeed + 18);
          if (dzP > -15) v.visual.setHazardLights(Math.floor(nowMs * 0.011) % 2 === 0);
        } else if (dzP >= -2) {
          // Already passed you -> pull out aggressively to cut back in
          targetX = p.x + (p.x > 8.4 ? -4.1 : 4.1);
          targetSpeed = Math.max(26, pSpeed - 4);
        }
      }
    } else if (v.aiRole === 'rammer') {
      // Door-to-door squeeze & PIT maneuver: boxes you beside guardrail/median, then slams across the line!
      if (!travellingSouth && playerOnNorth && Math.abs(dzP) < 42) {
        if (Math.abs(dzP) < 12) {
          // Hard door-to-door shove — whips sharp into rear quarter if player pulls ahead!
          const pitAngleBoost = dzP < -1.2 ? 0.48 : 0.38;
          targetX = p.x;
          steerBias = Math.sign(p.x - v.x) * pitAngleBoost;
          targetSpeed = pSpeed + (dzP < -1.2 ? 4.5 : 1.5);
        } else {
          // Aggressively pull alongside in the adjacent lane to trap you
          targetX = p.x + (p.x > 8.4 ? -3.9 : 3.9);
          targetSpeed = Math.max(30, pSpeed + (dzP < 0 ? 15 : -8));
        }
      } else {
        targetX = lanes[Math.floor((Math.abs(Math.sin(nowMs * 0.0008 + v.aiTimer)) * lanes.length)) % lanes.length];
      }
    } else if (v.aiRole === 'brakechecker') {
      // Road-rage brake-check: jumps in front, flashes fake brake tap to bait, then SLAMS 100% ABS brakes + tire smoke!
      if (!travellingSouth && playerOnNorth && dzP > 4 && dzP < 65) {
        targetX = THREE.MathUtils.clamp(p.x + p.vx * 0.22, 2.5, 15.2);
        if (dzP < 32 && Math.abs(dxP) < 4.0) {
          // Real dashcam brake-check pulse: hard slam -> brief release -> slam again
          const cycle = (nowMs * 0.001 + v.aiSwerveDir) % 1.4;
          if (cycle < 1.0) {
            slamBrake = true;
            v.aiBrakeCheckActive = true;
            targetSpeed = 2;
            v.visual.setHazardLights(Math.floor(nowMs * 0.012) % 2 === 0);
          } else {
            targetSpeed = Math.max(12, pSpeed * 0.5);
          }
        } else if (dzP < 48 && Math.abs(dxP) < 5.0) {
          fakeBrakeTap = Math.sin(nowMs * 0.016) > 0.2;
          targetSpeed = Math.max(20, pSpeed - 4);
        } else {
          targetSpeed = Math.max(24, pSpeed - 2);
        }
      } else if (!travellingSouth) {
        targetX = playerOnNorth ? p.x : MOTORWAY_LANES_NORTH[1];
      }
    } else if (v.aiRole === 'swerver') {
      // Panic over-correction ("fishtail"): whips violently left-right across 2 lanes with handbrake kicks + smoke!
      if (!travellingSouth && playerOnNorth && dzP > -2 && dzP < 48) {
        const panicWave = Math.sin(nowMs * 0.0092 + v.aiSwerveDir);
        targetX = THREE.MathUtils.clamp(p.x + panicWave * 4.8, 2.4, 15.4);
        steerBias = Math.sign(panicWave) * 0.40;
        if (Math.abs(panicWave) > 0.78 && speed > 16) {
          panicHandbrake = true;
          v.visual.setHazardLights(Math.floor(nowMs * 0.011) % 2 === 0);
        }
      } else if (Math.abs(v.aiTimer) < 0.12) {
        v.aiTargetLaneX = lanes[Math.floor(Math.random() * lanes.length)];
      }
    } else if (v.aiRole === 'weaver') {
      // "No-hesi" high-speed gap-squeezer: rockets past cutting inches off your front bumper!
      const closePass = !travellingSouth && playerOnNorth && dzP > -34 && dzP < 24;
      if (closePass) {
        const cutAcross = dzP > -4 ? p.x : p.x + v.aiSwerveDir * 3.8;
        targetX = THREE.MathUtils.clamp(cutAcross, 2.4, 15.4);
        steerBias = Math.sign(targetX - v.x) * 0.42;
        targetSpeed = Math.max(44, pSpeed + 17);
      } else {
        const wave = Math.sin(nowMs * 0.0056 + v.aiDesiredSpeed * 0.5);
        targetX = (travellingSouth ? -8.4 : 8.4) + wave * 5.6;
        targetSpeed = 39 + Math.cos(nowMs * 0.0028) * 12;
      }
    } else if (v.aiRole === 'blocker') {
      // Rolling roadblock / mirror-blocker: aggressively matches every lane change while slowing down!
      if (!travellingSouth && playerOnNorth && dzP > 4 && dzP < 76) {
        targetX = THREE.MathUtils.clamp(p.x + p.vx * 0.46, 2.4, 15.4);
        steerBias = Math.sign(targetX - v.x) * 0.32;
        targetSpeed = Math.min(25, Math.max(11, pSpeed - 10));
        if (Math.abs(dxP) < 3.4 && dzP < 24) fakeBrakeTap = true;
      } else {
        targetX = travellingSouth ? MOTORWAY_LANES_SOUTH[1] : MOTORWAY_LANES_NORTH[1];
      }
    }

    // Clamp away from guardrails and solid concrete median so AI doesn't endlessly grind walls
    targetX = THREE.MathUtils.clamp(targetX, minX, maxX);
    if (v.aiOncomingSide && v.x < -15.4) targetX = -11.5;
    if (!v.aiOncomingSide && v.x > 15.4) targetX = 11.5;
    if (!v.aiOncomingSide && v.x < 2.1) targetX = 5.4;

    // Actively dodge fellow AI cars & avoid rear-ending / head-oning teammates!
    const safe = this.applyMotorwayAiAvoidance(v, targetX, targetSpeed, travellingSouth, minX, maxX);
    targetX = safe.x;
    targetSpeed = safe.speed;
    if (safe.slamBrake) slamBrake = true;
    if (safe.steerBias !== 0) steerBias = safe.steerBias;

    // Emit crisp white tire-lockup smoke during ABS brake-checks & panic fishtails (rate-limited for Chromebooks)
    if ((slamBrake && v.aiBrakeCheckActive && speed > 10) || panicHandbrake) {
      if (Math.random() < 0.24) {
        this.vfx.emitPuff(
          'smoke',
          v.x + (Math.random() - 0.5) * 1.35,
          v.y - v.spec.cgHeight + 0.25,
          v.z + (Math.random() - 0.5) * 1.35,
          -v.vx * 0.14,
          0.65 + Math.random() * 0.45,
          -v.vz * 0.14,
          0.55,
          2.6,
          0.65,
          0xe9edf2
        );
      }
    }

    const dirHeading = travellingSouth ? Math.PI : 0;
    const errX = targetX - v.x;
    // Snappy dashcam lane-whip gain (replaces sluggish 0.082 highway cruise merging)
    const steerAngleGoal = travellingSouth
      ? THREE.MathUtils.clamp(errX * 0.14, -0.62, 0.62)
      : THREE.MathUtils.clamp(-errX * 0.14, -0.62, 0.62);
    const desiredYaw = dirHeading + steerAngleGoal;
    let dYaw = desiredYaw - v.yaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;

    const throttle = slamBrake ? 0 : speed < targetSpeed ? (v.aiRole === 'weaver' || v.aiRole === 'tailgater' || v.aiRole === 'cutoff' ? 1.0 : 0.96) : 0.24;
    const brake = slamBrake ? 1.0 : fakeBrakeTap ? 0.26 : speed > targetSpeed + 6 ? 0.45 : 0;
    return {
      throttle,
      brake,
      steer: THREE.MathUtils.clamp(-dYaw * 3.05 + steerBias, -1, 1),
      handbrake: panicHandbrake || (slamBrake && v.aiBrakeCheckActive && speed > 22 && Math.abs(dxP) > 1.8),
    };
  }

  private wrapAndRecycleMotorway() {
    if (this.mapId !== 'motorway') return;
    const p = this.playerVehicle;
    // Seamlessly wrap player & camera when reaching either end of the 920m motorway deck
    let wrapDelta = 0;
    if (p.z < -MOTORWAY_WRAP_Z) wrapDelta = MOTORWAY_WRAP_Z * 2;
    else if (p.z > MOTORWAY_WRAP_Z) wrapDelta = -MOTORWAY_WRAP_Z * 2;

    if (wrapDelta !== 0) {
      p.z += wrapDelta;
      this.camPos.z += wrapDelta;
      this.camLook.z += wrapDelta;
      this.impactCamPoint.z += wrapDelta;
      for (const tv of this.trafficVehicles) {
        tv.z += wrapDelta;
      }
      this.fsdV4.notifyMotorwayWrap(wrapDelta);
      this.fsdV5.notifyMotorwayWrap(wrapDelta);
    }

    // Recycle distant, flipped, or stalled AI traffic smoothly ahead/flanking the player so action never dies!
    for (let i = 0; i < this.trafficVehicles.length; i++) {
      const tv = this.trafficVehicles[i];
      const dz = tv.z - p.z;
      const tooFarBehind = dz > 140;
      const tooFarAhead = dz < -250;
      const deadFar = (tv.engineStalled || tv.flipped) && Math.abs(dz) > 95;
      if (!tooFarBehind && !tooFarAhead && !deadFar) continue;

      // Keep recycled highway cars on the right carriageway side without crossing the median
      const isNormalMw = this.trafficMode === 'traffic';
      const makeWrongWay = false;
      const oncomingSide = isNormalMw ? tv.aiOncomingSide : false;
      const lanePool = oncomingSide ? MOTORWAY_LANES_SOUTH : MOTORWAY_LANES_NORTH;

      // Pick a lane & Z slot clear of other AI cars so recycled cars never spawn inside each other
      let lane = lanePool[Math.floor(Math.random() * lanePool.length)];
      let nextZ = p.z - (115 + Math.random() * 85);
      for (let attempt = 0; attempt < 6; attempt++) {
        const candLane = lanePool[Math.floor(Math.random() * lanePool.length)];
        const spawnOffset = !isNormalMw && !makeWrongWay && !oncomingSide && Math.random() < 0.26
          ? 24 + Math.random() * 20 // right behind player for mayhem tailgater / weaver
          : -(115 + Math.random() * 110); // smoothly ahead of player
        let candZ = p.z + spawnOffset;
        if (candZ < -MOTORWAY_WRAP_Z + 12) candZ += MOTORWAY_WRAP_Z * 2;
        if (candZ > MOTORWAY_WRAP_Z - 12) candZ -= MOTORWAY_WRAP_Z * 2;

        let blocked = false;
        for (let j = 0; j < this.trafficVehicles.length; j++) {
          const other = this.trafficVehicles[j];
          if (other === tv) continue;
          if (Math.abs(other.x - candLane) < 3.6 && Math.abs(other.z - candZ) < 34) {
            blocked = true;
            break;
          }
        }
        lane = candLane;
        nextZ = candZ;
        if (!blocked) break;
      }

      tv.x = lane;
      tv.z = nextZ;
      tv.y = tv.spec.cgHeight + 0.08;
      tv.vx = 0;
      tv.vy = 0;
      const travellingSouth = makeWrongWay || oncomingSide;
      tv.yaw = travellingSouth ? Math.PI : 0;
      tv.yawRate = 0;
      tv.pitch = 0;
      tv.pitchVel = 0;
      tv.roll = 0;
      tv.rollVel = 0;
      tv.aiOncomingSide = oncomingSide;
      tv.aiTargetLaneX = lane;
      tv.aiBrakeCheckActive = false;
      tv.trafficWaypoint = 0;
      if (isNormalMw) {
        // Assign natural highway cruising speed per lane (slow outer, faster inner)
        const laneIdx = Math.abs(lane) < 6 ? 0 : Math.abs(lane) < 10 ? 1 : 2;
        tv.aiDesiredSpeed = tv.spec.id === 'bus' ? 21 : (laneIdx === 0 ? 22 : laneIdx === 1 ? 26.5 : 32) + Math.random() * 2.5;
        tv.vz = (travellingSouth ? 1 : -1) * tv.aiDesiredSpeed * 0.92;
        tv.aiTimer = 2.5 + Math.random() * 2.5;
      } else {
        const spawnedBehind = nextZ > p.z;
        const roles: Array<VehicleBody['aiRole']> = spawnedBehind
          ? ['tailgater', 'weaver', 'rammer']
          : ['cutoff', 'brakechecker', 'rammer', 'swerver', 'blocker'];
        tv.aiRole = makeWrongWay ? 'wrongway' : roles[Math.floor(Math.random() * roles.length)];
        tv.aiDesiredSpeed = makeWrongWay ? 34 + Math.random() * 10 : spawnedBehind ? 40 + Math.random() * 12 : 28 + Math.random() * 14;
        tv.vz = (travellingSouth ? 1 : -1) * tv.aiDesiredSpeed * 0.78;
        tv.aiTimer = 3.5 + Math.random() * 3.0;
      }
      tv.damage = this.emptyDamage();
      tv.onFire = false;
      tv.engineStalled = false;
      tv.flipped = false;
      tv.wheelToeBend = [0, 0, 0, 0];
      tv.wheelCamberBend = [0, 0, 0, 0];
      tv.visual.wheelDetached = [false, false, false, false];
      tv.visual.resetVisual();
      tv.visual.setNightLights(false);
      tv.visual.setHazardLights(false);
    }
  }

  private stepPhysics(dt: number) {
    this.wrapAndRecycleMotorway();
    for (let i = 0; i < this.vehicles.length; i++) {
      this.stepVehicle(this.vehicles[i], dt);
    }
    for (let i = 0; i < this.vehicles.length; i++) {
      for (let j = i + 1; j < this.vehicles.length; j++) {
        this.resolveVehiclePairCollision(this.vehicles[i], this.vehicles[j]);
      }
    }
    for (let i = 0; i < this.vehicles.length; i++) {
      this.resolveStaticCollisions(this.vehicles[i]);
    }
    this.stepProps(dt);
  }

  private stepVehicle(v: VehicleBody, dt: number) {
    const spec = v.spec;
    const ctrl = this.getCombinedControl(v, v.isPlayer ? dt : 0);

    if (v.isPlayer && (this.fsdV4.isLearningMode() || this.fsdV5.isLearningMode()) && !this.crashTestActive) {
      this.syncFsdSnapshots(v);
      const maxSlip = Math.max(
        Math.abs(v.wheelSlips[0]),
        Math.abs(v.wheelSlips[1]),
        Math.abs(v.wheelSlips[2]),
        Math.abs(v.wheelSlips[3])
      );
      const learner = this.fsdV5.isLearningMode() ? this.fsdV5 : this.fsdV4;
      learner.observeManualDrive(
        dt,
        this.mapId,
        this._fsdPlayerSnap,
        this._fsdTrafficSnaps,
        this.world.colliders,
        this._fsdPropSnaps,
        ctrl,
        maxSlip
      );
    }

    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    const vLong = v.vx * fwdX + v.vz * fwdZ;
    const vLat = v.vx * rightX + v.vz * rightZ;
    const speed = Math.hypot(vLong, vLat);

    const speedFactor = 1 / (1 + speed * 0.052);
    const maxSteer = spec.steerAngleMax * (0.34 + 0.66 * speedFactor);
    const dmgPull = (v.damage.wheels[1] - v.damage.wheels[0]) * 0.045;
    const targetSteer = -ctrl.steer * maxSteer + dmgPull;
    v.steerAngle = THREE.MathUtils.damp(v.steerAngle, targetSteer, ctrl.steer !== 0 ? 9.5 : 14, dt);

    const hw = spec.trackWidth * 0.5;
    const hl = spec.wheelBase * 0.5;
    const wheelLocal: Array<[number, number]> = [
      [-hw, -hl], [hw, -hl], [-hw, hl], [hw, hl],
    ];

    let avgGroundY = 0;
    let avgNx = 0;
    let avgNz = 0;
    let avgDrag = 0;
    let anyGrounded = false;
    const wheelSurface: SurfaceType[] = ['tarmac', 'tarmac', 'tarmac', 'tarmac'];
    const wheelMu: number[] = [1, 1, 1, 1];

    for (let i = 0; i < 4; i++) {
      const lx = wheelLocal[i][0];
      const lz = wheelLocal[i][1];
      const wx = v.x + lx * rightX + lz * (-fwdX);
      const wz = v.z + lx * rightZ + lz * (-fwdZ);
      const sInfo = querySurfaceInfo(wx, wz, this.mapId);
      v.wheelGroundY[i] = sInfo.height;
      wheelSurface[i] = sInfo.surface;
      wheelMu[i] = sInfo.friction;
      avgGroundY += sInfo.height * 0.25;
      avgNx += sInfo.nx * 0.25;
      avgNz += sInfo.nz * 0.25;
      avgDrag += sInfo.rollingDrag * 0.25;
    }
    v.surface = wheelSurface[0];

    const restY = avgGroundY + spec.cgHeight;
    const prevVy = v.vy;
    const heightError = restY - v.y;

    if (heightError >= -0.22) {
      anyGrounded = true;
      if (!v.grounded && v.airTime > 0.25) {
        const impactVy = Math.abs(prevVy);
        if (impactVy > 2.2) {
          this.audio.playSuspensionThud(Math.min(1, impactVy / 10));
          this.camShake = Math.max(this.camShake, Math.min(0.48, impactVy * 0.032));
          if (v.isPlayer) {
            const landStr = THREE.MathUtils.clamp(impactVy / 10, 0.18, 0.85);
            this.triggerRumble(landStr, landStr * 0.35, 115);
          }
          if (impactVy > 7.5) {
            this.applyStructuralDamage(v, new THREE.Vector3(0, -0.35, 0), new THREE.Vector3(0, 1, 0), impactVy * 1.15, 0);
          }
        }
      }
      v.airTime = 0;
      const kVert = spec.suspensionStiffness * 1.65;
      const cVert = spec.suspensionDamping * 2.25;
      const fVert = Math.max(0, heightError * kVert - v.vy * cVert + spec.mass * GRAVITY);
      v.vy += (fVert / spec.mass - GRAVITY) * dt;
      v.y += v.vy * dt;
      if (v.y < avgGroundY + spec.clearance + 0.08) {
        v.y = avgGroundY + spec.clearance + 0.08;
        if (v.vy < 0) v.vy = 0;
      }
    } else {
      anyGrounded = false;
      v.airTime += dt;
      v.vy -= GRAVITY * dt;
      v.y += v.vy * dt;
    }
    v.grounded = anyGrounded;

    const frontAvgY = (v.wheelGroundY[0] + v.wheelGroundY[1]) * 0.5;
    const rearAvgY = (v.wheelGroundY[2] + v.wheelGroundY[3]) * 0.5;
    const leftAvgY = (v.wheelGroundY[0] + v.wheelGroundY[2]) * 0.5;
    const rightAvgY = (v.wheelGroundY[1] + v.wheelGroundY[3]) * 0.5;
    const groundPitch = Math.atan2(frontAvgY - rearAvgY, spec.wheelBase);
    const groundRoll = Math.atan2(rightAvgY - leftAvgY, spec.trackWidth);

    const staticLoad = (spec.mass * GRAVITY) * 0.25;
    const dFzLong = (spec.mass * v.longAccelFilt * spec.cgHeight) / (2 * spec.wheelBase);
    const dFzLat = (spec.mass * v.latAccelFilt * spec.cgHeight) / (2 * spec.trackWidth);

    const fzRaw: [number, number, number, number] = [
      staticLoad - dFzLong - dFzLat,
      staticLoad - dFzLong + dFzLat,
      staticLoad + dFzLong - dFzLat,
      staticLoad + dFzLong + dFzLat,
    ];
    for (let i = 0; i < 4; i++) {
      fzRaw[i] = THREE.MathUtils.clamp(fzRaw[i], staticLoad * 0.18, staticLoad * 1.95);
      v.wheelLoads[i] = fzRaw[i] / staticLoad;
    }

    // Detached wheel causes corner to drop dramatically & shower scraping sparks!
    let dropPitch = 0;
    let dropRoll = 0;
    for (let i = 0; i < 4; i++) {
      if (v.visual.wheelDetached[i]) {
        dropPitch += i < 2 ? -0.05 : 0.05;
        dropRoll += i % 2 === 0 ? -0.06 : 0.06;
        if (anyGrounded && speed > 2.2 && Math.random() < 0.48) {
          const wx = v.x + wheelLocal[i][0] * rightX + wheelLocal[i][1] * (-fwdX);
          const wz = v.z + wheelLocal[i][0] * rightZ + wheelLocal[i][1] * (-fwdZ);
          this.vfx.emitSparks(wx, v.wheelGroundY[i] + 0.08, wz, 2, v.vx * 0.45, 2.0, v.vz * 0.45, 9);
          if (v.isPlayer) this.scrapeIntensity = Math.max(this.scrapeIntensity, Math.min(1, speed / 22));
        }
      }
    }

    const targetPitch = (anyGrounded ? groundPitch : 0) + dropPitch + THREE.MathUtils.clamp(v.longAccelFilt * 0.0082, -0.14, 0.12);
    const targetRoll = (anyGrounded ? groundRoll : 0) + dropRoll + THREE.MathUtils.clamp(v.latAccelFilt * 0.0098, -0.18, 0.18);
    v.pitchVel += ((targetPitch - v.pitch) * 68 - v.pitchVel * 9.2) * dt;
    v.rollVel += ((targetRoll - v.roll) * 62 - v.rollVel * 8.6) * dt;
    v.pitch += v.pitchVel * dt;
    v.roll += v.rollVel * dt;

    for (let i = 0; i < 4; i++) {
      const targetComp = v.visual.wheelDetached[i]
        ? 0.15
        : anyGrounded
          ? THREE.MathUtils.clamp((v.wheelLoads[i] - 1) * 0.085, -0.14, 0.15)
          : -0.16;
      v.wheelComp[i] = THREE.MathUtils.damp(v.wheelComp[i], targetComp, 16, dt);
    }

    // Drive & Reverse force (snappy reverse!)
    let sumFxLocal = 0;
    let sumFzLocal = 0;
    let sumYawTorque = 0;

    const isReversing = this.manualGearbox ? v.gearIdx === -1 : ctrl.brake > 0.1 && vLong < 2.2;
    const dmgPowerMult = v.engineStalled ? 0 : 1 - v.damage.engine * 0.55;
    const throttleForceTotal =
      ctrl.throttle > 0.01 && !isReversing && !v.engineStalled
        ? ctrl.throttle * spec.engineForce * dmgPowerMult * (speed > spec.maxSpeed ? 0 : 1 - Math.pow(speed / spec.maxSpeed, 2.4) * 0.6)
        : 0;
    const revSpeedNorm = Math.min(1, Math.max(0, -vLong) / 30);
    const reverseDrive = this.manualGearbox ? ctrl.throttle : ctrl.brake;
    const reverseForceTotal =
      isReversing && vLong > -30 && !v.engineStalled
        ? -reverseDrive * spec.engineForce * 0.86 * dmgPowerMult * (1 - revSpeedNorm * revSpeedNorm * 0.45)
        : 0;
    const brakeForceTotal = !isReversing && ctrl.brake > 0.01 ? ctrl.brake * spec.brakeForce : 0;

    if (anyGrounded) {
      for (let i = 0; i < 4; i++) {
        const isFront = i < 2;
        const lx = wheelLocal[i][0];
        const lz = wheelLocal[i][1];
        const fzCorner = fzRaw[i];

        const loadRatio = v.wheelLoads[i];
        const loadSens = THREE.MathUtils.clamp(1.06 - 0.11 * (loadRatio - 1), 0.78, 1.20);
        const surfP = SURFACE_PACEJKA[wheelSurface[i]];
        const rearBias = isFront ? 1.0 : 1.12;
        const dmgGripMult = v.visual.wheelDetached[i] ? 0.12 : 1 - v.damage.wheels[i] * 0.32;
        const muEff = wheelMu[i] * surfP.muScale * loadSens * rearBias * dmgGripMult;
        const maxTireForce = muEff * fzCorner;

        const wvLong = vLong + v.yawRate * lx;
        const wvLat = vLat + v.yawRate * lz;

        const delta = isFront ? v.steerAngle * (i === 0 ? 1.03 : 0.97) : 0;
        const cosD = Math.cos(delta);
        const sinD = Math.sin(delta);
        const wLongRot = wvLong * cosD - wvLat * sinD;
        const wLatRot = wvLong * sinD + wvLat * cosD;

        const denom = Math.max(1.8, Math.abs(wLongRot));
        const slipRad = Math.atan2(wLatRot, denom);
        v.wheelSlips[i] = THREE.MathUtils.radToDeg(slipRad);

        let driveShare = 0;
        if (v.drivetrain === 'RWD') driveShare = isFront ? 0 : 0.5;
        else if (v.drivetrain === 'FWD') driveShare = isFront ? 0.5 : 0;
        else driveShare = isFront ? 0.24 : 0.26;

        let fxWheel = (throttleForceTotal + reverseForceTotal) * driveShare;

        if (brakeForceTotal > 0.1) {
          const bShare = isFront ? 0.32 : 0.18;
          const sign = Math.abs(wLongRot) > 0.25 ? Math.sign(wLongRot) : 0;
          // ABS pulses high brake force to preserve steering!
          const absPulse = this.absEnabled && Math.abs(wLongRot) > 3 ? (Math.sin(performance.now() * 0.045) > 0 ? 0.92 : 0.72) : 1.0;
          fxWheel -= sign * brakeForceTotal * bShare * absPulse;
        }

        const isRearLocked = !isFront && ctrl.handbrake;
        if (isRearLocked) {
          const sign = Math.abs(wLongRot) > 0.2 ? Math.sign(wLongRot) : 0;
          fxWheel = -sign * maxTireForce * 0.92;
        }

        if (this.tcEnabled && !isRearLocked && fxWheel > maxTireForce * 0.80) {
          fxWheel = maxTireForce * 0.80;
        }

        let fyFactor = pacejkaLat(slipRad, surfP.B, surfP.C, surfP.E);
        if (isRearLocked) fyFactor *= 0.24;
        let fyWheel = -fyFactor * maxTireForce;

        const fMag = Math.hypot(fxWheel, fyWheel);
        if (fMag > maxTireForce && fMag > 1e-4) {
          if (this.tcEnabled && !isRearLocked && Math.abs(fxWheel) > 0) {
            const availLat = Math.min(Math.abs(fyWheel), maxTireForce * 0.90);
            const availLong = Math.sqrt(Math.max(0, maxTireForce * maxTireForce - availLat * availLat));
            fyWheel = Math.sign(fyWheel) * availLat;
            fxWheel = Math.sign(fxWheel) * Math.min(Math.abs(fxWheel), availLong);
          } else {
            const s = maxTireForce / fMag;
            fxWheel *= s;
            fyWheel *= s;
          }
        }

        const fCarLong = fxWheel * cosD + fyWheel * sinD;
        const fCarLat = -fxWheel * sinD + fyWheel * cosD;

        sumFxLocal += fCarLat;
        sumFzLocal += -fCarLong;
        sumYawTorque += fCarLat * lz + fCarLong * lx;

        const absSlip = Math.abs(v.wheelSlips[i]);
        const slipThresh = wheelSurface[i] === 'tarmac' || wheelSurface[i] === 'steel' ? 12.5 : 8.5;
        const isSkidding =
          !v.visual.wheelDetached[i] &&
          ((absSlip > slipThresh && speed > 4.2) ||
            (isRearLocked && speed > 2.8) ||
            (Math.abs(fxWheel) > maxTireForce * 0.95 && speed > 5.0));
        if (isSkidding && Math.random() < 0.42) {
          const wx = v.x + lx * rightX + lz * (-fwdX);
          const wz = v.z + lx * rightZ + lz * (-fwdZ);
          const gy = v.wheelGroundY[i];
          this.vfx.addSkidMark(wx, gy, wz, v.yaw + delta, wheelSurface[i] === 'wet', wheelSurface[i] === 'gravel' || wheelSurface[i] === 'sand');
          if (Math.random() < 0.45) {
            const col = wheelSurface[i] === 'wet' ? 0xcad8e5 : wheelSurface[i] === 'ice' ? 0xe8f5ff : wheelSurface[i] === 'gravel' || wheelSurface[i] === 'sand' ? 0xb89c78 : 0xe2e6eb;
            this.vfx.emitPuff(wheelSurface[i] === 'gravel' || wheelSurface[i] === 'sand' ? 'dust' : 'smoke', wx, gy + 0.2, wz, v.vx * 0.16 + (Math.random() - 0.5) * 1.4, 0.95 + Math.random(), v.vz * 0.16 + (Math.random() - 0.5) * 1.4, 0.62, 1.8, 0.8, col);
          }
        }
      }
    }

    const slopeFx = avgNx * spec.mass * GRAVITY * 0.45;
    const slopeFz = avgNz * spec.mass * GRAVITY * 0.45;
    const dragMag = 0.52 * speed * speed + avgDrag * spec.mass * GRAVITY * Math.min(1, speed * 0.35);
    const dragFx = speed > 0.1 ? (-v.vx / speed) * dragMag : 0;
    const dragFz = speed > 0.1 ? (-v.vz / speed) * dragMag : 0;

    v.longAccelFilt = THREE.MathUtils.damp(v.longAccelFilt, -sumFzLocal / spec.mass, 12, dt);
    v.latAccelFilt = THREE.MathUtils.damp(v.latAccelFilt, -sumFxLocal / spec.mass, 12, dt);
    v.longG = v.longAccelFilt / GRAVITY;
    v.latG = v.latAccelFilt / GRAVITY;

    const worldFx = sumFxLocal * rightX + (-sumFzLocal) * fwdX + dragFx + slopeFx;
    const worldFz = sumFxLocal * rightZ + (-sumFzLocal) * fwdZ + dragFz + slopeFz;
    v.vx += (worldFx / spec.mass) * dt;
    v.vz += (worldFz / spec.mass) * dt;

    const inertiaY = spec.mass * (spec.length * spec.length + spec.width * spec.width) / 10.5;
    const yawDamp = anyGrounded ? (ctrl.handbrake ? 0.9 : this.tcEnabled ? 3.1 : 1.75) : 0.25;
    v.yawRate += (sumYawTorque / inertiaY - v.yawRate * yawDamp) * dt;
    v.yawRate = THREE.MathUtils.clamp(v.yawRate, -4.2, 4.2);

    if (speed < 0.25 && ctrl.throttle < 0.05 && (ctrl.brake > 0.05 || ctrl.handbrake)) {
      v.vx *= 0.85;
      v.vz *= 0.85;
      v.yawRate *= 0.85;
    }

    v.x += v.vx * dt;
    v.z += v.vz * dt;
    v.yaw += v.yawRate * dt;

    if (this.mapId !== 'motorway') {
      if (Math.abs(v.x) > WORLD_BOUND) {
        v.x = Math.sign(v.x) * WORLD_BOUND;
        v.vx = -v.vx * 0.25;
      }
      if (Math.abs(v.z) > WORLD_BOUND) {
        v.z = Math.sign(v.z) * WORLD_BOUND;
        v.vz = -v.vz * 0.25;
      }
    }

    v.driftAngleDeg = speed > 2.2
      ? THREE.MathUtils.radToDeg(Math.atan2(vLat, Math.max(0.5, Math.abs(vLong))))
      : THREE.MathUtils.damp(v.driftAngleDeg, 0, 8, dt);

    // Transmission & RPM
    if (isReversing) {
      v.gear = 'R';
      v.rpmRatio = THREE.MathUtils.clamp(0.18 + Math.abs(vLong) / 28, 0.16, 0.96);
    } else if (!this.manualGearbox && speed < 0.4 && ctrl.throttle < 0.05) {
      v.gear = 'N';
      v.gearIdx = 0;
      v.rpmRatio = THREE.MathUtils.damp(v.rpmRatio, 0.13, 8, dt);
    } else if (this.manualGearbox) {
      v.gear = v.gearIdx === -1 ? 'R' : v.gearIdx === 0 ? 'N' : String(v.gearIdx);
      const gearRatio = Math.max(1, v.gearIdx);
      const maxForGear = (spec.maxSpeed / 6) * gearRatio;
      v.rpmRatio = THREE.MathUtils.clamp(0.18 + (Math.abs(vLong) / Math.max(4, maxForGear)) * 0.78, 0.14, 1.0);
    } else {
      const speedNorm = Math.min(1, Math.max(0, vLong) / spec.maxSpeed);
      const prevG = v.gearIdx;
      const gIdx = Math.min(5, Math.floor(speedNorm * 6));
      v.gearIdx = gIdx + 1;
      v.gear = String(v.gearIdx);
      if (v.isPlayer && prevG > 0 && v.gearIdx > prevG) {
        this.audio.playGearShift();
        this.addHapticPulse(0.22, 0.16);
      }
      const gearLow = gIdx / 6;
      const inGear = (speedNorm - gearLow) / (1 / 6);
      v.rpmRatio = THREE.MathUtils.damp(v.rpmRatio, THREE.MathUtils.clamp(0.24 + inGear * 0.72 + ctrl.throttle * 0.06, 0.14, 0.99), 10, dt);
    }

    v.wheelSpin += (vLong / spec.wheelRadius) * dt;

    // 3-Stage Engine Damage: Steam -> Dark Oil Smoke -> Fire + Scorch
    if (v.damage.engine > 0.30) {
      v.fireTimer += dt;
      const hx = v.x + fwdX * (spec.length * 0.36);
      const hz = v.z + fwdZ * (spec.length * 0.36);
      if (v.fireTimer > (v.onFire ? 0.045 : 0.095)) {
        v.fireTimer = 0;
        if (v.onFire) {
          this.vfx.emitPuff('smoke', hx + (Math.random() - 0.5) * 0.6, v.y + 0.75, hz + (Math.random() - 0.5) * 0.6, v.vx * 0.1 + (Math.random() - 0.5) * 0.7, 2.2 + Math.random() * 1.4, v.vz * 0.1 + (Math.random() - 0.5) * 0.7, 1.05, 3.2, 2.4, 0x1e1f22);
          this.vfx.emitPuff('fire', hx + (Math.random() - 0.5) * 0.5, v.y + 0.42, hz + (Math.random() - 0.5) * 0.5, v.vx * 0.08 + (Math.random() - 0.5) * 0.45, 2.4 + Math.random() * 1.6, v.vz * 0.08 + (Math.random() - 0.5) * 0.45, 0.85, 0.95, 0.45, Math.random() < 0.38 ? 0xffe46b : 0xff6b1a);
          if (Math.random() < 0.35) this.vfx.emitSparks(hx, v.y + 0.5, hz, 2, v.vx * 0.1, 4.5, v.vz * 0.1, 5.5);
          v.visual.fireLight.visible = true;
          v.visual.fireLight.intensity = 6 + Math.random() * 9;
          v.visual.scorchFront(0.015);
        } else if (v.damage.engine > 0.52) {
          this.vfx.emitPuff('smoke', hx, v.y + 0.62, hz, v.vx * 0.12 + (Math.random() - 0.5) * 0.4, 1.85, v.vz * 0.12 + (Math.random() - 0.5) * 0.4, 0.65, 2.0, 1.8, 0x45494f);
        } else {
          this.vfx.emitPuff('steam', hx, v.y + 0.58, hz, v.vx * 0.15 + (Math.random() - 0.5) * 0.3, 1.7, v.vz * 0.15 + (Math.random() - 0.5) * 0.3, 0.52, 1.8, 1.35, 0xe8edf2);
        }
      }
    } else {
      v.visual.fireLight.visible = false;
      v.visual.fireLight.intensity = 0;
    }

    // Sync Visual Mesh
    v.visual.root.position.set(v.x, v.y, v.z);
    v.visual.root.rotation.y = v.yaw;
    v.visual.bodyGroup.rotation.set(v.pitch, 0, v.roll);
    v.visual.steeringWheelMesh.rotation.z = -v.steerAngle * 3.8;
    v.visual.shadowMesh.position.y = avgGroundY - v.y + 0.04;

    const restWheelY = -spec.cgHeight + spec.wheelRadius;
    for (let i = 0; i < 4; i++) {
      const wg = v.visual.wheelGroups[i];
      if (!v.visual.wheelDetached[i]) {
        wg.position.y = restWheelY + v.wheelComp[i];
        wg.rotation.y = (i < 2 ? v.steerAngle : 0) + v.wheelToeBend[i];
        wg.rotation.z = v.wheelCamberBend[i];
        v.visual.wheelSpinGroups[i].rotation.x = -v.wheelSpin;
      }
    }
    for (const extra of v.visual.extraRearSpinGroups) {
      extra.rotation.x = -v.wheelSpin;
    }
    if (v.visual.syncFromPhysics) {
      v.visual.syncFromPhysics(
        v.wheelComp,
        v.steerAngle,
        v.wheelSpin,
        v.wheelToeBend,
        v.wheelCamberBend,
        v.visual.wheelDetached
      );
    }
    v.visual.setBrakeLights(ctrl.brake > 0.05 && !isReversing, isReversing);
  }

  private computeObbSat2D(
    ax: number, az: number, ahw: number, ahl: number, aYaw: number,
    bx: number, bz: number, bhw: number, bhl: number, bYaw: number,
    out: { overlap: number; nx: number; nz: number; hitWx: number; hitWz: number }
  ): boolean {
    const aRx = Math.cos(aYaw), aRz = -Math.sin(aYaw);
    const aZx = Math.sin(aYaw), aZz = Math.cos(aYaw);
    const bRx = Math.cos(bYaw), bRz = -Math.sin(bYaw);
    const bZx = Math.sin(bYaw), bZz = Math.cos(bYaw);

    const dx = bx - ax;
    const dz = bz - az;

    let minOverlap = Infinity;
    let bestNx = 0;
    let bestNz = 0;
    let refIsA = true;

    const axesX = this._satAxesX;
    const axesZ = this._satAxesZ;
    const axesRefA = this._satAxesRefA;
    axesX[0] = aRx; axesZ[0] = aRz; axesRefA[0] = true;
    axesX[1] = aZx; axesZ[1] = aZz; axesRefA[1] = true;
    axesX[2] = bRx; axesZ[2] = bRz; axesRefA[2] = false;
    axesX[3] = bZx; axesZ[3] = bZz; axesRefA[3] = false;

    for (let i = 0; i < 4; i++) {
      const ux = axesX[i];
      const uz = axesZ[i];
      const rA = ahw * Math.abs(ux * aRx + uz * aRz) + ahl * Math.abs(ux * aZx + uz * aZz);
      const rB = bhw * Math.abs(ux * bRx + uz * bRz) + bhl * Math.abs(ux * bZx + uz * bZz);
      const proj = dx * ux + dz * uz;
      const ov = rA + rB - Math.abs(proj);
      if (ov <= 0) return false;
      if (ov < minOverlap) {
        minOverlap = ov;
        const sign = proj >= 0 ? 1 : -1;
        bestNx = ux * sign;
        bestNz = uz * sign;
        refIsA = axesRefA[i];
      }
    }

    // Find exact incident support corner(s) projected along contact normal (bestNx, bestNz)
    let sumX = 0;
    let sumZ = 0;
    let count = 0;
    const tol = 0.08;
    const dots = this._satDots;
    const cxs = this._satCxs;
    const czs = this._satCzs;

    if (refIsA) {
      // Incident is B: find B corner(s) with MIN dot(corner, bestN)
      let minDot = Infinity;
      let idx = 0;
      for (let sx = -1; sx <= 1; sx += 2) {
        for (let sz = -1; sz <= 1; sz += 2) {
          const cx = bx + bRx * (sx * bhw) + bZx * (sz * bhl);
          const cz = bz + bRz * (sx * bhw) + bZz * (sz * bhl);
          const d = cx * bestNx + cz * bestNz;
          cxs[idx] = cx;
          czs[idx] = cz;
          dots[idx] = d;
          if (d < minDot) minDot = d;
          idx++;
        }
      }
      for (let i = 0; i < 4; i++) {
        if (dots[i] <= minDot + tol) {
          sumX += cxs[i];
          sumZ += czs[i];
          count++;
        }
      }
      let px = sumX / count;
      let pz = sumZ / count;
      // Clamp onto reference box A so wide walls/cars produce contact right on the overlapping face
      const relX = px - ax;
      const relZ = pz - az;
      const lx = THREE.MathUtils.clamp(relX * aRx + relZ * aRz, -ahw, ahw);
      const lz = THREE.MathUtils.clamp(relX * aZx + relZ * aZz, -ahl, ahl);
      px = ax + aRx * lx + aZx * lz;
      pz = az + aRz * lx + aZz * lz;
      out.hitWx = px;
      out.hitWz = pz;
    } else {
      // Incident is A: find A corner(s) with MAX dot(corner, bestN)
      let maxDot = -Infinity;
      let idx = 0;
      for (let sx = -1; sx <= 1; sx += 2) {
        for (let sz = -1; sz <= 1; sz += 2) {
          const cx = ax + aRx * (sx * ahw) + aZx * (sz * ahl);
          const cz = az + aRz * (sx * ahw) + aZz * (sz * ahl);
          const d = cx * bestNx + cz * bestNz;
          cxs[idx] = cx;
          czs[idx] = cz;
          dots[idx] = d;
          if (d > maxDot) maxDot = d;
          idx++;
        }
      }
      for (let i = 0; i < 4; i++) {
        if (dots[i] >= maxDot - tol) {
          sumX += cxs[i];
          sumZ += czs[i];
          count++;
        }
      }
      let px = sumX / count;
      let pz = sumZ / count;
      // Clamp onto reference box B
      const relX = px - bx;
      const relZ = pz - bz;
      const lx = THREE.MathUtils.clamp(relX * bRx + relZ * bRz, -bhw, bhw);
      const lz = THREE.MathUtils.clamp(relX * bZx + relZ * bZz, -bhl, bhl);
      px = bx + bRx * lx + bZx * lz;
      pz = bz + bRz * lx + bZz * lz;
      out.hitWx = px;
      out.hitWz = pz;
    }

    out.overlap = minOverlap;
    out.nx = bestNx;
    out.nz = bestNz;
    return true;
  }

  private resolveStaticCollisions(v: VehicleBody) {
    // Tight physical body bounds (slightly inset so mirrors/wingtips don't cause phantom hits)
    const hw = v.spec.width * 0.47;
    const hl = v.spec.length * 0.485;
    const sat = this._sat;

    const cols = this.world.colliders;
    for (let c = 0; c < cols.length; c++) {
      const col = cols[c];
      if (v.y - v.spec.cgHeight > col.cy + col.hy + 0.05) continue;
      if (col.kind === 'pillar' || col.kind === 'bollard') {
        this.resolvePillarCollision(v, col, hw, hl);
        continue;
      }

      if (this.computeObbSat2D(v.x, v.z, hw, hl, v.yaw, col.cx, col.cz, col.hx, col.hz, col.rotY, sat)) {
        // sat.nx/nz points from vehicle -> wall; negate so normal pushes vehicle out of wall
        this.applyWallImpulseAndCrumple(v, sat.hitWx, sat.hitWz, -sat.nx, -sat.nz, sat.overlap, col.restitution, col.friction);
      }
    }
  }

  private resolvePillarCollision(
    v: VehicleBody,
    col: StaticBoxCollider,
    hw: number,
    hl: number
  ) {
    const rad = col.hx;
    const dx = col.cx - v.x;
    const dz = col.cz - v.z;
    const maxR = Math.hypot(hw, hl) + rad;
    if (dx * dx + dz * dz > maxR * maxR) return;

    // Exact OBB-vs-circle test in vehicle-local space (zero invisible padding!)
    const rightX = Math.cos(v.yaw);
    const rightZ = -Math.sin(v.yaw);
    const backX = Math.sin(v.yaw);
    const backZ = Math.cos(v.yaw);
    const localCx = dx * rightX + dz * rightZ;
    const localCz = dx * backX + dz * backZ;

    const clampedX = THREE.MathUtils.clamp(localCx, -hw, hw);
    const clampedZ = THREE.MathUtils.clamp(localCz, -hl, hl);
    const diffX = clampedX - localCx;
    const diffZ = clampedZ - localCz;
    const distSq = diffX * diffX + diffZ * diffZ;
    if (distSq >= rad * rad) return;

    const dist = Math.sqrt(distSq);
    let hitNx: number;
    let hitNz: number;
    let pen: number;
    if (dist > 1e-4) {
      const nLocalX = diffX / dist;
      const nLocalZ = diffZ / dist;
      hitNx = nLocalX * rightX + nLocalZ * backX;
      hitNz = nLocalX * rightZ + nLocalZ * backZ;
      pen = rad - dist;
    } else {
      // Center of pillar is deep inside box: push out along nearest face
      const dX = hw - Math.abs(localCx);
      const dZ = hl - Math.abs(localCz);
      if (dX < dZ) {
        const s = localCx >= 0 ? -1 : 1;
        hitNx = rightX * s;
        hitNz = rightZ * s;
        pen = dX + rad;
      } else {
        const s = localCz >= 0 ? -1 : 1;
        hitNx = backX * s;
        hitNz = backZ * s;
        pen = dZ + rad;
      }
    }

    const hitWx = v.x + clampedX * rightX + clampedZ * backX;
    const hitWz = v.z + clampedX * rightZ + clampedZ * backZ;
    this.applyWallImpulseAndCrumple(v, hitWx, hitWz, hitNx, hitNz, pen, col.restitution, col.friction);
  }

  private applyWallImpulseAndCrumple(
    v: VehicleBody,
    hitWx: number,
    hitWz: number,
    hitNx: number,
    hitNz: number,
    pen: number,
    restitution: number,
    friction: number
  ) {
    v.x += hitNx * pen;
    v.z += hitNz * pen;
    const rx = hitWx - v.x;
    const rz = hitWz - v.z;
    const vpX = v.vx + v.yawRate * rz;
    const vpZ = v.vz - v.yawRate * rx;
    const vn = vpX * hitNx + vpZ * hitNz;
    if (vn >= 0) return;

    const impactSpeed = -vn;
    // Realistic polyurethane bumper elasticity on light low-speed taps (< 4.5 m/s / 16 km/h)
    const effRestitution = impactSpeed < 4.5 ? Math.max(restitution, 0.34) : restitution;
    const inertia = (v.spec.mass * (v.spec.length ** 2 + v.spec.width ** 2)) / 10.5;
    const rCrossN = rx * hitNz - rz * hitNx;
    const invEffMass = 1 / v.spec.mass + (rCrossN * rCrossN) / inertia;
    const jn = (-(1 + effRestitution) * vn) / invEffMass;
    v.vx += (jn * hitNx) / v.spec.mass;
    v.vz += (jn * hitNz) / v.spec.mass;
    v.yawRate += (-rCrossN * jn) / inertia;

    const tx = -hitNz;
    const tz = hitNx;
    const vt = vpX * tx + vpZ * tz;
    const jt = THREE.MathUtils.clamp(-vt / invEffMass, -jn * friction, jn * friction);
    v.vx += (jt * tx) / v.spec.mass;
    v.vz += (jt * tz) / v.spec.mass;

    const scrapeSpeed = Math.abs(vt);

    if (scrapeSpeed > 1.2) {
      if (v.isPlayer) {
        this.scrapeIntensity = Math.max(this.scrapeIntensity, Math.min(1, scrapeSpeed / 18));
        this.lastScrapeRumbleAt = performance.now();
      }
      const grazeSparks = scrapeSpeed > 3.5 ? 5 : 2;
      this.vfx.emitSparks(hitWx, v.y + 0.08, hitWz, grazeSparks, v.vx * 0.4, 1.8, v.vz * 0.4, 8 + Math.min(6, scrapeSpeed * 0.35));
    }

    if (impactSpeed > 0.45 || scrapeSpeed > 1.4) {
      const cosY = Math.cos(v.yaw);
      const sinY = Math.sin(v.yaw);
      const fwdX = -sinY;
      const fwdZ = -cosY;
      const rightX = cosY;
      const rightZ = -sinY;
      const localPt = this._v1.set(rx * rightX + rz * rightZ, 0.04, -(rx * fwdX + rz * fwdZ));
      const localNorm = this._v2.set(hitNx * rightX + hitNz * rightZ, 0.08, -(hitNx * fwdX + hitNz * fwdZ)).normalize();
      const localTan = this._v3.set(tx * rightX + tz * rightZ, 0, -(tx * fwdX + tz * fwdZ)).normalize();
      this.applyStructuralDamage(v, localPt, localNorm, impactSpeed, scrapeSpeed, localTan, hitWx, hitWz, 'wall');
    }
  }

  private resolveVehiclePairCollision(a: VehicleBody, b: VehicleBody) {
    // Vertical separation check so airborne cars can jump cleanly over parked vehicles
    if (Math.abs(a.y - b.y) > (a.spec.height + b.spec.height) * 0.46) return;

    const rA = Math.hypot(a.spec.width, a.spec.length) * 0.5;
    const rB = Math.hypot(b.spec.width, b.spec.length) * 0.5;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    if (dx * dx + dz * dz > (rA + rB) * (rA + rB)) return;

    const sat = this._sat;
    if (
      !this.computeObbSat2D(
        a.x, a.z, a.spec.width * 0.47, a.spec.length * 0.485, a.yaw,
        b.x, b.z, b.spec.width * 0.47, b.spec.length * 0.485, b.yaw,
        sat
      )
    ) {
      return;
    }

    const { overlap, nx, nz, hitWx, hitWz } = sat;
    const totalMass = a.spec.mass + b.spec.mass;
    const shareA = b.spec.mass / totalMass;
    const shareB = a.spec.mass / totalMass;
    a.x -= nx * overlap * shareA;
    a.z -= nz * overlap * shareA;
    b.x += nx * overlap * shareB;
    b.z += nz * overlap * shareB;

    const rAx = hitWx - a.x;
    const rAz = hitWz - a.z;
    const rBx = hitWx - b.x;
    const rBz = hitWz - b.z;
    const relVx = (b.vx + b.yawRate * rBz) - (a.vx + a.yawRate * rAz);
    const relVz = (b.vz - b.yawRate * rBx) - (a.vz - a.yawRate * rAx);
    const vn = relVx * nx + relVz * nz;
    if (vn >= 0) return;

    const impactSpeed = -vn;
    // Realistic bumper rebound on light vehicle-to-vehicle taps so cars visibly bounce apart
    const effRestitution = impactSpeed < 4.5 ? 0.36 : 0.16;
    const iA = (a.spec.mass * (a.spec.length ** 2 + a.spec.width ** 2)) / 10.5;
    const iB = (b.spec.mass * (b.spec.length ** 2 + b.spec.width ** 2)) / 10.5;
    const rACrossN = rAx * nz - rAz * nx;
    const rBCrossN = rBx * nz - rBz * nx;
    const invMassSum = 1 / a.spec.mass + 1 / b.spec.mass + (rACrossN ** 2) / iA + (rBCrossN ** 2) / iB;
    const j = (-(1 + effRestitution) * vn) / invMassSum;

    a.vx -= (j * nx) / a.spec.mass;
    a.vz -= (j * nz) / a.spec.mass;
    a.yawRate += (rACrossN * j) / iA;
    b.vx += (j * nx) / b.spec.mass;
    b.vz += (j * nz) / b.spec.mass;
    b.yawRate -= (rBCrossN * j) / iB;

    const tx = -nz;
    const tz = nx;
    const vt = relVx * tx + relVz * tz;
    const scrapeSpeed = Math.abs(vt);
    if (impactSpeed > 0.45 || scrapeSpeed > 1.6) {
      const roleForB = this.trafficMode === 'mayhem' || this.trafficMode === 'pursuit' ? b.aiRole : undefined;
      const roleForA = this.trafficMode === 'mayhem' || this.trafficMode === 'pursuit' ? a.aiRole : undefined;
      this.deformCarFromWorldHit(a, hitWx, hitWz, -nx, -nz, impactSpeed * (0.45 + shareA * 0.9), scrapeSpeed, tx, tz, roleForB);
      this.deformCarFromWorldHit(b, hitWx, hitWz, nx, nz, impactSpeed * (0.45 + shareB * 0.9), scrapeSpeed, tx, tz, roleForA);
    }
  }

  private deformCarFromWorldHit(
    v: VehicleBody,
    hitWx: number,
    hitWz: number,
    inwardNx: number,
    inwardNz: number,
    impactSpeed: number,
    scrapeSpeed: number,
    tx: number,
    tz: number,
    otherAiRole?: string
  ) {
    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;
    const rx = hitWx - v.x;
    const rz = hitWz - v.z;
    const localPt = this._v1.set(rx * rightX + rz * rightZ, 0.06, -(rx * fwdX + rz * fwdZ));
    const localDir = this._v2.set(inwardNx * rightX + inwardNz * rightZ, 0.08, -(inwardNx * fwdX + inwardNz * fwdZ)).normalize();
    const localTan = this._v3.set(tx * rightX + tz * rightZ, 0, -(tx * fwdX + tz * fwdZ)).normalize();
    this.applyStructuralDamage(v, localPt, localDir, impactSpeed, scrapeSpeed, localTan, hitWx, hitWz, 'vehicle', otherAiRole);
  }

  private applyStructuralDamage(
    v: VehicleBody,
    localPt: THREE.Vector3,
    localDir: THREE.Vector3,
    impactSpeed: number,
    scrapeSpeed: number,
    localTan?: THREE.Vector3,
    hitWx?: number,
    hitWz?: number,
    crashSource: 'wall' | 'vehicle' = 'wall',
    otherAiRole?: string
  ) {
    const normSpeed = THREE.MathUtils.clamp(impactSpeed / 24, 0.03, 1.35);
    const scrapeStrength = THREE.MathUtils.clamp((scrapeSpeed - 1.2) / 28, 0, 0.28);
    // Boost light-impact dent curve slightly so 5-15 km/h taps visibly crease bumpers/fenders
    const strength = impactSpeed > 0.45
      ? Math.max(normSpeed * 0.42, 0.042 + normSpeed * 0.26)
      : scrapeStrength * 0.08;
    const radius = 0.85 + normSpeed * 1.15;
    const hl = v.spec.length * 0.5;
    const hw = v.spec.width * 0.5;

    let zone: keyof DamageZones = 'front';
    if (localPt.z < -hl * 0.42) {
      zone = 'front';
      v.damage.front = Math.min(1, v.damage.front + normSpeed * 0.48);
      v.damage.engine = Math.min(1, v.damage.engine + normSpeed * 0.35);
      v.damage.glass = Math.min(1, v.damage.glass + (impactSpeed > 14 ? normSpeed * 0.42 : 0));
    } else if (localPt.z > hl * 0.42) {
      zone = 'rear';
      v.damage.rear = Math.min(1, v.damage.rear + normSpeed * 0.48);
    } else if (localPt.x < -hw * 0.35) {
      zone = 'left';
      v.damage.left = Math.min(1, v.damage.left + normSpeed * 0.52);
      v.damage.glass = Math.min(1, v.damage.glass + normSpeed * 0.32);
    } else if (localPt.x > hw * 0.35) {
      zone = 'right';
      v.damage.right = Math.min(1, v.damage.right + normSpeed * 0.52);
      v.damage.glass = Math.min(1, v.damage.glass + normSpeed * 0.32);
    } else if (localPt.y < 0) {
      zone = 'front';
      v.damage.engine = Math.min(1, v.damage.engine + normSpeed * 0.25);
    } else {
      zone = 'roof';
      v.damage.roof = Math.min(1, v.damage.roof + normSpeed * 0.42);
      v.damage.glass = Math.min(1, v.damage.glass + normSpeed * 0.5);
    }

    if (v.isPlayer && impactSpeed > 3.5) {
      this.vibrateGamepad(0.95, 0.7, 220);
    }
    if (v.isPlayer && (this.fsd.isEnabled() || this.fsdV4.isLearningMode() || this.fsdV5.isLearningMode()) && impactSpeed > 1.4) {
      const target = this.fsdV5.isLearningMode() ? this.fsdV5 : this.fsdV4.isLearningMode() ? this.fsdV4 : this.fsd;
      target.recordCrash({
        mapId: this.mapId,
        x: v.x,
        z: v.z,
        speedMs: Math.hypot(v.vx, v.vz),
        impactSpeedMs: impactSpeed,
        zone,
        source: crashSource,
        surface: v.surface,
        otherAiRole,
      });
    }

    v.visual.deformVertexImpact(localPt, localDir, strength, radius, zone, localTan, scrapeStrength);

    // Wheel damage + alignment bend + real HUB DETACHMENT on massive corner hits!
    const wheelCoords: Array<[number, number]> = [
      [-v.spec.trackWidth * 0.5, -v.spec.wheelBase * 0.5],
      [v.spec.trackWidth * 0.5, -v.spec.wheelBase * 0.5],
      [-v.spec.trackWidth * 0.5, v.spec.wheelBase * 0.5],
      [v.spec.trackWidth * 0.5, v.spec.wheelBase * 0.5],
    ];
    const wx = hitWx ?? v.x;
    const wz = hitWz ?? v.z;
    const quat = this._q1.setFromAxisAngle(this._axis, v.yaw);

    for (let i = 0; i < 4; i++) {
      const distW = Math.hypot(localPt.x - wheelCoords[i][0], localPt.z - wheelCoords[i][1]);
      if (distW < 1.5) {
        const wAmt = (1 - distW / 1.5) * normSpeed;
        v.damage.wheels[i] = Math.min(1, v.damage.wheels[i] + wAmt * 0.62);
        v.wheelToeBend[i] = THREE.MathUtils.clamp(v.wheelToeBend[i] + (Math.random() - 0.5) * wAmt * 0.28, -0.32, 0.32);
        v.wheelCamberBend[i] = THREE.MathUtils.clamp(v.wheelCamberBend[i] + (i % 2 === 0 ? 1 : -1) * wAmt * 0.24, -0.30, 0.30);

        if (v.damage.wheels[i] > 0.80 && !v.visual.wheelDetached[i]) {
          v.visual.wheelDetached[i] = true;
          v.visual.detachedFlags.wheels[i] = true;
          v.visual.wheelGroups[i].visible = false;
          this.audio.playWheelSnap();
          if (v.isPlayer) {
            this.triggerRumble(0.95, 1.0, 220);
            this.triggerRumble(0.55, 0.68, 120, 140);
          }
          const tireGeo = new THREE.CylinderGeometry(v.spec.wheelRadius, v.spec.wheelRadius, v.spec.wheelWidth, 16);
          tireGeo.rotateZ(Math.PI / 2);
          const tireMat = new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.84, metalness: 0.15 });
          this.vfx.spawnDetachedDebris(
            tireGeo, tireMat,
            wx, v.y + 0.05, wz, quat,
            v.vx * 0.4 + (i % 2 === 0 ? -5.5 : 5.5), 4.5 + Math.random() * 3.5, v.vz * 0.4 + (Math.random() - 0.5) * 6,
            v.spec.wheelRadius, false
          );
          tireGeo.dispose();
        }
      }
    }

    if (v.damage.front > 0.55) v.visual.headlightMats.forEach((m) => (m.emissiveIntensity = 0.15));
    if (v.damage.engine > 0.68) v.onFire = true;
    if (v.damage.engine > 0.94) v.engineStalled = true;

    // Detach panels: bumpers, hood, trunk, doors, spoiler!
    const detach = (flag: keyof Omit<CarVisual['detachedFlags'], 'wheels'>, mesh: THREE.Mesh, upSpd: number, spread: number, rad = 0.24) => {
      v.visual.detachedFlags[flag] = true;
      mesh.visible = false;
      this.vfx.spawnDetachedDebris(
        mesh.geometry, mesh.material as THREE.Material,
        wx, v.y + 0.35, wz, quat,
        v.vx * 0.4 + (Math.random() - 0.5) * spread, upSpd + Math.random() * 4, v.vz * 0.4 + (Math.random() - 0.5) * spread,
        rad
      );
    };

    if (v.damage.front > 0.48 && !v.visual.detachedFlags.frontBumper) detach('frontBumper', v.visual.frontBumperMesh, 5.5, 9, 0.22);
    if (v.damage.front > 0.72 && !v.visual.detachedFlags.hood && v.visual.hoodMesh.visible) detach('hood', v.visual.hoodMesh, 8.8, 10, 0.26);
    if (v.damage.rear > 0.52 && !v.visual.detachedFlags.rearBumper) detach('rearBumper', v.visual.rearBumperMesh, 5.0, 8, 0.22);
    if (v.damage.rear > 0.68 && !v.visual.detachedFlags.trunk && v.visual.trunkMesh.visible) detach('trunk', v.visual.trunkMesh, 7.5, 9, 0.24);
    if (v.damage.left > 0.66 && !v.visual.detachedFlags.doorL) detach('doorL', v.visual.doorLMesh, 4.8, 10, 0.26);
    if (v.damage.right > 0.66 && !v.visual.detachedFlags.doorR) detach('doorR', v.visual.doorRMesh, 4.8, 10, 0.26);
    if (v.damage.rear > 0.68 && v.visual.spoilerMesh && !v.visual.detachedFlags.spoiler) detach('spoiler', v.visual.spoilerMesh, 7.2, 8, 0.18);

    // VFX bursts (subtle sparks & paint chips even on light scuffs/taps!)
    if (impactSpeed > 0.8 || scrapeSpeed > 1.5) {
      const sparkCount = Math.min(120, Math.max(3, Math.floor(3 + impactSpeed * 3.2 + scrapeSpeed * 0.45)));
      this.vfx.emitSparks(wx, v.y + 0.18, wz, sparkCount, v.vx * 0.32, 3.0 + Math.min(1.5, impactSpeed * 0.1), v.vz * 0.32, 10 + Math.min(20, impactSpeed * 0.65));
    }
    if (impactSpeed > 6.5) this.vfx.emitCrashBlast(wx, v.y, wz, normSpeed);
    if (impactSpeed > 1.8 || scrapeSpeed > 2.8) {
      const chipCount = Math.min(11, Math.max(2, Math.floor(impactSpeed * 0.38 + scrapeSpeed * 0.18)));
      this.vfx.spawnPaintScrapBurst(wx, v.y + 0.32, wz, v.spec.paintColor, chipCount, v.vx * 0.28, 2.5, v.vz * 0.28);
    }
    if (impactSpeed > 8.5) {
      this.vfx.emitGlass(wx, v.y + 0.65, wz, Math.min(46, Math.floor(impactSpeed * 1.45)), v.vx * 0.3, 4.0, v.vz * 0.3);
    }

    const gForce = impactSpeed * 2.15;
    const nowMs = performance.now();
    const isStrongHit = impactSpeed > 3.2;
    const isLightHit = impactSpeed > 1.0 && nowMs - this.lastLightHudAt > 260;
    if (v.isPlayer && (isStrongHit || isLightHit)) {
      if (!isStrongHit) this.lastLightHudAt = nowMs;
      this.impacts++;
      this.lastImpactG = Math.round(gForce * 10) / 10;
      this.lastImpactSpeedKmh = Math.round(impactSpeed * 3.6);
      this.lastImpactZone = zone.toUpperCase();
      this.lastImpactAt = nowMs;
      if (this.lastImpactG > this.peakG) this.peakG = this.lastImpactG;
      if (this.lastImpactG > this.bestG) {
        this.bestG = this.lastImpactG;
        try { localStorage.setItem('crashlab_best_g', String(this.bestG)); } catch { /* ignore */ }
      }
      this.camShake = Math.max(this.camShake, THREE.MathUtils.clamp(impactSpeed * 0.048, 0.08, 1.05));
      if (impactSpeed > 15 && this.timeScale >= 1) this.hitStopTimer = Math.max(this.hitStopTimer, 0.26);
      if (impactSpeed > 18) this.hazardsOn = true; // realistic auto-hazards after severe crash!
      this.impactCamPoint.set(wx, v.y + 0.3, wz);
      if (this.cameraMode === 'impact' && impactSpeed > 8) this.impactCamTimer = 2.8;
    }

    if (impactSpeed > 1.6) {
      this.audio.playImpact(Math.min(1.25, impactSpeed / 22), impactSpeed > 12);
    } else if (impactSpeed > 0.45) {
      const now = performance.now();
      if (now - this.lastLightImpactAudioAt > 120) {
        this.lastLightImpactAudioAt = now;
        this.audio.playImpact(THREE.MathUtils.clamp(impactSpeed / 20, 0.12, 0.24), false);
      }
    }
    if (impactSpeed > 0.8) {
      this.triggerImpactRumble(v, localPt, impactSpeed);
    }
    // Give even light taps a realistic visible suspension rock / weight-transfer jolt
    const joltScale = impactSpeed > 0.45 ? Math.max(normSpeed, 0.16) : normSpeed;
    v.pitchVel += localDir.z * joltScale * 3.8;
    v.rollVel += localDir.x * joltScale * 4.0;
  }

  private stepProps(dt: number) {
    for (let i = 0; i < this.props.length; i++) {
      const p = this.props[i];
      for (const v of this.vehicles) {
        if (Math.abs(p.y - v.y) >= 1.65) continue;
        const dx = p.x - v.x;
        const dz = p.z - v.z;
        const hw = v.spec.width * 0.47;
        const hl = v.spec.length * 0.485;
        const maxR = Math.hypot(hw, hl) + p.radius;
        if (dx * dx + dz * dz > maxR * maxR) continue;

        const rightX = Math.cos(v.yaw);
        const rightZ = -Math.sin(v.yaw);
        const backX = Math.sin(v.yaw);
        const backZ = Math.cos(v.yaw);
        const localPx = dx * rightX + dz * rightZ;
        const localPz = dx * backX + dz * backZ;
        const clampedX = THREE.MathUtils.clamp(localPx, -hw, hw);
        const clampedZ = THREE.MathUtils.clamp(localPz, -hl, hl);
        const diffX = localPx - clampedX;
        const diffZ = localPz - clampedZ;
        const distSq = diffX * diffX + diffZ * diffZ;
        if (distSq < p.radius * p.radius) {
          const d = Math.sqrt(distSq);
          let nx: number;
          let nz: number;
          let pen: number;
          if (d > 1e-4) {
            const nlx = diffX / d;
            const nlz = diffZ / d;
            nx = nlx * rightX + nlz * backX;
            nz = nlx * rightZ + nlz * backZ;
            pen = p.radius - d;
          } else {
            nx = backX * (localPz >= 0 ? 1 : -1);
            nz = backZ * (localPz >= 0 ? 1 : -1);
            pen = p.radius + 0.05;
          }
          p.x += nx * pen;
          p.z += nz * pen;
          const vSpd = Math.hypot(v.vx, v.vz);
          const boost = Math.max(3.5, vSpd * 1.25);
          p.vx = v.vx * 0.8 + nx * boost + (Math.random() - 0.5) * 2.5;
          p.vz = v.vz * 0.8 + nz * boost + (Math.random() - 0.5) * 2.5;
          p.vy = Math.max(p.vy, 2.2 + Math.min(7, vSpd * 0.25));
          p.wx = (Math.random() - 0.5) * 14;
          p.wz = (Math.random() - 0.5) * 14;
          if (vSpd > 6) this.vfx.emitSparks(p.x, p.y, p.z, 3, p.vx * 0.3, 2, p.vz * 0.3, 7);
          // Even hitting barrels/crates leaves a light bumper/fender scuff!
          if (vSpd > 3.5 && p.radius > 0.24) {
            const now = performance.now();
            if (now - this.lastPropScratchAt > 140) {
              this.lastPropScratchAt = now;
              const localPt = this._v1.set(clampedX, 0.42, clampedZ);
              const localDir = this._v2.set(-nx * rightX - nz * rightZ, 0.08, -nx * backX - nz * backZ).normalize();
              v.visual.deformVertexImpact(localPt, localDir, THREE.MathUtils.clamp(vSpd * 0.0028, 0.008, 0.032), 0.55, null);
              this.vfx.spawnPaintScrapBurst(p.x, v.y + 0.32, p.z, v.spec.paintColor, 2, v.vx * 0.25, 2.2, v.vz * 0.25);
            }
          }
        }
      }
      p.vy -= 18 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const gy = querySurfaceInfo(p.x, p.z, this.mapId).height + p.halfH;
      if (p.y < gy) {
        p.y = gy;
        p.vy = Math.abs(p.vy) > 1.2 ? -p.vy * 0.38 : 0;
        p.vx *= 0.88;
        p.vz *= 0.88;
        p.wx *= 0.86;
        p.wz *= 0.86;
      }
      p.mesh.position.set(p.x, p.y, p.z);
      p.mesh.rotation.x += p.wx * dt;
      p.mesh.rotation.z += p.wz * dt;
    }
  }

  private updateCamera(dt: number) {
    const v = this.playerVehicle;
    const speed = Math.hypot(v.vx, v.vz);
    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    const targetFov = this.cameraMode === 'hood' || this.cameraMode === 'interior' ? 74 : this.cameraMode === 'bumper' ? 78 : 60 + Math.min(18, speed * 0.34);
    this.camFov = THREE.MathUtils.damp(this.camFov, targetFov, 6, dt);
    if (Math.abs(this.camera.fov - this.camFov) > 0.05) {
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();
    }

    if (this.cameraMode === 'hood') {
      const hx = v.x + fwdX * 0.35;
      const hz = v.z + fwdZ * 0.35;
      const hy = v.y + v.spec.roofHeight - 0.14;
      this.camPos.set(hx, hy, hz);
      this.camLook.set(hx + fwdX * 14, hy - 0.25 + v.pitch * 4, hz + fwdZ * 14);
    } else if (this.cameraMode === 'interior') {
      const driverX = v.x - rightX * v.spec.width * 0.22 - fwdX * (v.spec.cabinStart + 0.85);
      const driverZ = v.z - rightZ * v.spec.width * 0.22 - fwdZ * (v.spec.cabinStart + 0.85);
      const driverY = v.y + v.spec.beltHeight + (v.spec.roofHeight - v.spec.beltHeight) * 0.56;
      this.camPos.set(driverX, driverY, driverZ);
      this.camLook.set(driverX + fwdX * 18, driverY - 0.4 + v.pitch * 6, driverZ + fwdZ * 18);
    } else if (this.cameraMode === 'bumper') {
      const bx = v.x + fwdX * (v.spec.length * 0.5 + 0.25);
      const bz = v.z + fwdZ * (v.spec.length * 0.5 + 0.25);
      const by = v.y - v.spec.cgHeight + v.spec.clearance + 0.28;
      this.camPos.set(bx, by, bz);
      this.camLook.set(bx + fwdX * 20, by + 0.1, bz + fwdZ * 20);
    } else if (this.cameraMode === 'orbit') {
      const ox = Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch) * this.orbitDist;
      const oz = Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch) * this.orbitDist;
      const oy = Math.sin(this.orbitPitch) * this.orbitDist;
      const tPos = this._v4.set(v.x + ox, v.y + oy + 0.6, v.z + oz);
      this.camPos.lerp(tPos, 1 - Math.exp(-9 * dt));
      this.camLook.set(v.x, v.y + 0.35, v.z);
    } else if (this.cameraMode === 'impact' && this.impactCamTimer > 0) {
      this.impactCamTimer -= dt;
      const ang = this.impactCamTimer * 0.55;
      const tPos = this._v4.set(
        this.impactCamPoint.x + Math.sin(ang) * 8.2,
        this.impactCamPoint.y + 2.4,
        this.impactCamPoint.z + Math.cos(ang) * 8.2
      );
      this.camPos.lerp(tPos, 1 - Math.exp(-4.5 * dt));
      this.camLook.lerp(this._v1.set(v.x, v.y + 0.2, v.z), 1 - Math.exp(-6 * dt));
    } else {
      const velBlend = speed > 4 ? THREE.MathUtils.clamp((speed - 4) / 22, 0, 0.42) : 0;
      const velDirX = speed > 0.5 ? v.vx / speed : fwdX;
      const velDirZ = speed > 0.5 ? v.vz / speed : fwdZ;
      const dirX = THREE.MathUtils.lerp(fwdX, velDirX, velBlend);
      const dirZ = THREE.MathUtils.lerp(fwdZ, velDirZ, velBlend);
      const dLen = Math.hypot(dirX, dirZ) || 1;
      const ndx = dirX / dLen;
      const ndz = dirZ / dLen;

      const sizeMult = v.spec.length > 7 ? 1.55 : v.spec.length > 5.3 ? 1.15 : 1.0;
      const chaseDist = (7.4 + Math.min(2.3, speed * 0.045)) * sizeMult;
      const chaseH = (2.42 + v.spec.height * 0.36) * (v.spec.length > 7 ? 1.25 : 1.0);
      const tPos = this._v4.set(v.x - ndx * chaseDist, v.y + chaseH, v.z - ndz * chaseDist);
      const gy = querySurfaceInfo(tPos.x, tPos.z, this.mapId).height;
      if (tPos.y < gy + 1.4) tPos.y = gy + 1.4;
      this.camPos.lerp(tPos, 1 - Math.exp(-7.5 * dt));
      const tLook = this._v1.set(v.x + ndx * 4.2, v.y + 0.55, v.z + ndz * 4.2);
      this.camLook.lerp(tLook, 1 - Math.exp(-11 * dt));
    }

    let sx = 0;
    let sy = 0;
    if (this.camShake > 0.004) {
      sx = (Math.random() - 0.5) * this.camShake;
      sy = (Math.random() - 0.5) * this.camShake;
      this.camShake *= Math.exp(-8.5 * dt);
    } else {
      this.camShake = 0;
    }

    this.camera.position.set(this.camPos.x + sx, this.camPos.y + sy, this.camPos.z);
    this.camera.lookAt(this.camLook);
  }

  private checkBlindSpot(side: 'left' | 'right'): boolean {
    const pv = this.playerVehicle;
    if (!pv || !Array.isArray(this.trafficVehicles)) return false;
    const cos = Math.cos(pv.yaw);
    const sin = Math.sin(pv.yaw);
    for (const tv of this.trafficVehicles) {
      if (!tv) continue;
      const dx = tv.x - pv.x;
      const dz = tv.z - pv.z;
      const fwd = dx * sin + dz * cos;
      const lat = dx * cos - dz * sin;
      if (Math.abs(fwd) < 7.5) {
        if (side === 'left' && lat > 1.6 && lat < 4.5) return true;
        if (side === 'right' && lat < -1.6 && lat > -4.5) return true;
      }
    }
    return false;
  }

  private getNearbyRamp(): { name: string; kind: 'merge' | 'exit'; distM: number } | null {
    const dests = NAV_DESTINATIONS[this.mapId];
    if (!dests) return null;
    const px = this.playerVehicle.x;
    const pz = this.playerVehicle.z;
    let best: { name: string; kind: 'merge' | 'exit'; distM: number } | null = null;
    for (const d of dests) {
      if (d.category !== 'ramp') continue;
      const dist = Math.hypot(d.x - px, d.z - pz);
      if (dist <= 65 && (!best || dist < best.distM)) {
        best = {
          name: d.shortName,
          kind: d.id.includes('exit') ? 'exit' : 'merge',
          distM: Math.round(dist),
        };
      }
    }
    return best;
  }

  private pushHud() {
    const v = this.playerVehicle;
    const speedKmh = Math.round(Math.hypot(v.vx, v.vz) * 3.6);
    const dmgAvg = (v.damage.front + v.damage.rear + v.damage.left + v.damage.right + v.damage.roof + v.damage.engine) / 6;
    const integrityPct = Math.max(0, Math.round((1 - dmgAvg) * 100));
    const f = v.visual.detachedFlags;
    const partsDetached =
      (f.hood ? 1 : 0) + (f.trunk ? 1 : 0) + (f.doorL ? 1 : 0) + (f.doorR ? 1 : 0) +
      (f.frontBumper ? 1 : 0) + (f.rearBumper ? 1 : 0) + (f.spoiler ? 1 : 0) +
      f.wheels.filter(Boolean).length;

    this.onHudUpdate({
      speedKmh,
      rpmRatio: v.rpmRatio,
      gear: v.gear,
      impacts: this.impacts,
      peakG: this.peakG,
      bestG: this.bestG,
      damage: { ...v.damage, wheels: [...v.damage.wheels] as [number, number, number, number] },
      wheelsDetached: [...v.visual.wheelDetached] as [boolean, boolean, boolean, boolean],
      partsDetached,
      integrityPct,
      onFire: v.onFire,
      engineStalled: v.engineStalled,
      flipped: v.flipped,
      hazardsOn: this.hazardsOn,
      turnSignal: this.turnSignal,
      nearbyRamp: this.getNearbyRamp(),
      copilotAssist: this.copilotAssist,
      blindSpotLeft: this.checkBlindSpot('left'),
      blindSpotRight: this.checkBlindSpot('right'),
      turnBlinkOn: this.signalBlinkOn,
      lastImpactG: this.lastImpactG,
      lastImpactSpeedKmh: this.lastImpactSpeedKmh,
      lastImpactZone: this.lastImpactZone,
      lastImpactAt: this.lastImpactAt,
      timeScale: this.timeScale,
      showBeams: this.showBeams,
      surface: v.surface,
      longG: v.longG,
      latG: v.latG,
      driftAngleDeg: v.driftAngleDeg,
      wheelLoads: [...v.wheelLoads] as [number, number, number, number],
      wheelSlips: [...v.wheelSlips] as [number, number, number, number],
      drivetrain: v.drivetrain,
      tcEnabled: this.tcEnabled,
      absEnabled: this.absEnabled,
      manualGearbox: this.manualGearbox,
      pitchDeg: THREE.MathUtils.radToDeg(v.pitch),
      rollDeg: THREE.MathUtils.radToDeg(v.roll),
      chassisFlexPct: v.visual.getChassisFlexPct(),
      trafficMode: this.trafficMode,
      cameraMode: this.cameraMode,
      mapId: this.mapId,
      timeOfDay: this.timeOfDay,
      vehicleType: this.currentVehicleType,
      gamepadConnected: this.gamepadConnected,
      gamepadName: this.gamepadName,
      lowPowerMode: this.lowPowerMode,
      fsd: this.fsd.getHudState(this.mapId, v.x),
      fsdVersion: this.fsdVersion,
      fsdProfile: this.fsdVersion === 'v5' ? this.fsdV5.getProfile() : this.fsdV4.getProfile(),
      fsdDiagnostics:
        this.fsdVersion === 'v5'
          ? this.fsdV5.getDiagnosticsSnapshot()
          : this.fsdVersion === 'v4'
            ? this.fsdV4.getDiagnosticsSnapshot()
            : null,
      fsdLearning:
        this.fsdVersion === 'v5'
          ? this.fsdV5.getLearningHudState(this.mapId)
          : this.fsdV4.getLearningHudState(this.mapId),
      nav: computeNavSnapshot(
        this.mapId,
        v.x,
        v.z,
        v.yaw,
        Math.hypot(v.vx, v.vz),
        this.navDestId,
        this._navRouteBuf
      ),
    });
  }

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.resizeObserver.disconnect();
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('gamepadconnected', this.onGamepadConnected);
    window.removeEventListener('gamepaddisconnected', this.onGamepadDisconnected);
    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.onPointerDown);
    dom.removeEventListener('pointermove', this.onPointerMove);
    dom.removeEventListener('wheel', this.onWheel);
    dom.removeEventListener('webglcontextlost', this.onContextLost);
    dom.removeEventListener('webglcontextrestored', this.onContextRestored);

    for (const v of this.vehicles) v.visual.dispose();
    this.propDisposables.forEach((d) => d.dispose());
    this.fsdV3.dispose();
    this.fsdV4.dispose();
    this.fsdV5.dispose();
    this.navLine.geometry.dispose();
    this.navLineMat.dispose();
    this.navBeaconRing.geometry.dispose();
    this.navBeaconMat.dispose();
    this.navBeaconBeam.geometry.dispose();
    this.navBeaconBeamMat.dispose();
    this.vfx.dispose();
    this.world.dispose();
    this.sky.dispose();
    if (this.envRenderTarget) this.envRenderTarget.dispose();
    this.pmremGenerator.dispose();
    this.textures.dispose();
    this.audio.dispose();
    this.renderer.dispose();
    if (dom.parentNode === this.container) this.container.removeChild(dom);
  }
}
