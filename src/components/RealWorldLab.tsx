import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ResearchDatasetPanel } from './ResearchDatasetPanel';
import {
  Activity,
  Camera,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Eye,
  FileSpreadsheet,
  Film,
  Pause,
  Play,
  Sliders,
  Sparkles,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react';
import { FsdProfile } from '../game/types';
import { drawArOverlay } from '../vision/arRenderer';
import { fuseDetections } from '../vision/fusion';
import { BrowserObjectDetector } from '../vision/detector';
import { DigitalTwin3D } from '../vision/DigitalTwin3D';
import { LaneEstimator } from '../vision/lanes';
import { computeShadowPlan } from '../vision/shadowPlanner';
import {
  Learned2k19Params,
  learnFrom2k19Frame,
  loadLearned2k19Params,
  resetLearned2k19Params,
  saveLearned2k19Params,
} from '../vision/videoLearner';
import { MultiObjectTracker } from '../vision/tracker';
import {
  AutoAiIntervalSec,
  CameraCalibration,
  DEFAULT_CALIBRATION,
  DetectorSource,
  GeminiSceneAnalysis,
  GpsSpeedSample,
  LaneEstimate,
  RawDetection,
  ShadowPlanOutput,
  ShadowTelemetry,
  TrackedObject,
  TwinCameraPreset,
  VisionSourceKind,
  VisionViewMode,
} from '../vision/types';

interface RealWorldLabProps {
  onClose: () => void;
  initialProfile: FsdProfile;
}

interface SampleClip {
  id: string;
  title: string;
  dataset: string;
  videoUrl: string;
  telemetryUrl: string | null;
  durationSec: number;
  speedRange: string;
  hasSteering: boolean;
  camera: { cameraHeightM: number; fovDeg: number; horizonY: number };
  tag: string;
}

interface ProviderDemo {
  id: string;
  title: string;
  provider: string;
  description: string;
  url: string;
  accessLabel: string;
}

const PROVIDER_DEMOS: ProviderDemo[] = [
  {
    id: 'waymo-e2e',
    title: 'Waymo Open Dataset',
    provider: 'Waymo',
    description: 'Download camera-video research segments after registering and accepting the dataset terms.',
    url: 'https://waymo.com/open/download/',
    accessLabel: 'Dataset downloads',
  },
  {
    id: 'nuplan',
    title: 'nuPlan',
    provider: 'Motional',
    description: 'Register for access to the nuPlan driving dataset and its planning data.',
    url: 'https://www.nuscenes.org/nuplan',
    accessLabel: 'Dataset access',
  },
  {
    id: 'nuscenes',
    title: 'nuScenes',
    provider: 'Motional',
    description: 'Register for non-commercial dataset access. Includes synchronized camera data and annotations.',
    url: 'https://www.nuscenes.org/nuscenes',
    accessLabel: 'Dataset access',
  },
  {
    id: 'bdd100k',
    title: 'BDD100K',
    provider: 'Berkeley DeepDrive',
    description: 'Request access through the official portal. The full video collection is very large; start with a small permitted sample.',
    url: 'https://bdd-data.berkeley.edu/',
    accessLabel: 'Dataset portal',
  },
];


function parseGpsSpeedFile(text: string): GpsSpeedSample[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed);
      const arr = Array.isArray(json) ? json : Array.isArray(json.samples) ? json.samples : [];
      return arr
        .map((row: Record<string, unknown>, idx: number) => {
          const steerRaw = row.steeringDeg ?? row.steering_deg ?? row.steering;
          const steerNum = steerRaw !== undefined ? Number(steerRaw) : NaN;
          return {
            timeSec: Number(row.timeSec ?? row.time ?? row.t ?? idx),
            speedKmh: Number(row.speedKmh ?? row.speed_kmh ?? row.speed ?? 0),
            steeringDeg: Number.isFinite(steerNum) ? steerNum : undefined,
          };
        })
        .filter((s: GpsSpeedSample) => Number.isFinite(s.timeSec) && Number.isFinite(s.speedKmh))
        .sort((a: GpsSpeedSample, b: GpsSpeedSample) => a.timeSec - b.timeSec);
    } catch {
      return [];
    }
  }
  const lines = trimmed.split(/\r?\n/);
  const out: GpsSpeedSample[] = [];
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i].split(',').map((p) => p.trim());
    if (parts.length < 2) continue;
    const t = Number(parts[0]);
    const s = Number(parts[1]);
    const ang = parts.length >= 3 ? Number(parts[2]) : NaN;
    if (Number.isFinite(t) && Number.isFinite(s)) {
      out.push({
        timeSec: t,
        speedKmh: Math.max(0, Math.min(240, s)),
        steeringDeg: Number.isFinite(ang) ? ang : undefined,
      });
    }
  }
  return out.sort((a, b) => a.timeSec - b.timeSec);
}

function lookupTelemetry(
  samples: GpsSpeedSample[],
  timeSec: number
): { speedKmh: number; steeringDeg: number | null } | null {
  if (samples.length === 0) return null;
  if (timeSec <= samples[0].timeSec) {
    return { speedKmh: samples[0].speedKmh, steeringDeg: samples[0].steeringDeg ?? null };
  }
  const last = samples[samples.length - 1];
  if (timeSec >= last.timeSec) {
    return { speedKmh: last.speedKmh, steeringDeg: last.steeringDeg ?? null };
  }
  for (let i = 1; i < samples.length; i++) {
    if (timeSec <= samples[i].timeSec) {
      const a = samples[i - 1];
      const b = samples[i];
      const u = (timeSec - a.timeSec) / Math.max(0.001, b.timeSec - a.timeSec);
      const speedKmh = a.speedKmh + (b.speedKmh - a.speedKmh) * u;
      const steeringDeg =
        a.steeringDeg !== undefined && b.steeringDeg !== undefined
          ? a.steeringDeg + (b.steeringDeg - a.steeringDeg) * u
          : (a.steeringDeg ?? b.steeringDeg ?? null);
      return { speedKmh, steeringDeg };
    }
  }
  return { speedKmh: last.speedKmh, steeringDeg: last.steeringDeg ?? null };
}

export function RealWorldLab({ onClose, initialProfile }: RealWorldLabProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const arCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const gpsInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const videoUrlRef = useRef<string | null>(null);

  const detectorRef = useRef<BrowserObjectDetector>(new BrowserObjectDetector());
  const trackerRef = useRef<MultiObjectTracker>(new MultiObjectTracker());
  const lanesRefObj = useRef<LaneEstimator>(new LaneEstimator());

  const tracksDataRef = useRef<TrackedObject[]>([]);
  const lanesDataRef = useRef<LaneEstimate>({
    detected: false,
    confidence: 0,
    horizonY: DEFAULT_CALIBRATION.horizonY,
    leftBottomX: 0.16,
    rightBottomX: 0.84,
    vanishX: 0.5,
    laneOffsetM: 0,
    curvature: 0,
  });
  const planDataRef = useRef<ShadowPlanOutput | null>(null);
  const [learn2k19Enabled, setLearn2k19Enabled] = useState(true);
  const learn2k19EnabledRef = useRef(true);
  useEffect(() => {
    learn2k19EnabledRef.current = learn2k19Enabled;
  }, [learn2k19Enabled]);
  const [learnedParams, setLearnedParams] = useState<Learned2k19Params>(() => loadLearned2k19Params());
  const learnedParamsRef = useRef<Learned2k19Params>(learnedParams);
  const lastLearnSaveMsRef = useRef(0);
  const localDetsRef = useRef<RawDetection[]>([]);
  const geminiRef = useRef<GeminiSceneAnalysis | null>(null);
  const detectingRef = useRef(false);
  const lastDetectMsRef = useRef(0);
  const detFpsRef = useRef(0);
  const lastTrackMsRef = useRef(0);
  const lastHudMsRef = useRef(0);
  const lastAiCallMsRef = useRef(0);
  const aiBusyRef = useRef(false);

  const [sourceKind, setSourceKind] = useState<VisionSourceKind>('none');
  const [sourceName, setSourceName] = useState('');
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<VisionViewMode>('split');
  const [twinPreset, setTwinPreset] = useState<TwinCameraPreset>('chase');
  const [profile, setProfile] = useState<FsdProfile>(initialProfile);
  const [detectorSource, setDetectorSource] = useState<DetectorSource>('auto');
  const [autoAiInterval, setAutoAiInterval] = useState<AutoAiIntervalSec>(0);
  const [cal, setCal] = useState<CameraCalibration>(DEFAULT_CALIBRATION);
  const [gpsSamples, setGpsSamples] = useState<GpsSpeedSample[]>([]);
  const [gpsLabel, setGpsLabel] = useState('');
  const [sampleClips, setSampleClips] = useState<SampleClip[]>([]);
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [clipMenuOpen, setClipMenuOpen] = useState(false);
  const [videoUrlInput, setVideoUrlInput] = useState('');
  const [panelOpen, setPanelOpen] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const [geminiState, setGeminiState] = useState<GeminiSceneAnalysis | null>(null);
  const [telemetry, setTelemetry] = useState<ShadowTelemetry>({
    detectorReady: false,
    detectorLoading: false,
    detectorFps: 0,
    trackedCount: 0,
    laneConfidencePct: 0,
    laneCurvature: 0,
    egoSpeedKmh: DEFAULT_CALIBRATION.egoSpeedKmh,
    humanSteeringDeg: null,
    aiLatencyMs: null,
    aiError: null,
    aiLastAtMs: null,
    plan: computeShadowPlan([], lanesDataRef.current, DEFAULT_CALIBRATION, initialProfile, null),
  });

  const calRef = useRef(cal);
  const profileRef = useRef(profile);
  const detSourceRef = useRef(detectorSource);
  const gpsRef = useRef(gpsSamples);
  const autoAiRef = useRef(autoAiInterval);
  useEffect(() => { calRef.current = cal; }, [cal]);
  useEffect(() => { profileRef.current = profile; }, [profile]);
  useEffect(() => { detSourceRef.current = detectorSource; }, [detectorSource]);
  useEffect(() => { gpsRef.current = gpsSamples; }, [gpsSamples]);
  useEffect(() => { autoAiRef.current = autoAiInterval; }, [autoAiInterval]);

  const stopActiveMedia = useCallback(() => {
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.srcObject = null;
      v.removeAttribute('src');
      v.load();
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
    }
    trackerRef.current.reset();
    lanesRefObj.current.reset(calRef.current.horizonY);
    tracksDataRef.current = [];
    localDetsRef.current = [];
    geminiRef.current = null;
    setGeminiState(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, []);

  const ensureDetector = useCallback(() => {
    void detectorRef.current.ensureLoaded().then((ok) => {
      setTelemetry((prev) => ({
        ...prev,
        detectorReady: ok,
        detectorLoading: false,
      }));
    });
    setTelemetry((prev) => ({ ...prev, detectorLoading: detectorRef.current.loading }));
  }, []);

  const loadVideoFile = useCallback(
    (file: File) => {
      setSourceError(null);
      stopActiveMedia();
      const url = URL.createObjectURL(file);
      videoUrlRef.current = url;
      const v = videoRef.current;
      if (!v) return;
      v.src = url;
      v.loop = true;
      v.muted = true;
      v.playsInline = true;
      v.playbackRate = playbackRate;
      setActiveClipId(null);
      setGpsSamples([]);
      setGpsLabel('');
      setSourceKind('video');
      setSourceName(file.name);
      ensureDetector();
      void v.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
    },
    [ensureDetector, playbackRate, stopActiveMedia]
  );

  const loadVideoUrl = useCallback(
    (rawUrl: string) => {
      setSourceError(null);
      let parsed: URL;
      try {
        parsed = new URL(rawUrl.trim());
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new Error('Use an HTTP or HTTPS video URL.');
        }
      } catch (err) {
        setSourceError(err instanceof Error ? err.message : 'Enter a valid video URL.');
        return;
      }

      stopActiveMedia();
      const v = videoRef.current;
      if (!v) return;
      // Cross-origin media must explicitly allow CORS or the browser cannot
      // safely expose frames to the canvas-based research pipeline.
      v.crossOrigin = 'anonymous';
      v.src = parsed.toString();
      v.loop = false;
      v.muted = true;
      v.playsInline = true;
      v.playbackRate = playbackRate;
      setActiveClipId(null);
      setGpsSamples([]);
      setGpsLabel('');
      setSourceKind('video');
      setSourceName(parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname);
      setClipMenuOpen(false);
      ensureDetector();
      void v.play()
        .then(() => setIsPlaying(true))
        .catch(() => {
          setIsPlaying(false);
          setSourceError('Could not play this URL. It must point directly to an MP4/WebM file, allow cross-origin (CORS) playback, and not require a login.');
        });
    },
    [ensureDetector, playbackRate, stopActiveMedia]
  );

  // Load comma.ai clip manifest dynamically so new clips drop in seamlessly
  useEffect(() => {
    let cancelled = false;
    void fetch('/samples/manifest.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { clips?: SampleClip[] } | null) => {
        if (!cancelled && data && Array.isArray(data.clips)) {
          setSampleClips(data.clips);
        }
      })
      .catch(() => {
        // ignore if manifest unavailable
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadLibraryClip = useCallback(
    async (clip: SampleClip) => {
      setSourceError(null);
      setClipMenuOpen(false);
      stopActiveMedia();
      try {
        if (clip.telemetryUrl) {
          const resp = await fetch(clip.telemetryUrl);
          if (!resp.ok) throw new Error(`Failed to load telemetry (${resp.status})`);
          const rawText = await resp.text();
          const samples = parseGpsSpeedFile(rawText);
          setGpsSamples(samples);
          setGpsLabel(
            clip.hasSteering
              ? `${clip.dataset} CAN + steer (${samples.length} pts)`
              : `${clip.dataset} speed log (${samples.length} pts)`
          );
        } else {
          setGpsSamples([]);
          setGpsLabel('');
        }
        setCal((c) => ({
          ...c,
          cameraHeightM: clip.camera.cameraHeightM,
          fovDeg: clip.camera.fovDeg,
          horizonY: clip.camera.horizonY,
        }));
        const v = videoRef.current;
        if (!v) return;
        v.src = clip.videoUrl;
        v.loop = true;
        v.muted = true;
        v.playsInline = true;
        v.playbackRate = playbackRate;
        setActiveClipId(clip.id);
        setSourceKind('video');
        setSourceName(clip.title);
        ensureDetector();
        void v.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
      } catch (err) {
        setSourceKind('none');
        setActiveClipId(null);
        setSourceError(err instanceof Error ? err.message : 'Could not load clip.');
      }
    },
    [ensureDetector, playbackRate, stopActiveMedia]
  );

  const cycleLibraryClip = useCallback(
    (delta: number) => {
      if (sampleClips.length === 0) return;
      const idx = sampleClips.findIndex((c) => c.id === activeClipId);
      const nextIdx = idx < 0 ? 0 : (idx + delta + sampleClips.length) % sampleClips.length;
      void loadLibraryClip(sampleClips[nextIdx]);
    },
    [activeClipId, loadLibraryClip, sampleClips]
  );

  const startLiveCamera = useCallback(async () => {
    setSourceError(null);
    stopActiveMedia();
    if (!navigator.mediaDevices?.getUserMedia) {
      setSourceError('This browser does not support camera capture.');
      return;
    }
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
      streamRef.current = stream;
      const v = videoRef.current;
      if (!v) return;
      v.srcObject = stream;
      v.muted = true;
      v.playsInline = true;
      await v.play();
      setSourceKind('camera');
      setSourceName('Live Camera');
      setIsPlaying(true);
      ensureDetector();
    } catch (err) {
      setSourceKind('none');
      setSourceError(
        err instanceof Error
          ? `Camera access denied or unavailable: ${err.message}`
          : 'Camera access was denied.'
      );
    }
  }, [ensureDetector, stopActiveMedia]);

  const analyzeKeyframe = useCallback(async () => {
    const v = videoRef.current;
    if (!v || v.readyState < 2 || aiBusyRef.current) return;
    aiBusyRef.current = true;
    setAiAnalyzing(true);
    setTelemetry((prev) => ({ ...prev, aiError: null }));
    try {
      const cap = document.createElement('canvas');
      const maxW = 768;
      const scale = Math.min(1, maxW / Math.max(1, v.videoWidth));
      cap.width = Math.max(64, Math.round(v.videoWidth * scale));
      cap.height = Math.max(64, Math.round(v.videoHeight * scale));
      const cctx = cap.getContext('2d');
      if (!cctx) throw new Error('Could not capture video frame.');
      cctx.drawImage(v, 0, 0, cap.width, cap.height);
      const dataUrl = cap.toDataURL('image/jpeg', 0.78);
      const base64 = dataUrl.split(',')[1] || '';

      const activeTelemetry = lookupTelemetry(gpsRef.current, v.currentTime);
      const activeSpeed = activeTelemetry?.speedKmh ?? calRef.current.egoSpeedKmh;

      const resp = await fetch('/api/vision/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64,
          mimeType: 'image/jpeg',
          egoSpeedKmh: Math.round(activeSpeed),
        }),
      });
      const json = (await resp.json()) as {
        analysis?: GeminiSceneAnalysis;
        latencyMs?: number;
        timestampMs?: number;
        error?: string;
      };
      if (!resp.ok || !json.analysis) {
        throw new Error(json.error || `Server error (${resp.status})`);
      }
      geminiRef.current = json.analysis;
      setGeminiState(json.analysis);
      lastAiCallMsRef.current = performance.now();
      setTelemetry((prev) => ({
        ...prev,
        aiLatencyMs: json.latencyMs ?? null,
        aiLastAtMs: json.timestampMs ?? Date.now(),
        aiError: null,
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Vision AI request failed.';
      setTelemetry((prev) => ({ ...prev, aiError: msg }));
    } finally {
      aiBusyRef.current = false;
      setAiAnalyzing(false);
    }
  }, []);

  // Main real-time perception + AR draw loop
  useEffect(() => {
    let rafId = 0;
    const detCanvas = document.createElement('canvas');
    const detCtx = detCanvas.getContext('2d');

    const loop = (now: number) => {
      rafId = requestAnimationFrame(loop);
      const v = videoRef.current;
      if (!v || sourceKind === 'none' || v.readyState < 2 || v.videoWidth <= 0) return;

      const activeTel = sourceKind === 'video' ? lookupTelemetry(gpsRef.current, v.currentTime) : null;
      const activeCal: CameraCalibration = activeTel !== null
        ? { ...calRef.current, egoSpeedKmh: Math.round(activeTel.speedKmh) }
        : calRef.current;

      // Lane estimation every ~90ms
      const lanes = lanesRefObj.current.estimate(v, activeCal);
      // When real CAN steering angle is available, gently fuse steering-implied curvature
      const fusedCurvature =
        activeTel?.steeringDeg !== null && activeTel?.steeringDeg !== undefined
          ? lanes.curvature * 0.6 + (-activeTel.steeringDeg * 0.0022) * 0.4
          : lanes.curvature;
      const fusedLanes = { ...lanes, curvature: Math.max(-0.028, Math.min(0.028, fusedCurvature)) };
      lanesDataRef.current = fusedLanes;

      // Run browser COCO-SSD detector asynchronously at ~6–10 FPS
      const mode = detSourceRef.current;
      if (
        (mode === 'auto' || mode === 'local') &&
        detectorRef.current.ready &&
        !detectingRef.current &&
        now - lastDetectMsRef.current > 110
      ) {
        detectingRef.current = true;
        const startD = now;
        const dw = Math.min(480, v.videoWidth);
        const dh = Math.round((dw / v.videoWidth) * v.videoHeight);
        detCanvas.width = dw;
        detCanvas.height = dh;
        detCtx?.drawImage(v, 0, 0, dw, dh);
        void detectorRef.current
          .detect(detCanvas, dw, dh, 0.34)
          .then((dets) => {
            localDetsRef.current = dets;
            const elapsed = Math.max(16, performance.now() - startD);
            detFpsRef.current = Math.round(1000 / Math.max(elapsed, 110));
          })
          .finally(() => {
            detectingRef.current = false;
            lastDetectMsRef.current = performance.now();
          });
      }

      // Confidence-weighted multi-source fusion; class disagreements are retained for review.
      const gem = geminiRef.current;
      const localInputs = mode === 'gemini' ? [] : localDetsRef.current;
      const hostedInputs: RawDetection[] = gem && (mode === 'gemini' || mode === 'auto')
        ? gem.objects.map((g) => ({
            label: g.label,
            xMin: g.xMin,
            yMin: g.yMin,
            xMax: g.xMax,
            yMax: g.yMax,
            confidence: g.confidence,
            source: 'gemini' as const,
            brakeLights: g.brakeLights,
          }))
        : [];
      const fusion = fuseDetections(localInputs, hostedInputs);
      const fused = fusion.detections;

      const dtSec = lastTrackMsRef.current > 0 ? (now - lastTrackMsRef.current) / 1000 : 0.033;
      lastTrackMsRef.current = now;
      const tracks = trackerRef.current.update(fused, activeCal, v.videoWidth / v.videoHeight, dtSec);
      tracksDataRef.current = tracks;

      // Compute FSD 5.0 Shadow-Mode quintic + IDM plan (with learned 2k19 parameters)
      const plan = computeShadowPlan(
        tracks,
        fusedLanes,
        activeCal,
        profileRef.current,
        gem,
        learnedParamsRef.current,
        fusion.stats.agreementPct
      );
      planDataRef.current = plan;

      // Online imitation learning from 2k19 video
      if (!v.paused && learn2k19EnabledRef.current) {
        const updated = learnFrom2k19Frame(learnedParamsRef.current, {
          clipId: '2k19_video',
          humanSpeedKmh: activeCal.egoSpeedKmh,
          humanSteeringDeg: activeTel?.steeringDeg ?? null,
          plan,
          tracks,
          lanes: fusedLanes,
          dtSec,
        });
        if (updated !== learnedParamsRef.current) {
          learnedParamsRef.current = updated;
          if (now - lastLearnSaveMsRef.current > 500) {
            lastLearnSaveMsRef.current = now;
            saveLearned2k19Params(updated);
            setLearnedParams(updated);
          }
        }
      }

      // Draw AR Overlay canvas when visible
      const ar = arCanvasRef.current;
      if (ar && viewMode !== 'twin') {
        const rect = ar.getBoundingClientRect();
        const targetW = Math.max(320, Math.round(rect.width * Math.min(window.devicePixelRatio || 1, 1.5)));
        const targetH = Math.max(180, Math.round(rect.height * Math.min(window.devicePixelRatio || 1, 1.5)));
        if (ar.width !== targetW || ar.height !== targetH) {
          ar.width = targetW;
          ar.height = targetH;
        }
        const actx = ar.getContext('2d');
        if (actx) {
          drawArOverlay(actx, v, ar.width, ar.height, tracks, fusedLanes, plan, activeCal);
        }
      }

      // Optional Auto AI keyframe analysis
      const intervalSec = autoAiRef.current;
      if (
        intervalSec > 0 &&
        !v.paused &&
        !aiBusyRef.current &&
        now - lastAiCallMsRef.current > intervalSec * 1000
      ) {
        lastAiCallMsRef.current = now;
        void analyzeKeyframe();
      }

      // Throttle React HUD state updates (~6 Hz)
      if (now - lastHudMsRef.current > 160) {
        lastHudMsRef.current = now;
        setCurrentTime(v.currentTime);
        setDuration(Number.isFinite(v.duration) ? v.duration : 0);
        setTelemetry((prev) => ({
          ...prev,
          detectorReady: detectorRef.current.ready,
          detectorLoading: detectorRef.current.loading,
          detectorFps: detFpsRef.current,
          trackedCount: tracks.length,
          laneConfidencePct: Math.round(fusedLanes.confidence * 100),
          laneCurvature: fusedLanes.curvature,
          egoSpeedKmh: activeCal.egoSpeedKmh,
          humanSteeringDeg: activeTel?.steeringDeg ?? null,
          plan,
        }));
      }
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [analyzeKeyframe, sourceKind, viewMode]);

  useEffect(() => {
    return () => {
      stopActiveMedia();
      detectorRef.current.dispose();
    };
  }, [stopActiveMedia]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v || sourceKind !== 'video') return;
    if (v.paused) {
      void v.play().then(() => setIsPlaying(true));
    } else {
      v.pause();
      setIsPlaying(false);
    }
  };

  const handleSpeedChange = (rate: number) => {
    setPlaybackRate(rate);
    if (videoRef.current) videoRef.current.playbackRate = rate;
  };

  const handleGpsUpload = async (file: File) => {
    const text = await file.text();
    const samples = parseGpsSpeedFile(text);
    if (samples.length > 0) {
      setGpsSamples(samples);
      setGpsLabel(`${file.name} (${samples.length} pts)`);
    } else {
      setGpsLabel('Invalid CSV/JSON');
    }
  };

  const formatTime = (s: number) => {
    if (!Number.isFinite(s) || s < 0) return '0:00';
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
  };

  const activePlan = telemetry.plan;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#080c13] text-slate-100"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file && file.type.startsWith('video/')) loadVideoFile(file);
      }}
    >
      {/* Hidden source video element driving both AR overlay and 3D Digital Twin */}
      <video ref={videoRef} className="hidden" playsInline muted />
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) loadVideoFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={gpsInputRef}
        type="file"
        accept=".csv,.json,text/csv,application/json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleGpsUpload(f);
          e.target.value = '';
        }}
      />

      {/* Top Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-white/10 bg-[#0d121c]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2">
            <Eye className="w-4 h-4 text-indigo-300 shrink-0" />
            <span className="font-display text-lg font-bold tracking-wide text-white whitespace-nowrap">
              FSD 5.0 Real-World Vision Lab
            </span>
          </div>
          {sourceName && (
            <span className="hidden sm:inline-block px-2 py-0.5 rounded bg-white/8 text-[11px] font-mono-num text-slate-300 truncate max-w-[190px]">
              {sourceName}
            </span>
          )}
          <span className="text-[10px] font-mono-num text-amber-300/90 hidden lg:inline">
            Shadow-mode visualization only — never controls a real vehicle
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {/* comma.ai Clip Library Picker + Prev/Next */}
          <div className="relative flex items-center rounded-md bg-cyan-500/15 border border-cyan-400/40">
            <button
              type="button"
              disabled={sampleClips.length === 0}
              onClick={() => cycleLibraryClip(-1)}
              className="px-1.5 py-1.5 hover:bg-cyan-500/25 disabled:opacity-40 text-cyan-200 cursor-pointer rounded-l-md"
              title="Previous clip"
              aria-label="Previous clip"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setClipMenuOpen((o) => !o)}
              className="px-2 py-1.5 hover:bg-cyan-500/25 text-cyan-100 text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              title="Browse comma2k19 & comma.ai driving clips"
            >
              <Activity className="w-3.5 h-3.5 text-cyan-300" />
              <span>Clips ({sampleClips.length})</span>
            </button>
            <button
              type="button"
              disabled={sampleClips.length === 0}
              onClick={() => cycleLibraryClip(1)}
              className="px-1.5 py-1.5 hover:bg-cyan-500/25 disabled:opacity-40 text-cyan-200 cursor-pointer rounded-r-md"
              title="Next clip"
              aria-label="Next clip"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>

            {clipMenuOpen && sampleClips.length > 0 && (
              <div className="absolute right-0 top-full mt-1.5 z-50 w-[300px] max-h-[380px] overflow-y-auto rounded-xl border border-white/15 bg-[#0d121c] shadow-2xl p-1.5 flex flex-col gap-1">
                <div className="px-2 py-1 text-[10px] font-mono-num uppercase tracking-wider text-slate-400 flex items-center justify-between">
                  <span>Real Driving Clips ({sampleClips.length})</span>
                  <button
                    type="button"
                    onClick={() => setClipMenuOpen(false)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                    aria-label="Close clips menu"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
                {sampleClips.map((clip, i) => {
                  const active = clip.id === activeClipId;
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() => void loadLibraryClip(clip)}
                      className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                        active
                          ? 'bg-cyan-400/20 border border-cyan-400/50 text-white'
                          : 'hover:bg-white/10 border border-transparent text-slate-200'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold truncate">
                          {i + 1}. {clip.title}
                        </div>
                        <div className="text-[9px] font-mono-num text-slate-400">
                          {clip.dataset} · {clip.durationSec}s · {clip.speedRange}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 px-1.5 py-0.5 rounded text-[8px] font-mono-num font-bold uppercase ${
                          clip.hasSteering
                            ? 'bg-cyan-400/25 text-cyan-200'
                            : 'bg-white/10 text-slate-300'
                        }`}
                      >
                        {clip.tag}
                      </span>
                    </button>
                  );
                })}
                <div className="px-2 pt-2 pb-1 border-t border-white/10 mt-1">
                  <div className="text-[9px] font-mono-num uppercase tracking-wider text-violet-300 mb-1.5">
                    Load a direct video URL
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="url"
                      value={videoUrlInput}
                      onChange={(e) => setVideoUrlInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') loadVideoUrl(videoUrlInput);
                      }}
                      placeholder="https://host.example/clip.mp4"
                      aria-label="Direct video URL"
                      className="min-w-0 flex-1 rounded-md border border-white/10 bg-black/30 px-2 py-1.5 text-[9px] text-white placeholder:text-slate-500 outline-none focus:border-violet-300/50"
                    />
                    <button
                      type="button"
                      onClick={() => loadVideoUrl(videoUrlInput)}
                      disabled={!videoUrlInput.trim()}
                      className="rounded-md bg-violet-400/20 px-2 py-1.5 text-[9px] font-semibold text-violet-100 hover:bg-violet-400/30 disabled:opacity-40"
                    >
                      Load
                    </button>
                  </div>
                  <div className="text-[8px] leading-relaxed text-slate-500 mt-1">
                    Must be a direct MP4/WebM URL with CORS enabled. Dataset webpages and YouTube links are not direct video files.
                  </div>
                  <div className="text-[9px] font-mono-num uppercase tracking-wider text-violet-300 mt-3 mb-1.5">
                    Official research datasets
                  </div>
                  {PROVIDER_DEMOS.map((demo) => (
                    <a
                      key={demo.id}
                      href={demo.url}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => setClipMenuOpen(false)}
                      className="block rounded-lg px-2.5 py-2 hover:bg-violet-400/10 border border-transparent hover:border-violet-300/20"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-semibold text-slate-100">{demo.title}</span>
                        <span className="text-[8px] text-violet-300 shrink-0">{demo.accessLabel} ↗</span>
                      </div>
                      <div className="text-[9px] text-slate-400">{demo.provider}</div>
                      <div className="text-[8px] leading-relaxed text-slate-500 mt-0.5">{demo.description}</div>
                    </a>
                  ))}
                  <div className="mt-1 rounded-md bg-cyan-400/[0.06] px-2 py-1.5 text-[8px] leading-relaxed text-cyan-100/70">
                    If a provider download is a local file, use Upload Video. RealWorldLab will run its existing frame analysis and tracking on that clip.
                  </div>
                </div>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-2.5 py-1.5 rounded-md bg-white/10 hover:bg-white/18 text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5 text-cyan-300" />
            <span>Upload Video</span>
          </button>
          <button
            type="button"
            onClick={() => void startLiveCamera()}
            className={`px-2.5 py-1.5 rounded-md text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer ${
              sourceKind === 'camera'
                ? 'bg-emerald-500/25 border border-emerald-400/50 text-emerald-200'
                : 'bg-white/10 hover:bg-white/18 text-slate-100'
            }`}
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Live Cam</span>
          </button>

          <div className="h-5 w-px bg-white/15 mx-1 hidden sm:block" />

          {/* View Mode Switcher */}
          <div className="flex items-center bg-white/6 border border-white/10 rounded-md p-0.5">
            {([
              { id: 'ar', label: 'AR', icon: Film },
              { id: 'split', label: 'Split', icon: Columns2 },
              { id: 'twin', label: '3D Twin', icon: Activity },
            ] as const).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setViewMode(m.id)}
                className={`px-2 py-1 rounded text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
                  viewMode === m.id ? 'bg-indigo-500 text-white' : 'text-slate-300 hover:text-white'
                }`}
              >
                <m.icon className="w-3 h-3" />
                <span>{m.label}</span>
              </button>
            ))}
          </div>

          {/* Analyze Frame via Server-Side Gemini Vision */}
          <button
            type="button"
            disabled={sourceKind === 'none' || aiAnalyzing}
            onClick={() => void analyzeKeyframe()}
            className="px-2.5 py-1.5 rounded-md bg-indigo-500/25 hover:bg-indigo-500/35 disabled:opacity-40 border border-indigo-400/45 text-indigo-200 text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer"
            title="Analyze current frame for traffic lights, signs, road conditions, and hazards"
          >
            <Sparkles className={`w-3.5 h-3.5 ${aiAnalyzing ? 'animate-spin' : ''}`} />
            <span>{aiAnalyzing ? 'Analyzing…' : 'Analyze Frame'}</span>
          </button>

          <button
            type="button"
            onClick={() => setPanelOpen((v) => !v)}
            className={`px-2 py-1.5 rounded-md text-[11px] font-semibold flex items-center gap-1 cursor-pointer border ${
              panelOpen
                ? 'bg-white/15 border-white/25 text-white'
                : 'bg-white/8 border-white/10 text-slate-300 hover:text-white'
            }`}
            title="Toggle calibration and telemetry panel"
          >
            <Sliders className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => {
              stopActiveMedia();
              onClose();
            }}
            className="px-2.5 py-1.5 rounded-md bg-white/10 hover:bg-red-500/30 text-slate-200 hover:text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            title="Return to CrashLab 3D Sandbox"
          >
            <X className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Exit</span>
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Viewport(s) */}
        <div className="flex-1 flex flex-col min-w-0 relative bg-[#070a10]">
          {sourceKind === 'none' ? (
            <div className={`flex-1 flex flex-col items-center justify-center p-6 text-center transition-colors ${dragOver ? 'bg-indigo-950/35' : ''}`}>
              <div className="max-w-lg rounded-2xl border border-dashed border-white/20 bg-[#0d1320]/90 p-8 flex flex-col items-center gap-4">
                <div className="w-12 h-12 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center">
                  <Film className="w-6 h-6 text-indigo-300" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="font-display text-2xl font-bold text-white">
                    Drop Dashcam Footage or Start Live Camera
                  </h2>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Runs real in-browser object detection, lane tracking, server-side scene understanding
                    for signals &amp; hazards, and FSD 5.0&apos;s quintic planner across both an AR overlay
                    and a synchronized 3D Digital Twin.
                  </p>
                </div>
                {sourceError && (
                  <div className="w-full px-3 py-2 rounded-lg bg-red-500/15 border border-red-400/40 text-xs text-red-200 flex items-center gap-2">
                    <TriangleAlert className="w-4 h-4 shrink-0" />
                    <span>{sourceError}</span>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => sampleClips[0] && void loadLibraryClip(sampleClips[0])}
                    disabled={sampleClips.length === 0}
                    className="px-4 py-2 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 text-slate-950 text-xs font-bold flex items-center gap-2 cursor-pointer"
                  >
                    <Activity className="w-4 h-4" />
                    <span>Play Clip #1 ({sampleClips[0]?.title ?? 'comma2k19'})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-4 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Choose Video (.mp4 / .webm)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void startLiveCamera()}
                    className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    <span>Use Live Camera</span>
                  </button>
                </div>

                {sampleClips.length > 0 && (
                  <div className="w-full pt-3 border-t border-white/10 text-left space-y-2">
                    <div className="text-[10px] font-mono-num uppercase tracking-wider text-slate-400 text-center">
                      Included comma2k19 &amp; comma.ai Library ({sampleClips.length} Clips)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-[210px] overflow-y-auto pr-1">
                      {sampleClips.map((clip, idx) => (
                        <button
                          key={clip.id}
                          type="button"
                          onClick={() => void loadLibraryClip(clip)}
                          className="px-2.5 py-2 rounded-lg bg-white/5 hover:bg-cyan-500/18 border border-white/10 hover:border-cyan-400/45 text-left transition-colors cursor-pointer flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-semibold text-white truncate">
                              {idx + 1}. {clip.title}
                            </div>
                            <div className="text-[9px] font-mono-num text-slate-400">
                              {clip.dataset} · {clip.durationSec}s · {clip.speedRange}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 px-1.5 py-0.5 rounded text-[8px] font-mono-num font-bold uppercase ${
                              clip.hasSteering ? 'bg-cyan-400/25 text-cyan-200' : 'bg-white/10 text-slate-300'
                            }`}
                          >
                            {clip.hasSteering ? 'Steer' : 'Speed'}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <ResearchDatasetPanel />
                <button
                  type="button"
                  onClick={() => gpsInputRef.current?.click()}
                  className="text-[11px] text-slate-400 hover:text-cyan-300 flex items-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>{gpsLabel ? `GPS log loaded: ${gpsLabel}` : 'Optional: import GPS speed log (.csv / .json)'}</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className={`flex-1 grid min-h-0 ${viewMode === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'}`}>
                {/* AR Video Overlay Canvas */}
                {viewMode !== 'twin' && (
                  <div className="relative min-h-[220px] bg-black overflow-hidden border-r border-white/10">
                    <canvas ref={arCanvasRef} className="w-full h-full block object-contain" />
                    {/* Corner HUD badges */}
                    <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap items-center gap-1.5 text-[10px] font-mono-num">
                      <span className="px-2 py-0.5 rounded bg-black/70 border border-white/15 text-indigo-200 font-semibold">
                        AR OVERLAY · {telemetry.detectorLoading ? 'LOADING MODEL…' : telemetry.detectorReady ? `${telemetry.detectorFps} FPS` : 'FALLBACK'}
                      </span>
                      {activePlan.signalPhase !== 'none' && (
                        <span
                          className={`px-2 py-0.5 rounded font-bold uppercase border ${
                            activePlan.signalPhase === 'red'
                              ? 'bg-red-500/25 border-red-400/60 text-red-200'
                              : activePlan.signalPhase === 'amber'
                                ? 'bg-amber-500/25 border-amber-400/60 text-amber-200'
                                : 'bg-emerald-500/25 border-emerald-400/60 text-emerald-200'
                          }`}
                        >
                          Signal: {activePlan.signalPhase}
                        </span>
                      )}
                      {activePlan.cutInRisk && (
                        <span className="px-2 py-0.5 rounded bg-amber-500/30 border border-amber-400 text-amber-100 font-bold">
                          CUT-IN WARN
                        </span>
                      )}
                    </div>
                    <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex items-end justify-between gap-2 text-[11px] font-mono-num">
                      <div className="px-2.5 py-1.5 rounded-lg bg-black/75 border border-white/12 max-w-[75%]">
                        <div className="text-[10px] text-cyan-300 uppercase font-semibold">
                          {activePlan.plannerMode} · Target {activePlan.targetSpeedKmh} km/h
                        </div>
                        <div className="text-slate-200 truncate">{activePlan.decisionReason}</div>
                      </div>
                      <div className="px-2.5 py-1.5 rounded-lg bg-black/75 border border-white/12 flex items-center gap-3">
                        {telemetry.humanSteeringDeg !== null && (
                          <div className="flex items-center gap-1.5">
                            <svg
                              width="28"
                              height="28"
                              viewBox="-16 -16 32 32"
                              style={{ transform: `rotate(${telemetry.humanSteeringDeg * 3.2}deg)` }}
                              aria-label="Real steering wheel angle"
                            >
                              <circle cx="0" cy="0" r="12" fill="none" stroke="#38bdf8" strokeWidth="2.5" />
                              <line x1="-11" y1="0" x2="11" y2="0" stroke="#94a3b8" strokeWidth="2" />
                              <line x1="0" y1="0" x2="0" y2="11" stroke="#94a3b8" strokeWidth="2" />
                              <circle cx="0" cy="-12" r="2" fill="#22d3ee" />
                            </svg>
                            <div className="text-left leading-tight">
                              <div className="text-[11px] font-bold text-cyan-200">
                                {telemetry.humanSteeringDeg > 0 ? '+' : ''}{telemetry.humanSteeringDeg.toFixed(1)}°
                              </div>
                              <div className="text-[8px] text-slate-400">STEER</div>
                            </div>
                          </div>
                        )}
                        <div className="text-right">
                          <div className="text-lg font-bold leading-none text-white">{telemetry.egoSpeedKmh}</div>
                          <div className="text-[9px] text-slate-400">km/h</div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Live 3D Digital Twin Replay */}
                {viewMode !== 'ar' && (
                  <div className="relative min-h-[220px] bg-[#0b0f17] overflow-hidden">
                    <DigitalTwin3D
                      tracksRef={tracksDataRef}
                      lanesRef={lanesDataRef}
                      planRef={planDataRef}
                      cameraPreset={twinPreset}
                      roadCondition={geminiState?.roadCondition}
                    />
                    <div className="absolute top-3 left-3 flex items-center gap-1.5 text-[10px] font-mono-num">
                      <span className="px-2 py-0.5 rounded bg-black/70 border border-white/15 text-cyan-200 font-semibold pointer-events-none">
                        3D DIGITAL TWIN
                      </span>
                      <div className="flex items-center rounded bg-black/70 border border-white/15 p-0.5">
                        {(['chase', 'elevated', 'top', 'side'] as const).map((cp) => (
                          <button
                            key={cp}
                            type="button"
                            onClick={() => setTwinPreset(cp)}
                            className={`px-1.5 py-0.5 rounded capitalize cursor-pointer ${
                              twinPreset === cp ? 'bg-cyan-400 text-slate-950 font-bold' : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {cp}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="pointer-events-none absolute bottom-3 left-3 px-2 py-1 rounded bg-black/65 border border-white/10 text-[10px] font-mono-num text-slate-300">
                      Drag to orbit · {telemetry.trackedCount} actors · Curv {(telemetry.laneCurvature * 1000).toFixed(1)}
                    </div>
                  </div>
                )}
              </div>

              {/* Video Transport Bar (only for uploaded video) */}
              {sourceKind === 'video' && (
                <div className="flex items-center gap-3 px-4 py-2 border-t border-white/10 bg-[#0d121c] text-xs font-mono-num">
                  <button
                    type="button"
                    onClick={togglePlay}
                    className="p-1.5 rounded bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                  >
                    {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  </button>
                  <span className="text-slate-300 w-9 text-right">{formatTime(currentTime)}</span>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0.1, duration)}
                    step={0.05}
                    value={currentTime}
                    onChange={(e) => {
                      const t = Number(e.target.value);
                      if (videoRef.current) videoRef.current.currentTime = t;
                      setCurrentTime(t);
                    }}
                    className="flex-1 accent-indigo-400 cursor-pointer"
                  />
                  <span className="text-slate-400 w-9">{formatTime(duration)}</span>
                  <div className="flex items-center gap-1">
                    {[0.5, 1, 1.5].map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => handleSpeedChange(r)}
                        className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer ${
                          playbackRate === r ? 'bg-indigo-500 text-white font-bold' : 'bg-white/8 text-slate-300 hover:text-white'
                        }`}
                      >
                        {r}x
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Right Telemetry / Calibration / Scene AI Drawer */}
        {panelOpen && (
          <aside className="w-[300px] shrink-0 border-l border-white/10 bg-[#0d121c] overflow-y-auto p-3 flex flex-col gap-3 text-[11px]">
            {/* Shadow Mode Telemetry */}
            <section className="rounded-lg border border-indigo-400/30 bg-indigo-950/20 p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-indigo-200 uppercase tracking-wide text-[10px]">
                  FSD 5.0 Shadow Telemetry
                </span>
                <span className="font-mono-num text-[10px] text-cyan-300">
                  {activePlan.shadowAgreementPct}% match
                </span>
              </div>
              <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 font-mono-num text-[10px] text-slate-300">
                <span>Mode: <strong className="text-white">{activePlan.plannerMode.replace('quintic-', '')}</strong></span>
                <span>IDM: <strong className={activePlan.idmAccelMs2 < -1.2 ? 'text-red-300' : 'text-emerald-300'}>{activePlan.idmAccelMs2.toFixed(2)} m/s²</strong></span>
                <span>Target: <strong className="text-white">{activePlan.targetSpeedKmh} km/h</strong></span>
                <span>Limit: <strong className="text-white">{activePlan.effectiveLimitKmh} km/h</strong></span>
                <span>Lead: <strong className="text-white">{activePlan.leadDistM !== null ? `${activePlan.leadDistM.toFixed(1)}m` : 'clear'}</strong></span>
                <span>TTC: <strong className={activePlan.leadTtcSec !== null && activePlan.leadTtcSec < 2.2 ? 'text-red-300' : 'text-white'}>{activePlan.leadTtcSec !== null ? `${activePlan.leadTtcSec.toFixed(1)}s` : '—'}</strong></span>
                <span>Lanes: <strong className="text-white">{telemetry.laneConfidencePct}% conf</strong></span>
                <span>Perception: <strong className="text-white">{activePlan.perceptionQualityPct}% quality</strong></span>
                <span>Prediction: <strong className="text-white">{activePlan.predictionQualityPct}% quality</strong></span>
                <span>Decision: <strong className="text-cyan-200">{activePlan.decisionQualityPct}% confidence proxy</strong></span>
                <span>Source agreement: <strong className="text-white">{activePlan.sourceAgreementPct}%</strong></span>
                <span>Blocked paths: <strong className="text-amber-200">{activePlan.blockedCandidates}/7</strong></span>
                <span>Action: <strong className="text-cyan-200 capitalize">{activePlan.recommendedAction}</strong></span>
                {telemetry.humanSteeringDeg !== null && (
                  <span className="col-span-2">
                    CAN Steering: <strong className="text-cyan-300">{telemetry.humanSteeringDeg > 0 ? '+' : ''}{telemetry.humanSteeringDeg.toFixed(1)}°</strong>
                  </span>
                )}
              </div>
              {/* 2k19 Video Imitation Learning */}
              <div className="rounded-lg bg-emerald-950/35 border border-emerald-500/25 p-2 space-y-1.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold text-emerald-200 uppercase tracking-wide text-[10px]">
                    2k19 Video Learning
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setLearn2k19Enabled((v) => !v)}
                      className={`px-1.5 py-0.5 rounded text-[9px] font-semibold transition ${
                        learn2k19Enabled
                          ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40'
                          : 'bg-white/5 text-slate-400 border border-white/10'
                      }`}
                    >
                      {learn2k19Enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const fresh = resetLearned2k19Params();
                        learnedParamsRef.current = fresh;
                        setLearnedParams(fresh);
                      }}
                      className="px-1.5 py-0.5 rounded text-[9px] bg-white/5 hover:bg-white/10 text-slate-300 border border-white/10 transition"
                    >
                      Reset
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono-num text-[10px] text-slate-300">
                  <span>Frames: <strong className="text-white">{learnedParams.framesLearned}</strong></span>
                  <span>Headway: <strong className="text-emerald-300">{learnedParams.headwaySec.toFixed(2)}s</strong></span>
                  <span>Speed Err: <strong className="text-white">{learnedParams.avgSpeedErrorKmh.toFixed(1)} km/h</strong></span>
                  <span>Steer Err: <strong className="text-white">{learnedParams.avgSteerErrorDeg.toFixed(2)}°</strong></span>
                  <span>Steer Gain: <strong className="text-cyan-300">{learnedParams.steerGain.toFixed(2)}x</strong></span>
                  <span>Lat-G: <strong className="text-cyan-300">{learnedParams.comfortLatG.toFixed(2)}g</strong></span>
                </div>
                <p className="text-[9px] text-emerald-200/80 truncate" title={learnedParams.lastLesson}>
                  {learnedParams.lastLesson}
                </p>
              </div>
              {/* Driving Style Profile */}
              <div className="flex items-center rounded bg-white/6 p-0.5">
                {(['chill', 'standard', 'hurry'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setProfile(p)}
                    className={`flex-1 py-1 rounded text-[10px] font-semibold capitalize cursor-pointer ${
                      profile === p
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
            </section>

            {/* Hybrid Scene AI Panel */}
            <section className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-white uppercase tracking-wide text-[10px] flex items-center gap-1">
                  <Sparkles className="w-3 h-3 text-indigo-300" />
                  Scene AI Context
                </span>
                <div className="flex items-center gap-1 bg-white/6 rounded p-0.5 text-[9px] font-mono-num">
                  {([0, 4, 8] as const).map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setAutoAiInterval(sec)}
                      className={`px-1.5 py-0.5 rounded cursor-pointer ${
                        autoAiInterval === sec ? 'bg-indigo-500 text-white font-bold' : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {sec === 0 ? 'Off' : `${sec}s`}
                    </button>
                  ))}
                </div>
              </div>

              {telemetry.aiError && (
                <div className="p-2 rounded bg-red-500/15 border border-red-400/40 text-[10px] text-red-200 leading-snug">
                  {telemetry.aiError}
                </div>
              )}

              {geminiState ? (
                <div className="space-y-1.5 text-[10px]">
                  <p className="text-slate-200 leading-snug">{geminiState.sceneSummary}</p>
                  <div className="flex flex-wrap gap-1 font-mono-num">
                    <span className="px-1.5 py-0.5 rounded bg-white/10 text-slate-200">
                      Road: {geminiState.roadCondition}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-white/10 text-slate-200">
                      Lanes: {geminiState.egoLaneIndex + 1}/{geminiState.laneCount}
                    </span>
                    {geminiState.stopSign && (
                      <span className="px-1.5 py-0.5 rounded bg-red-500/25 text-red-200">STOP SIGN</span>
                    )}
                    {geminiState.crosswalk && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/25 text-amber-200">CROSSWALK</span>
                    )}
                    {geminiState.constructionZone && (
                      <span className="px-1.5 py-0.5 rounded bg-orange-500/25 text-orange-200">WORK ZONE</span>
                    )}
                    {geminiState.speedLimitKmh > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-white text-slate-950 font-bold">
                        MAX {geminiState.speedLimitKmh}
                      </span>
                    )}
                  </div>
                  {geminiState.hazards.length > 0 && (
                    <div className="space-y-1 pt-1 border-t border-white/10">
                      {geminiState.hazards.map((h, i) => (
                        <div key={`${h.label}-${i}`} className="flex items-center justify-between text-[10px]">
                          <span className="text-slate-200 truncate">{h.label}</span>
                          <span className={`font-mono-num uppercase ${h.severity === 'high' ? 'text-red-300' : h.severity === 'medium' ? 'text-amber-300' : 'text-slate-400'}`}>
                            {h.location}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {telemetry.aiLatencyMs !== null && (
                    <div className="text-[9px] font-mono-num text-slate-400">
                      Last analysis: {telemetry.aiLatencyMs}ms
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[10px] text-slate-400 leading-snug">
                  Click <strong>Analyze Frame</strong> (or toggle 4s/8s auto mode) to read traffic light phases,
                  stop signs, speed limits, road conditions, and brake lights on top of local tracking.
                </p>
              )}
            </section>

            {/* Camera Calibration & Detector Settings */}
            <section className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white uppercase tracking-wide text-[10px]">
                  Camera Calibration
                </span>
                <button
                  type="button"
                  onClick={() => setCal(DEFAULT_CALIBRATION)}
                  className="text-[9px] text-cyan-300 hover:underline cursor-pointer"
                >
                  Reset
                </button>
              </div>

              <div className="space-y-2 font-mono-num text-[10px]">
                <label className="block space-y-0.5">
                  <div className="flex justify-between text-slate-300">
                    <span>Ego Speed {gpsSamples.length > 0 ? '(GPS)' : '(Manual)'}</span>
                    <span className="text-white">{telemetry.egoSpeedKmh} km/h</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={140}
                    step={2}
                    value={cal.egoSpeedKmh}
                    disabled={gpsSamples.length > 0}
                    onChange={(e) => setCal((c) => ({ ...c, egoSpeedKmh: Number(e.target.value) }))}
                    className="w-full accent-cyan-400 cursor-pointer disabled:opacity-40"
                  />
                </label>

                <label className="block space-y-0.5">
                  <div className="flex justify-between text-slate-300">
                    <span>Mount Height</span>
                    <span className="text-white">{cal.cameraHeightM.toFixed(2)}m</span>
                  </div>
                  <input
                    type="range"
                    min={0.9}
                    max={2.6}
                    step={0.05}
                    value={cal.cameraHeightM}
                    onChange={(e) => setCal((c) => ({ ...c, cameraHeightM: Number(e.target.value) }))}
                    className="w-full accent-indigo-400 cursor-pointer"
                  />
                </label>

                <label className="block space-y-0.5">
                  <div className="flex justify-between text-slate-300">
                    <span>Horizontal FOV</span>
                    <span className="text-white">{cal.fovDeg}°</span>
                  </div>
                  <input
                    type="range"
                    min={48}
                    max={118}
                    step={2}
                    value={cal.fovDeg}
                    onChange={(e) => setCal((c) => ({ ...c, fovDeg: Number(e.target.value) }))}
                    className="w-full accent-indigo-400 cursor-pointer"
                  />
                </label>

                <label className="block space-y-0.5">
                  <div className="flex justify-between text-slate-300">
                    <span>Horizon Line</span>
                    <span className="text-white">{Math.round(cal.horizonY * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.28}
                    max={0.64}
                    step={0.01}
                    value={cal.horizonY}
                    onChange={(e) => setCal((c) => ({ ...c, horizonY: Number(e.target.value) }))}
                    className="w-full accent-indigo-400 cursor-pointer"
                  />
                </label>
              </div>

              <div className="space-y-1.5 pt-1 border-t border-white/10">
                <div className="text-[10px] text-slate-400">Object Detection Source</div>
                <div className="flex items-center bg-white/6 rounded p-0.5 text-[10px] font-semibold">
                  {([
                    { id: 'auto', label: 'Hybrid' },
                    { id: 'local', label: 'Local' },
                    { id: 'gemini', label: 'AI Boxes' },
                  ] as const).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setDetectorSource(d.id)}
                      className={`flex-1 py-1 rounded cursor-pointer ${
                        detectorSource === d.id ? 'bg-indigo-500 text-white' : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => gpsInputRef.current?.click()}
                  className="w-full py-1.5 rounded bg-white/8 hover:bg-white/15 text-[10px] text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-cyan-300" />
                  <span className="truncate">{gpsLabel || 'Import GPS Speed CSV/JSON'}</span>
                </button>
              </div>
            </section>
          </aside>
        )}
      </div>
    </div>
  );
}
