import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Car,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eye,
  Gamepad2,
  GraduationCap,
  Grid,
  Megaphone,
  Minus,
  Moon,
  Navigation,
  Plus,
  RotateCcw,
  Sun,
  Sunrise,
  Timer,
  TriangleAlert,
  Volume2,
  VolumeX,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { NavWidget } from './components/NavWidget';
import { RealWorldLab } from './components/RealWorldLab';
import { CrashLabEngine } from './game/physics';
import {
  HudSnapshot,
  MapId,
  SurfaceType,
  TimeOfDay,
  TrafficMode,
  VEHICLE_ORDER,
  VEHICLE_SPECS,
  VehicleType,
} from './game/types';

const INITIAL_HUD: HudSnapshot = {
  speedKmh: 0,
  rpmRatio: 0.13,
  gear: 'N',
  impacts: 0,
  peakG: 0,
  bestG: 0,
  damage: {
    front: 0,
    rear: 0,
    left: 0,
    right: 0,
    roof: 0,
    engine: 0,
    glass: 0,
    wheels: [0, 0, 0, 0],
  },
  wheelsDetached: [false, false, false, false],
  partsDetached: 0,
  integrityPct: 100,
  onFire: false,
  engineStalled: false,
  flipped: false,
  hazardsOn: false,
  turnSignal: 'off',
  nearbyRamp: null,
  copilotAssist: true,
  blindSpotLeft: false,
  blindSpotRight: false,
  fsdAttentionNudge: false,
  turnBlinkOn: false,
  lastImpactG: 0,
  lastImpactSpeedKmh: 0,
  lastImpactZone: 'FRONT',
  lastImpactAt: 0,
  timeScale: 1,
  showBeams: false,
  surface: 'tarmac',
  longG: 0,
  latG: 0,
  driftAngleDeg: 0,
  wheelLoads: [1, 1, 1, 1],
  wheelSlips: [0, 0, 0, 0],
  drivetrain: 'RWD',
  tcEnabled: true,
  absEnabled: true,
  manualGearbox: false,
  pitchDeg: 0,
  rollDeg: 0,
  chassisFlexPct: 0,
  trafficMode: 'parked',
  cameraMode: 'chase',
  mapId: 'desert',
  timeOfDay: 'day',
  vehicleType: 'coupe',
  gamepadConnected: false,
  gamepadName: '',
  lowPowerMode: false,
  fsd: {
    enabled: false,
    intent: 'off',
    episodes: 1,
    crashesLearned: 0,
    nearMisses: 0,
    stuckRecoveries: 0,
    hazardCells: 0,
    cleanKm: 0,
    confidencePct: 30,
    targetSpeedKmh: 0,
    speedLimitKmh: 65,
    speedOffsetKmh: 0,
    setSpeedKmh: 65,
    speedGainPct: 86,
    lastLesson: 'Calibrating sensors',
    surfaceCaution: 'tarmac',
    lastDangerSource: '',
    lastDangerSpeedKmh: 0,
    sessionCrashes: 0,
  },
  fsdVersion: 'v3',
  fsdProfile: 'standard',
  fsdDiagnostics: null,
  fsdLearning: {
    active: false,
    demoKm: 0,
    sessionMeters: 0,
    lessonsLearned: 0,
    sessionLessons: 0,
    brakingLeadSec: 1.55,
    safetyMarginM: 2.2,
    wallMarginM: 1.9,
    dodgeAggression: 1.2,
    pacePct: 86,
    smoothnessPct: 78,
    cornerPacePct: 85,
    suggestedProfile: 'standard',
    lastLesson: 'Drive manually to teach FSD 4.0',
  },
  nav: {
    active: false,
    currentRoad: 'Proving Ground Apron',
    zoneDetail: 'Dry Tarmac',
    heading: 'N',
    playerX: 0,
    playerZ: 0,
    playerYaw: 0,
    destinationId: null,
    destinationName: '',
    distanceM: 0,
    etaSec: 0,
    maneuver: 'none',
    instruction: '',
    nextRoad: '',
    targetX: 0,
    targetZ: 0,
    arrived: false,
  },
};

const SURFACE_LABEL: Record<SurfaceType, string> = {
  tarmac: 'Dry Asphalt',
  wet: 'Wet Skidpad',
  gravel: 'Loose Gravel',
  ice: 'Packed Ice',
  sand: 'Desert Sand',
  steel: 'Steel Ramp',
};

const PAINTS = [
  { name: 'Oak Green', hex: 0x1b3d28, css: '#1b3d28' },
  { name: 'Guards Red', hex: 0xd1261f, css: '#d1261f' },
  { name: 'Code Orange', hex: 0xd95f18, css: '#d95f18' },
  { name: 'WR Blue Pearl', hex: 0x1557c4, css: '#1557c4' },
  { name: 'GT Silver', hex: 0xb8c0c8, css: '#b8c0c8' },
  { name: 'Obsidian Black', hex: 0x1c2026, css: '#1c2026' },
];

function loadColor(load: number, dmg: number, detached: boolean): string {
  if (detached) return '#ef4444';
  if (dmg > 0.6) return '#ef4444';
  if (load > 1.32) return '#f59e0b';
  if (load < 0.68) return '#64748b';
  return '#e2e8f0';
}

function dmgColor(d: number): string {
  if (d > 0.65) return '#ef4444';
  if (d > 0.3) return '#f59e0b';
  return '#22c55e';
}

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<CrashLabEngine | null>(null);

  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [speedUnit, setSpeedUnit] = useState<'mph' | 'kph'>('mph');
  const fmtSpeed = (kmh: number) => (speedUnit === 'mph' ? Math.round(kmh * 0.621371) : Math.round(kmh));
  const unitLabel = speedUnit === 'mph' ? 'MPH' : 'km/h';
  const [muted, setMuted] = useState(false);
  const [dockOpen, setDockOpen] = useState(true);
  const [garageOpen, setGarageOpen] = useState(false);
  const [fsdDiagOpen, setFsdDiagOpen] = useState(false);
  const [visionLabOpen, setVisionLabOpen] = useState(false);

  useEffect(() => {
    engineRef.current?.setPaused(visionLabOpen);
  }, [visionLabOpen]);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;
    const engine = new CrashLabEngine(el, (snap) => setHud(snap));
    engineRef.current = engine;

    const handleKeys = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        setGarageOpen(false);
        setVisionLabOpen(false);
        return;
      }
      if (e.code === 'KeyH') setDockOpen((prev) => !prev);
      else if (e.code === 'KeyG') setGarageOpen((prev) => !prev);
    };
    window.addEventListener('keydown', handleKeys);

    return () => {
      window.removeEventListener('keydown', handleKeys);
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const showImpactFlash =
    hud.lastImpactAt > 0 && performance.now() - hud.lastImpactAt < 2800 && hud.lastImpactG > 6;

  const gX = Math.max(-18, Math.min(18, -hud.latG * 13));
  const gY = Math.max(-18, Math.min(18, -hud.longG * 13));
  const activeSpec = VEHICLE_SPECS[hud.vehicleType];

  const todIcon =
    hud.timeOfDay === 'day' ? (
      <Sun className="w-3.5 h-3.5" />
    ) : hud.timeOfDay === 'sunset' ? (
      <Sunrise className="w-3.5 h-3.5" />
    ) : (
      <Moon className="w-3.5 h-3.5" />
    );

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#11151b]">
      {/* Full-viewport 3D WebGL canvas */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Top-Left Brand Wordmark, Quiet Controls Hint & Live Road Name / GPS Nav */}
      <div className="pointer-events-none absolute top-4 left-5 z-20 flex flex-col items-start gap-2">
        <div className="flex flex-col gap-0.5">
          <div className="font-display text-2xl font-bold tracking-wide text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.6)]">
            CrashLab
          </div>
          <div className="text-[12px] text-slate-200/90 drop-shadow-[0_1px_3px_rgba(0,0,0,0.75)]">
            {hud.gamepadConnected ? (
              <>
                RT/LT Drive <span aria-hidden="true">·</span> R3 FSD <span aria-hidden="true">·</span> LB/RB Signal <span aria-hidden="true">·</span> D-Pad Speed/Cars{' '}
                <span aria-hidden="true">·</span> A Drift <span aria-hidden="true">·</span> X Repair <span aria-hidden="true">·</span> Y Cam
              </>
            ) : (
              <>
                WASD Drive <span aria-hidden="true">·</span> R FSD <span aria-hidden="true">·</span> Q/E Signal <span aria-hidden="true">·</span> -/+ Speed{' '}
                <span aria-hidden="true">·</span> Space Drift <span aria-hidden="true">·</span> G Garage <span aria-hidden="true">·</span> V Repair
              </>
            )}
          </div>
        </div>
        <NavWidget
          mapId={hud.mapId}
          nav={hud.nav}
          onSelectDestination={(destId) => engineRef.current?.setNavDestination(destId)}
        />
      </div>

      {/* Top-Right Compact Telemetry Stack */}
      <div className="absolute top-4 right-5 z-10 flex flex-col items-end gap-2">
        <div className="pointer-events-none flex items-stretch gap-2.5">
          {/* Damage Skeleton + G-Force Circle */}
          <div className="hud-surface-subtle rounded-lg px-3 py-2 flex items-center gap-3">
            <svg width="46" height="62" viewBox="0 0 46 62" aria-label="Chassis damage and tire load">
              <rect
                x="12"
                y="10"
                width="22"
                height="42"
                rx="4"
                fill="rgba(255,255,255,0.05)"
                stroke="rgba(255,255,255,0.22)"
                strokeWidth="1"
              />
              {/* Engine core tint */}
              <rect
                x="17"
                y="13"
                width="12"
                height="10"
                rx="2"
                fill={dmgColor(hud.damage.engine)}
                fillOpacity={hud.damage.engine > 0.15 ? 0.65 : 0.18}
              />
              <line x1="15" y1="10" x2="31" y2="10" stroke={dmgColor(hud.damage.front)} strokeWidth="2.5" strokeLinecap="round" />
              <line x1="15" y1="52" x2="31" y2="52" stroke={dmgColor(hud.damage.rear)} strokeWidth="2.5" strokeLinecap="round" />
              <line x1="12" y1="16" x2="12" y2="46" stroke={dmgColor(hud.damage.left)} strokeWidth="2.5" strokeLinecap="round" />
              <line x1="34" y1="16" x2="34" y2="46" stroke={dmgColor(hud.damage.right)} strokeWidth="2.5" strokeLinecap="round" />
              {[
                { x: 4, y: 12, i: 0 },
                { x: 37, y: 12, i: 1 },
                { x: 4, y: 39, i: 2 },
                { x: 37, y: 39, i: 3 },
              ].map((w) => {
                const detached = hud.wheelsDetached[w.i];
                return (
                  <rect
                    key={w.i}
                    x={w.x}
                    y={w.y}
                    width="5"
                    height="12"
                    rx="1.5"
                    fill={detached ? 'none' : loadColor(hud.wheelLoads[w.i], hud.damage.wheels[w.i], false)}
                    stroke={detached ? '#ef4444' : 'none'}
                    strokeDasharray={detached ? '2 1.5' : undefined}
                    strokeWidth={detached ? 1.2 : 0}
                    fillOpacity={detached ? 0 : Math.min(1, 0.35 + hud.wheelLoads[w.i] * 0.4)}
                  />
                );
              })}
            </svg>

            <div className="flex flex-col items-center gap-0.5">
              <svg width="44" height="44" viewBox="-23 -23 46 46" aria-label="G-force meter">
                <circle cx="0" cy="0" r="19" fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="1" />
                <circle cx="0" cy="0" r="9.5" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
                <line x1="-19" y1="0" x2="19" y2="0" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
                <line x1="0" y1="-19" x2="0" y2="19" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
                <circle cx={gX} cy={gY} r="3.6" fill="#f59e0b" />
              </svg>
              <span className="text-[10px] font-mono-num text-slate-300">
                Flex {hud.chassisFlexPct.toFixed(0)}%
              </span>
            </div>
          </div>

          {/* Tesla-style Dashboard: Speed / PRND / Unit Toggle + Blind-Spot Arcs */}
          <div className="relative hud-surface rounded-xl px-4 py-2.5 min-w-[176px] flex flex-col justify-between border border-white/15 bg-slate-950/85 shadow-lg overflow-hidden">
            {hud.blindSpotLeft && (
              <div
                className={`absolute left-0 top-1 bottom-1 w-1 rounded-r ${
                  hud.turnSignal === 'left' ? 'bg-red-500 animate-pulse' : 'bg-amber-400/80'
                }`}
                title="Blind-spot vehicle on left"
              />
            )}
            {hud.blindSpotRight && (
              <div
                className={`absolute right-0 top-1 bottom-1 w-1 rounded-l ${
                  hud.turnSignal === 'right' ? 'bg-red-500 animate-pulse' : 'bg-amber-400/80'
                }`}
                title="Blind-spot vehicle on right"
              />
            )}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-baseline gap-1.5">
                <span className="font-mono-num text-4xl font-light tracking-tight leading-none text-white tabular-nums">
                  {fmtSpeed(hud.speedKmh)}
                </span>
                <button
                  type="button"
                  onClick={() => setSpeedUnit((u) => (u === 'mph' ? 'kph' : 'mph'))}
                  className="text-[10px] font-semibold tracking-wider px-1.5 py-0.5 rounded bg-white/10 hover:bg-sky-500/25 text-slate-300 hover:text-sky-200 border border-white/10 transition cursor-pointer"
                  title="Switch between MPH and km/h"
                >
                  {unitLabel}
                </button>
              </div>
              <div className="flex items-center gap-1 text-[11px] font-semibold tracking-wider">
                {(['P', 'R', 'N', 'D'] as const).map((g) => {
                  const active =
                    (g === 'R' && hud.gear === 'R') ||
                    (g === 'N' && hud.gear === 'N') ||
                    (g === 'P' && hud.gear === 'P') ||
                    (g === 'D' && !['P', 'R', 'N'].includes(String(hud.gear)));
                  return (
                    <span
                      key={g}
                      className={active ? 'text-sky-300 font-bold' : 'text-slate-600'}
                    >
                      {g}
                    </span>
                  );
                })}
              </div>
            </div>
            <div className="mt-1.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full transition-[width] duration-75"
                style={{
                  width: `${Math.round(hud.rpmRatio * 100)}%`,
                  backgroundColor: hud.engineStalled
                    ? '#ef4444'
                    : hud.rpmRatio > 0.86
                      ? '#ef4444'
                      : '#f59e0b',
                }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-300 font-mono-num">
              <span>{hud.engineStalled ? 'ENGINE STALLED' : hud.onFire ? 'ENGINE FIRE' : SURFACE_LABEL[hud.surface]}</span>
              <span className={Math.abs(hud.driftAngleDeg) > 12 ? 'text-amber-400' : 'text-slate-400'}>
                {Math.abs(Math.round(hud.driftAngleDeg))}°
              </span>
            </div>
          </div>
        </div>

        {/* Compact Quick Sandbox Tools Strip */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => engineRef.current?.cycleTimeScale()}
            className={`hud-surface-subtle px-2.5 py-1 rounded-md text-[11px] font-mono-num font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
              hud.timeScale < 1 ? 'text-amber-300 border border-amber-400/40' : 'text-slate-200 hover:text-white'
            }`}
            title="Cycle slow-motion speed (F)"
          >
            <Timer className="w-3.5 h-3.5" />
            <span>{hud.timeScale}x</span>
          </button>

          <button
            type="button"
            onClick={() => engineRef.current?.setShowBeams(!hud.showBeams)}
            className={`hud-surface-subtle px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
              hud.showBeams ? 'text-emerald-300 border border-emerald-400/40' : 'text-slate-200 hover:text-white'
            }`}
            title="Toggle node-beam skeleton overlay (B)"
          >
            <Grid className="w-3.5 h-3.5" />
            <span>Beams</span>
          </button>

          <button
            type="button"
            onClick={() => engineRef.current?.toggleTurnSignal('left')}
            className={`hud-surface-subtle px-1.5 py-1 rounded-md text-[11px] font-medium flex items-center cursor-pointer shrink-0 transition-colors ${
              hud.turnSignal === 'left'
                ? hud.turnBlinkOn
                  ? 'text-emerald-300 border border-emerald-400/70 bg-emerald-500/25'
                  : 'text-emerald-500/70 border border-emerald-500/30'
                : 'text-slate-300 hover:text-white'
            }`}
            title="Left turn indicator / change lane left (LB / Q)"
            aria-label="Left turn indicator"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => engineRef.current?.setHazards(!hud.hazardsOn)}
            className={`hud-surface-subtle px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
              hud.hazardsOn ? 'text-amber-300 border border-amber-400/40' : 'text-slate-200 hover:text-white'
            }`}
            title="Toggle hazard blinkers (J)"
          >
            <TriangleAlert className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => engineRef.current?.toggleTurnSignal('right')}
            className={`hud-surface-subtle px-1.5 py-1 rounded-md text-[11px] font-medium flex items-center cursor-pointer shrink-0 transition-colors ${
              hud.turnSignal === 'right'
                ? hud.turnBlinkOn
                  ? 'text-emerald-300 border border-emerald-400/70 bg-emerald-500/25'
                  : 'text-emerald-500/70 border border-emerald-500/30'
                : 'text-slate-300 hover:text-white'
            }`}
            title="Right turn indicator / change lane right (RB / E)"
            aria-label="Right turn indicator"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onPointerDown={() => engineRef.current?.setHorn(true)}
            onPointerUp={() => engineRef.current?.setHorn(false)}
            onPointerLeave={() => engineRef.current?.setHorn(false)}
            className="hud-surface-subtle px-2 py-1 rounded-md text-[11px] font-medium text-slate-200 hover:text-white flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            title="Hold horn (L)"
          >
            <Megaphone className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => engineRef.current?.setFsdEnabled(!hud.fsd.enabled)}
            className={`hud-surface-subtle px-2.5 py-1 rounded-md text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
              hud.fsd.enabled
                ? hud.fsdVersion === 'v5'
                  ? 'text-indigo-200 border border-indigo-400/55 bg-indigo-500/20'
                  : hud.fsdVersion === 'v4'
                    ? 'text-sky-300 border border-sky-400/50 bg-sky-500/15'
                    : 'text-emerald-300 border border-emerald-400/50 bg-emerald-500/15'
                : 'text-slate-200 hover:text-white'
            }`}
            title="Toggle Full Self-Driving (R / R3)"
          >
            <Navigation className="w-3.5 h-3.5" />
            <span>{hud.fsdVersion === 'v5' ? 'FSD 5' : hud.fsdVersion === 'v4' ? 'FSD 4' : 'FSD 3'}</span>
          </button>

          <button
            type="button"
            onClick={() => engineRef.current?.setFsdLearningMode(!hud.fsdLearning.active)}
            className={`hud-surface-subtle px-2.5 py-1 rounded-md text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
              hud.fsdLearning.active
                ? 'text-amber-300 border border-amber-400/50 bg-amber-500/15'
                : 'text-slate-200 hover:text-white'
            }`}
            title={
              hud.fsdLearning.active
                ? `Stop Learning Mode (saves everything ${hud.fsdVersion === 'v5' ? 'FSD 5.0' : 'FSD 4.0'} learned)`
                : `Drive manually so ${hud.fsdVersion === 'v5' ? 'FSD 5.0' : 'FSD 4.0'} learns from your driving style`
            }
          >
            <GraduationCap className="w-3.5 h-3.5" />
            <span>{hud.fsdLearning.active ? 'Learning' : 'Learn'}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              engineRef.current?.setFsdVersion(
                hud.fsdVersion === 'v3' ? 'v4' : hud.fsdVersion === 'v4' ? 'v5' : 'v3'
              )
            }
            className={`hud-surface-subtle px-2 py-1 rounded-md text-[10px] font-mono-num font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
              hud.fsdVersion === 'v5'
                ? 'text-indigo-200 border border-indigo-400/50'
                : hud.fsdVersion === 'v4'
                  ? 'text-sky-300 border border-sky-400/40'
                  : 'text-slate-300 hover:text-white'
            }`}
            title="Cycle FSD version: 3.0 → 4.0 → 5.0"
          >
            {hud.fsdVersion === 'v5' ? '5.0 PRO' : hud.fsdVersion === 'v4' ? '4.0 EXP' : '3.0'}
          </button>

          <button
            type="button"
            onClick={() => setVisionLabOpen(true)}
            className="hud-surface-subtle px-2.5 py-1 rounded-md text-[11px] font-semibold text-cyan-200 border border-cyan-400/40 hover:bg-cyan-500/20 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            title="Open FSD 5.0 Real-World Vision Lab (upload dashcam video or live camera)"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Real Video</span>
          </button>

          <button
            type="button"
            onClick={() => engineRef.current?.setLowPowerMode(!hud.lowPowerMode)}
            className={`hud-surface-subtle px-2.5 py-1 rounded-md text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
              hud.lowPowerMode
                ? 'text-emerald-300 border border-emerald-400/40'
                : 'text-slate-200 hover:text-white'
            }`}
            title={hud.lowPowerMode ? 'Fast / Chromebook mode ON (click for High)' : 'High graphics mode ON (click for Fast)'}
          >
            <Zap className="w-3.5 h-3.5" />
            <span>{hud.lowPowerMode ? 'Fast' : 'High'}</span>
          </button>
        </div>
      </div>

      {/* Transient Impact Callout */}
      {showImpactFlash && (
        <div className="pointer-events-none absolute top-24 left-1/2 -translate-x-1/2 z-10 hud-surface rounded-lg px-5 py-2 flex items-center gap-3.5">
          <span className="font-mono-num text-lg font-semibold text-amber-400">
            {hud.lastImpactG.toFixed(1)} G
          </span>
          <span className="text-slate-500" aria-hidden="true">·</span>
          <span className="text-xs text-slate-100 font-semibold">{hud.lastImpactZone}</span>
          <span className="text-slate-500" aria-hidden="true">·</span>
          <span className="text-xs text-slate-200 font-mono-num">
            {fmtSpeed(hud.lastImpactSpeedKmh)} {unitLabel}
          </span>
          <span className="text-slate-500" aria-hidden="true">·</span>
          <span className="text-xs text-slate-300 font-mono-num">
            {hud.integrityPct}% intact
          </span>
        </div>
      )}

      {/* Slide-out 10-Vehicle Garage Drawer */}
      {garageOpen && (
        <div className="absolute top-16 left-5 z-30 hud-surface rounded-xl w-[320px] max-h-[70vh] flex flex-col overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-white/10 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Car className="w-4 h-4 text-amber-400" />
              <span>Vehicle Garage ({VEHICLE_ORDER.length})</span>
            </div>
            <button
              type="button"
              onClick={() => setGarageOpen(false)}
              className="text-slate-400 hover:text-white cursor-pointer"
              aria-label="Close garage"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-2 overflow-y-auto flex flex-col gap-1">
            {VEHICLE_ORDER.map((vt: VehicleType) => {
              const s = VEHICLE_SPECS[vt];
              const active = hud.vehicleType === vt;
              return (
                <button
                  key={vt}
                  type="button"
                  onClick={() => {
                    engineRef.current?.setVehicleType(vt);
                  }}
                  className={`w-full px-3 py-2 rounded-lg text-left transition-colors cursor-pointer flex items-center justify-between ${
                    active ? 'bg-amber-500 text-slate-950' : 'hover:bg-white/10 text-slate-100'
                  }`}
                >
                  <div className="flex flex-col">
                    <span className="text-xs font-semibold leading-tight">{s.label}</span>
                    <span className={`text-[10px] font-mono-num ${active ? 'text-slate-900' : 'text-slate-400'}`}>
                      {s.category} · {s.drivetrain} · {Math.round(s.mass / 100) / 10}t
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`text-[10px] font-mono-num ${active ? 'text-slate-900' : 'text-slate-300'}`}>
                      {fmtSpeed(s.maxSpeed * 3.6)} {unitLabel}
                    </span>
                    <span
                      className="w-3 h-3 rounded-full border border-white/30 shrink-0"
                      style={{ backgroundColor: `#${s.paintColor.toString(16).padStart(6, '0')}` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>

          <div className="px-3.5 py-2.5 border-t border-white/10 flex items-center justify-between">
            <span className="text-[11px] text-slate-300">Paint</span>
            <div className="flex items-center gap-1.5">
              {PAINTS.map((p) => (
                <button
                  key={p.hex}
                  type="button"
                  aria-label={p.name}
                  title={p.name}
                  onClick={() => engineRef.current?.setPaintColor(p.hex)}
                  className="w-4.5 h-4.5 rounded-full cursor-pointer border border-white/25 hover:scale-110 transition-transform"
                  style={{ backgroundColor: p.css }}
                />
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Bottom Control Dock (replaced directly by FSD Autopilot UI while FSD is active) */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-1.5 max-w-[97vw]">
        {hud.fsd.enabled && (hud.fsdVersion === 'v4' || hud.fsdVersion === 'v5') && fsdDiagOpen && hud.fsdDiagnostics && (
          <div className={`hud-surface rounded-xl px-3.5 py-2.5 w-full max-w-[660px] border text-[10px] font-mono-num text-slate-200 flex flex-col gap-2 ${
            hud.fsdVersion === 'v5' ? 'border-indigo-400/45' : 'border-sky-400/35'
          }`}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-1.5">
              <span className={`font-semibold tracking-wide uppercase ${hud.fsdVersion === 'v5' ? 'text-indigo-200' : 'text-sky-300'}`}>
                {hud.fsdVersion === 'v5' ? 'FSD 5.0 · Quintic Spline & IDM Planner' : 'FSD 4.0 Experimental · Rule-Based Adaptation'}
              </span>
              <span className="text-slate-400">
                {hud.fsdDiagnostics.avgUpdateMs.toFixed(2)}ms avg · {hud.fsdDiagnostics.peakUpdateMs.toFixed(2)}ms peak
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1 text-slate-300">
              <span>Zone: <strong className="text-white">{hud.fsdDiagnostics.roadZone}</strong></span>
              <span>Tracked: <strong className="text-white">{hud.fsdDiagnostics.trackedTraffic} cars / {hud.fsdDiagnostics.nearbyObstacles} obs</strong></span>
              <span>Min TTC: <strong className="text-white">{hud.fsdDiagnostics.minTtcSec !== null ? `${hud.fsdDiagnostics.minTtcSec.toFixed(2)}s` : '—'}</strong></span>
              <span>Overtake: <strong className="text-white">{hud.fsdDiagnostics.overtakeState}</strong></span>
              <span>Ramp: <strong className="text-white">{hud.fsdDiagnostics.activeRampId ?? 'none'}</strong></span>
              <span>Hazards: <strong className="text-white">{hud.fsdDiagnostics.hazardMemoryCount} cells</strong></span>
              <span>Wraps: <strong className="text-white">{hud.fsdDiagnostics.wrapEventsDetected}</strong></span>
              <span>Rev Guard: <strong className={hud.fsdDiagnostics.reverseGuardActive ? 'text-amber-300' : 'text-slate-400'}>{hud.fsdDiagnostics.reverseGuardActive ? 'ON' : 'off'}</strong></span>
            </div>
            {hud.fsdVersion === 'v5' && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1 text-slate-300 border-t border-white/10 pt-1">
                <span>Planner: <strong className="text-cyan-300">{hud.fsdDiagnostics.plannerMode ?? 'quintic'}</strong></span>
                <span>Lattices: <strong className="text-white">{hud.fsdDiagnostics.candidatesEvaluated ?? 0} paths</strong></span>
                <span>IDM Accel: <strong className="text-indigo-200">{(hud.fsdDiagnostics.idmAccelMs2 ?? 0).toFixed(2)} m/s²</strong></span>
                <span>Cut-In: <strong className={hud.fsdDiagnostics.cutInRisk ? 'text-amber-300' : 'text-emerald-300'}>{hud.fsdDiagnostics.cutInRisk ? 'WARN' : 'clear'}</strong></span>
              </div>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1 text-slate-300 border-t border-white/10 pt-1">
              <span>{hud.fsdVersion === 'v5' ? 'Headway' : 'Brake Lead'}: <strong className="text-amber-300">{hud.fsdDiagnostics.brakingLeadSec.toFixed(2)}s</strong></span>
              <span>Safe Gap: <strong className="text-amber-300">{hud.fsdDiagnostics.safetyMarginM.toFixed(1)}m</strong></span>
              <span>Smoothness: <strong className="text-sky-300">{hud.fsdDiagnostics.smoothnessPct}%</strong></span>
              <span>Corner Pace: <strong className="text-sky-300">{hud.fsdDiagnostics.cornerPacePct}%</strong></span>
              <span>Wall Gap: <strong className="text-amber-300">{hud.fsdDiagnostics.wallMarginM.toFixed(1)}m</strong></span>
              <span>Demo: <strong className="text-amber-300">{hud.fsdDiagnostics.demoKm.toFixed(2)}km · {hud.fsdDiagnostics.demoLessons}</strong></span>
              <span>Profile: <strong className="text-white uppercase">{hud.fsdDiagnostics.profile}</strong></span>
              <span>Signal: <strong className={
                hud.fsdDiagnostics.signalState === 'red'
                  ? 'text-red-400 uppercase'
                  : hud.fsdDiagnostics.signalState === 'amber'
                    ? 'text-amber-300 uppercase'
                    : hud.fsdDiagnostics.signalState === 'green'
                      ? 'text-emerald-400 uppercase'
                      : 'text-slate-400'
              }>{hud.fsdDiagnostics.signalState}</strong></span>
            </div>
            <div className="text-slate-300 border-t border-white/10 pt-1">
              <span className="text-slate-400">Decision:</span>{' '}
              <span className="text-white">{hud.fsdDiagnostics.decisionReason}</span>
              <span className="text-slate-400"> ({hud.fsdDiagnostics.decisionConfidencePct}%)</span>
            </div>
            {(hud.fsdDiagnostics.decisionLogs.length > 0 || hud.fsdDiagnostics.riskLogs.length > 0) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border-t border-white/10 pt-1.5 text-[9px] text-slate-400">
                <div className="flex flex-col gap-0.5 max-h-[72px] overflow-y-auto">
                  <span className="text-slate-300 font-semibold">Decision Log</span>
                  {hud.fsdDiagnostics.decisionLogs.slice(0, 4).map((entry, idx) => (
                    <span key={`${entry.timeMs}-${idx}`} className="truncate">
                      [{fmtSpeed(entry.speedKmh)} {unitLabel}] {entry.intent}: {entry.reason}
                    </span>
                  ))}
                </div>
                <div className="flex flex-col gap-0.5 max-h-[72px] overflow-y-auto">
                  <span className="text-slate-300 font-semibold">Risk Log</span>
                  {hud.fsdDiagnostics.riskLogs.length === 0 ? (
                    <span>No recent collision risks</span>
                  ) : (
                    hud.fsdDiagnostics.riskLogs.slice(0, 4).map((entry, idx) => (
                      <span key={`${entry.timeMs}-${idx}`} className="truncate">
                        {entry.source} · TTC {entry.ttcSec.toFixed(1)}s · {entry.clearanceM.toFixed(1)}m
                      </span>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        )}
        {hud.fsdLearning.active && !hud.fsd.enabled && (
          <div className="hud-surface rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-center gap-3 border border-amber-400/45 shadow-[0_8px_28px_rgba(0,0,0,0.45)] text-[11px]">
            <div className="flex items-center gap-1.5 text-amber-300 font-semibold uppercase tracking-wide shrink-0">
              <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
              <GraduationCap className="w-3.5 h-3.5" />
              <span>Learning You</span>
            </div>
            <div className="h-5 w-px bg-white/15 hidden sm:block" />
            <div className="flex items-center gap-2 font-mono-num text-[10px] text-slate-300">
              <span>
                <strong className="text-white">{hud.fsdLearning.sessionMeters}m</strong> drive
              </span>
              <span>·</span>
              <span>
                <strong className="text-amber-300">{hud.fsdLearning.sessionLessons}</strong> new
                <span className="text-slate-400"> ({hud.fsdLearning.lessonsLearned} total)</span>
              </span>
              <span>·</span>
              <span className="hidden md:inline text-slate-400">
                Smooth {hud.fsdLearning.smoothnessPct}% · Corner {hud.fsdLearning.cornerPacePct}% · Brake {hud.fsdLearning.brakingLeadSec.toFixed(1)}s · Match:{' '}
                <strong className="text-amber-300 uppercase">{hud.fsdLearning.suggestedProfile}</strong>
              </span>
            </div>
            <div className="h-5 w-px bg-white/15 hidden sm:block" />
            <span className="text-[10px] font-mono-num text-amber-200/95 max-w-[210px] truncate" title={hud.fsdLearning.lastLesson}>
              {hud.fsdLearning.lastLesson}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => engineRef.current?.setFsdLearningMode(false, true)}
                className="px-2.5 py-1 rounded-md bg-sky-400 hover:bg-sky-300 text-slate-950 text-[10px] font-bold cursor-pointer whitespace-nowrap"
                title="Save what FSD 4.0 learned and engage it right now"
              >
                Test {hud.fsdVersion === 'v5' ? 'FSD 5' : 'FSD 4'}
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.setFsdLearningMode(false, false)}
                className="px-2 py-1 rounded-md bg-white/10 hover:bg-white/20 text-slate-200 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
                title="Stop Learning Mode and keep driving manually"
              >
                Done
              </button>
            </div>
          </div>
        )}
        {hud.fsd.enabled ? (
          <div className={`hud-surface rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-center gap-3 shadow-[0_10px_30px_rgba(0,0,0,0.45)] border ${
            hud.fsdVersion === 'v5'
              ? 'border-indigo-400/50'
              : hud.fsdVersion === 'v4'
                ? 'border-sky-400/40'
                : 'border-emerald-400/35'
          }`}>
            {/* Left Turn Signal / Lane Change Left (LB / Q) */}
            <button
              type="button"
              onClick={() => engineRef.current?.toggleTurnSignal('left')}
              className={`px-2.5 py-1.5 rounded-lg flex items-center gap-1 text-[11px] font-semibold cursor-pointer transition-colors whitespace-nowrap shrink-0 border ${
                hud.turnSignal === 'left'
                  ? hud.turnBlinkOn
                    ? 'bg-emerald-500/30 border-emerald-400 text-emerald-200 shadow-[0_0_12px_rgba(52,211,153,0.45)]'
                    : 'bg-emerald-950/50 border-emerald-500/40 text-emerald-400/60'
                  : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/15 hover:text-white'
              }`}
              title="Signal left to change lane left (LB / Q)"
            >
              <ChevronLeft className="w-4 h-4" />
              <span className="font-mono-num">{hud.gamepadConnected ? 'LB' : 'Q'}</span>
            </button>

            <div className="h-7 w-px bg-white/15 hidden sm:block" />

            {/* Posted Road Speed Limit Sign */}
            <div
              className="w-10 h-10 rounded-full bg-white border-[3px] border-red-600 flex flex-col items-center justify-center shrink-0 shadow-sm"
              title="Current road speed limit"
            >
              <span className="text-[7px] font-bold uppercase leading-none text-slate-700 tracking-tighter">
                MAX
              </span>
              <span className="font-mono-num text-[13px] font-extrabold leading-none text-slate-950">
                {hud.fsd.speedLimitKmh}
              </span>
            </div>

            {/* Tesla FSD Reality View — Live Speed & MAX Pill */}
            <div className="flex items-center gap-2 bg-slate-950/90 px-3 py-1.5 rounded-2xl border border-sky-400/35 shadow-lg">
              <button
                type="button"
                onClick={() => engineRef.current?.adjustFsdSpeedOffset(-5)}
                className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-slate-100 cursor-pointer shrink-0"
                title={`Decrease set speed (- / D-Pad Down)`}
                aria-label="Decrease set speed"
              >
                <Minus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.resetFsdSpeedOffset()}
                className="px-3 flex flex-col items-center cursor-pointer min-w-[108px]"
                title="Click to reset speed back to the posted speed limit"
              >
                <span className="font-mono-num text-lg font-semibold leading-none text-white tabular-nums">
                  {fmtSpeed(hud.speedKmh)}
                  <span className="text-xs font-normal text-slate-400 mx-1">/</span>
                  <span className="text-sky-300">MAX {fmtSpeed(hud.fsd.setSpeedKmh)}</span>
                  <span className="text-[10px] font-normal text-slate-400 ml-1">{unitLabel}</span>
                </span>
                <span
                  className={`font-mono-num text-[11px] leading-tight mt-0.5 ${
                    hud.fsd.speedOffsetKmh > 0
                      ? 'text-amber-300'
                      : hud.fsd.speedOffsetKmh < 0
                        ? 'text-sky-300'
                        : 'text-emerald-300'
                  }`}
                >
                  {hud.fsd.speedOffsetKmh === 0
                    ? 'AUTO LIMIT'
                    : `${hud.fsd.speedOffsetKmh > 0 ? '+' : ''}${fmtSpeed(hud.fsd.speedOffsetKmh)} ${unitLabel}`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.adjustFsdSpeedOffset(5)}
                className="p-1.5 rounded-md bg-white/10 hover:bg-white/20 text-slate-100 cursor-pointer shrink-0"
                title="Increase set speed by 5 km/h (+ / D-Pad Up)"
                aria-label="Increase set speed"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="h-7 w-px bg-white/15 hidden sm:block" />

            {/* FSD Status & Learning Readout */}
            <div className="flex flex-col items-start min-w-[155px] max-w-[230px]">
              <div className="flex items-center gap-2 text-[11px] font-mono-num">
                <Navigation className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span
                  className={`font-bold uppercase tracking-wide ${
                    hud.fsd.intent === 'braking'
                      ? 'text-red-400'
                      : hud.fsd.intent === 'evading' || hud.fsd.intent === 'lane-change' || hud.fsd.intent === 'reversing'
                        ? 'text-amber-300'
                        : 'text-emerald-300'
                  }`}
                >
                  {hud.turnSignal === 'left'
                    ? 'CHANGING LEFT'
                    : hud.turnSignal === 'right'
                      ? 'CHANGING RIGHT'
                      : hud.fsd.intent.replace('-', ' ')}
                </span>
                <span className="text-slate-500">·</span>
                <span className="text-slate-200">{hud.fsd.confidencePct}%</span>
                {hud.fsdAttentionNudge && (
                  <span className="ml-1 px-2 py-0.5 rounded bg-sky-500/25 text-sky-200 border border-sky-400/50 text-[10px] font-semibold animate-pulse">
                    Apply slight turning force to wheel
                  </span>
                )}
                {hud.nearbyRamp && (
                  <span className="ml-1 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-400/40 text-[9px] font-bold uppercase tracking-wider">
                    {hud.nearbyRamp.kind}: {hud.nearbyRamp.name} · {hud.nearbyRamp.distM}m
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => engineRef.current?.toggleCopilotAssist()}
                  className={`ml-1 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider border transition ${
                    hud.copilotAssist
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/40'
                      : 'bg-white/5 text-slate-400 border-white/10'
                  }`}
                  title="Collaborative Co-Pilot Assist during manual driving"
                >
                  Co-Pilot {hud.copilotAssist ? 'ON' : 'OFF'}
                </button>
                {(hud.fsdVersion === 'v4' || hud.fsdVersion === 'v5') && hud.fsdDiagnostics && hud.fsdDiagnostics.signalState !== 'none' && (
                  <span
                    className={`ml-1 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider flex items-center gap-1 border ${
                      hud.fsdDiagnostics.signalState === 'red'
                        ? 'bg-red-500/20 border-red-400/50 text-red-300'
                        : hud.fsdDiagnostics.signalState === 'amber'
                          ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                          : 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                    }`}
                    title="Upcoming traffic light phase"
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${
                      hud.fsdDiagnostics.signalState === 'red'
                        ? 'bg-red-400'
                        : hud.fsdDiagnostics.signalState === 'amber'
                          ? 'bg-amber-400'
                          : 'bg-emerald-400'
                    }`} />
                    {hud.fsdDiagnostics.signalState}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 text-[10px] font-mono-num text-slate-400 mt-0.5 w-full">
                <span>{hud.fsd.cleanKm.toFixed(2)} km</span>
                <span>·</span>
                <span>{hud.fsd.crashesLearned} learned</span>
                <span>·</span>
                <span className="truncate" title={hud.fsd.lastLesson}>
                  {hud.fsd.lastLesson}
                </span>
              </div>
            </div>

            <div className="h-7 w-px bg-white/15 hidden sm:block" />

            {/* Right Turn Signal / Lane Change Right (RB / E) */}
            <button
              type="button"
              onClick={() => engineRef.current?.toggleTurnSignal('right')}
              className={`px-2.5 py-1.5 rounded-lg flex items-center gap-1 text-[11px] font-semibold cursor-pointer transition-colors whitespace-nowrap shrink-0 border ${
                hud.turnSignal === 'right'
                  ? hud.turnBlinkOn
                    ? 'bg-emerald-500/30 border-emerald-400 text-emerald-200 shadow-[0_0_12px_rgba(52,211,153,0.45)]'
                    : 'bg-emerald-950/50 border-emerald-500/40 text-emerald-400/60'
                  : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/15 hover:text-white'
              }`}
              title="Signal right to change lane right (RB / E)"
            >
              <span className="font-mono-num">{hud.gamepadConnected ? 'RB' : 'E'}</span>
              <ChevronRight className="w-4 h-4" />
            </button>

            {/* Version selector, Reset Memory & Disengage FSD */}
            <div className="flex items-center gap-1.5">
              <div className="flex items-center rounded-md bg-white/5 border border-white/10 p-0.5">
                <button
                  type="button"
                  onClick={() => engineRef.current?.setFsdVersion('v3')}
                  className={`px-1.5 py-1 rounded text-[10px] font-mono-num font-semibold cursor-pointer ${
                    hud.fsdVersion === 'v3'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                  title="FSD 3.0 — STABLE"
                >
                  3.0
                </button>
                <button
                  type="button"
                  onClick={() => engineRef.current?.setFsdVersion('v4')}
                  className={`px-1.5 py-1 rounded text-[10px] font-mono-num font-semibold cursor-pointer ${
                    hud.fsdVersion === 'v4'
                      ? 'bg-sky-400 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                  title="FSD 4.0 — EXPERIMENTAL"
                >
                  4.0
                </button>
                <button
                  type="button"
                  onClick={() => engineRef.current?.setFsdVersion('v5')}
                  className={`px-1.5 py-1 rounded text-[10px] font-mono-num font-semibold cursor-pointer ${
                    hud.fsdVersion === 'v5'
                      ? 'bg-indigo-400 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                  title="FSD 5.0 — QUINTIC SPLINE & IDM"
                >
                  5.0
                </button>
              </div>
              {(hud.fsdVersion === 'v4' || hud.fsdVersion === 'v5') && (
                <>
                  <div
                    className="flex items-center rounded-md bg-white/5 border border-white/10 p-0.5"
                    title="Driving style profile"
                  >
                    {(['chill', 'standard', 'hurry'] as const).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => engineRef.current?.setFsdProfile(p)}
                        className={`px-1.5 py-1 rounded text-[10px] font-mono-num font-semibold cursor-pointer capitalize ${
                          hud.fsdProfile === p
                            ? p === 'chill'
                              ? 'bg-teal-400 text-slate-950'
                              : p === 'hurry'
                                ? 'bg-amber-400 text-slate-950'
                                : 'bg-sky-400 text-slate-950'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {p === 'standard' ? 'Std' : p}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => engineRef.current?.setFsdLearningMode(true)}
                    className="px-2 py-1.5 rounded-md text-[10px] font-mono-num font-semibold cursor-pointer shrink-0 border bg-amber-500/15 border-amber-400/40 text-amber-200 hover:bg-amber-500/25"
                    title="Take over driving so FSD 4.0 learns from you"
                  >
                    Learn
                  </button>
                  <button
                    type="button"
                    onClick={() => setFsdDiagOpen((v) => !v)}
                    className={`px-2 py-1.5 rounded-md text-[10px] font-mono-num font-semibold cursor-pointer shrink-0 border ${
                      fsdDiagOpen
                        ? 'bg-sky-500/25 border-sky-400/60 text-sky-200'
                        : 'bg-white/10 border-white/10 text-slate-300 hover:text-white'
                    }`}
                    title="Toggle FSD 4.0 diagnostics panel"
                  >
                    Diag
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => engineRef.current?.resetFsdMemory()}
                className="p-1.5 rounded-md bg-white/10 text-slate-300 hover:bg-white/20 hover:text-amber-300 cursor-pointer shrink-0"
                title={`Reset learned ${hud.fsdVersion === 'v4' ? 'FSD 4.0' : 'FSD 3.0'} memory`}
                aria-label="Reset learned FSD memory"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.setFsdEnabled(false)}
                className={`px-2.5 py-1.5 rounded-lg text-slate-950 text-[11px] font-bold cursor-pointer whitespace-nowrap shrink-0 ${
                  hud.fsdVersion === 'v4'
                    ? 'bg-sky-400 hover:bg-sky-300'
                    : 'bg-emerald-500 hover:bg-emerald-400'
                }`}
                title="Disengage FSD (R / R3)"
              >
                Exit FSD
              </button>
            </div>
          </div>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setDockOpen((v) => !v)}
              className="hud-surface-subtle rounded-md px-3 py-1 text-[11px] font-medium text-slate-200 hover:text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              {dockOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
              <span>{dockOpen ? 'Hide Controls' : 'Show Controls'}</span>
            </button>

            {dockOpen && (
              <div className="hud-surface rounded-xl px-3 py-2 flex flex-wrap items-center justify-center gap-2.5">
                {/* Active Vehicle Button -> Opens Garage */}
                <button
                  type="button"
                  onClick={() => setGarageOpen((o) => !o)}
                  className={`px-2.5 py-1.5 text-xs font-semibold rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                    garageOpen ? 'bg-amber-500 text-slate-950' : 'bg-white text-slate-950 hover:bg-slate-200'
                  }`}
                  title="Open vehicle garage (G)"
                >
                  <Car className="w-3.5 h-3.5" />
                  <span>{activeSpec.label}</span>
                </button>

                <div className="h-5 w-px bg-white/15 hidden sm:block" />

                {/* Map Switcher */}
                <div className="flex items-center gap-1 bg-white/5 p-0.5 rounded-lg">
                  {([
                    { id: 'desert', label: 'Desert' },
                    { id: 'grid', label: 'Grid Lab' },
                    { id: 'motorway', label: 'Motorway' },
                    { id: 'gauntlet', label: 'Gauntlet' },
                  ] as Array<{ id: MapId; label: string }>).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => engineRef.current?.setMapId(m.id)}
                      className={`px-2 py-1.5 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        hud.mapId === m.id ? 'bg-white/20 text-white' : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {/* AI / Scenario Mode */}
                <div className="flex items-center gap-1 bg-white/5 p-0.5 rounded-lg">
                  {([
                    { id: 'parked', label: 'T-Bone' },
                    { id: 'pileup', label: 'Pileup' },
                    { id: 'headon', label: 'Head-On' },
                    { id: 'traffic', label: 'Circuit' },
                    { id: 'pursuit', label: 'Pursuit' },
                    { id: 'mayhem', label: 'Chaos' },
                  ] as Array<{ id: TrafficMode; label: string }>).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => engineRef.current?.setTrafficMode(m.id)}
                      className={`px-2 py-1.5 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        hud.trafficMode === m.id ? 'bg-white/20 text-white' : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {m.id === 'traffic' && hud.mapId === 'motorway' ? 'Normal' : m.label}
                    </button>
                  ))}
                </div>

                <div className="h-5 w-px bg-white/15 hidden sm:block" />

                {/* Camera, Lighting, Assists */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => engineRef.current?.cycleCamera()}
                    className="px-2 py-1.5 text-[11px] font-medium rounded-md bg-white/10 text-slate-100 hover:bg-white/20 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 capitalize"
                    title="Cycle 6 cameras (C)"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>{hud.cameraMode}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const order: TimeOfDay[] = ['day', 'sunset', 'night'];
                      engineRef.current?.setTimeOfDay(order[(order.indexOf(hud.timeOfDay) + 1) % order.length]);
                    }}
                    className="px-2 py-1.5 text-[11px] font-medium rounded-md bg-white/10 text-slate-100 hover:bg-white/20 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 capitalize"
                    title="Cycle lighting"
                  >
                    {todIcon}
                    <span>{hud.timeOfDay}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => engineRef.current?.setTcEnabled(!hud.tcEnabled)}
                    className={`px-2 py-1.5 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap shrink-0 ${
                      hud.tcEnabled ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-400/40' : 'bg-white/10 text-slate-300'
                    }`}
                    title="Toggle traction control (T)"
                  >
                    TC
                  </button>

                  <button
                    type="button"
                    onClick={() => engineRef.current?.setAbsEnabled(!hud.absEnabled)}
                    className={`px-2 py-1.5 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap shrink-0 ${
                      hud.absEnabled ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-400/40' : 'bg-white/10 text-slate-300'
                    }`}
                    title="Toggle ABS"
                  >
                    ABS
                  </button>

                  <button
                    type="button"
                    onClick={() => engineRef.current?.setManualGearbox(!hud.manualGearbox)}
                    className={`px-2 py-1.5 text-[11px] font-mono-num font-semibold rounded-md cursor-pointer whitespace-nowrap shrink-0 ${
                      hud.manualGearbox ? 'bg-amber-500/25 text-amber-300 border border-amber-400/40' : 'bg-white/10 text-slate-300'
                    }`}
                    title="Toggle Manual/Auto gearbox (Q/E shift)"
                  >
                    {hud.manualGearbox ? 'M' : 'A'}
                  </button>
                </div>

                <div className="h-5 w-px bg-white/15 hidden sm:block" />

                {/* Actions */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => engineRef.current?.triggerCrashTest()}
                    className="px-2.5 py-1.5 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>Crash</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => engineRef.current?.repairPlayer()}
                    className="px-2 py-1.5 text-[11px] font-medium rounded-md bg-white/10 text-slate-100 hover:bg-white/20 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                    title="Repair vehicle (V)"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    <span>Fix</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => engineRef.current?.resetWorld()}
                    className="p-1.5 rounded-md bg-white/10 text-slate-200 hover:bg-white/20 cursor-pointer shrink-0"
                    aria-label="Reset map"
                    title="Reset map"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const next = !muted;
                      setMuted(next);
                      engineRef.current?.setMuted(next);
                    }}
                    className="p-1.5 rounded-md bg-white/10 text-slate-200 hover:bg-white/20 cursor-pointer shrink-0"
                    aria-label={muted ? 'Unmute audio' : 'Mute audio'}
                  >
                    {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Bottom-Left Quiet Integrity & Hardware Status */}
      <div className="pointer-events-none absolute bottom-5 left-5 z-10 hidden xl:flex items-center gap-3 text-[11px] font-mono-num text-slate-300 drop-shadow-[0_1px_3px_rgba(0,0,0,0.7)]">
        <span className={hud.integrityPct < 55 ? 'text-red-400' : 'text-slate-200'}>
          {hud.integrityPct}% intact
        </span>
        {hud.partsDetached > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-amber-300">{hud.partsDetached} detached</span>
          </>
        )}
        <span aria-hidden="true">·</span>
        <span>Peak {hud.peakG.toFixed(1)} G</span>
        <span aria-hidden="true">·</span>
        <span>Best {hud.bestG.toFixed(1)} G</span>
        {hud.gamepadConnected && (
          <>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5 text-amber-300">
              <Gamepad2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Controller</span>
            </span>
          </>
        )}
      </div>

      {visionLabOpen && (
        <RealWorldLab
          initialProfile={hud.fsdProfile}
          onClose={() => setVisionLabOpen(false)}
        />
      )}
    </div>
  );
}
