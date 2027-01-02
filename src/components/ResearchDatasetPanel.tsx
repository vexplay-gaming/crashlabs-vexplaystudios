import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, BrainCircuit, CheckCircle2, Database, ExternalLink, FileUp, Layers3, ScanEye, Target, TriangleAlert, Waypoints, Cpu } from 'lucide-react';
import { RESEARCH_DATASETS } from '../vision/datasetRegistry';
import { BrowserOnnxModel } from '../vision/onnxRuntime';
import { normalizeAutowareExport } from '../vision/autowareAdapter';

type Tab = 'overview' | 'perception' | 'prediction' | 'planning';
type Box = { label?: string; class?: string; xMin?: number; yMin?: number; xMax?: number; yMax?: number; bbox?: number[]; confidence?: number };
type Point = { x?: number; y?: number; xM?: number; zM?: number; timeSec?: number };
type EvaluationBundle = {
  dataset?: string;
  split?: string;
  groundTruth?: { objects?: Box[]; trajectories?: Point[][]; lanes?: unknown[] };
  predictions?: { objects?: Box[]; trajectories?: Point[][]; lanes?: unknown[] };
  metadata?: Record<string, unknown>;
};

const asBox = (box: Box) => {
  if (Array.isArray(box.bbox) && box.bbox.length >= 4) return box.bbox.slice(0, 4).map(Number);
  return [box.xMin, box.yMin, box.xMax, box.yMax].map((v) => Number(v ?? 0));
};
const iou = (a: Box, b: Box) => {
  const [ax1, ay1, ax2, ay2] = asBox(a);
  const [bx1, by1, bx2, by2] = asBox(b);
  const iw = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const ih = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const intersection = iw * ih;
  const areaA = Math.max(0, ax2 - ax1) * Math.max(0, ay2 - ay1);
  const areaB = Math.max(0, bx2 - bx1) * Math.max(0, by2 - by1);
  return intersection / Math.max(1e-9, areaA + areaB - intersection);
};
const labelOf = (box: Box) => String(box.label ?? box.class ?? 'unknown').toLowerCase();

function evaluate(bundle: EvaluationBundle) {
  const truth = bundle.groundTruth?.objects ?? [];
  const predicted = bundle.predictions?.objects ?? [];
  const used = new Set<number>();
  let tp = 0;
  for (const item of predicted) {
    let best = -1;
    let bestIou = 0.5;
    truth.forEach((candidate, index) => {
      if (used.has(index) || labelOf(candidate) !== labelOf(item)) return;
      const score = iou(candidate, item);
      if (score >= bestIou) { best = index; bestIou = score; }
    });
    if (best >= 0) { used.add(best); tp += 1; }
  }
  const fp = predicted.length - tp;
  const fn = truth.length - tp;
  const precision = tp + fp ? tp / (tp + fp) : 0;
  const recall = tp + fn ? tp / (tp + fn) : 0;
  const f1 = precision + recall ? 2 * precision * recall / (precision + recall) : 0;

  const gtTraj = bundle.groundTruth?.trajectories?.[0] ?? [];
  const predTraj = bundle.predictions?.trajectories?.[0] ?? [];
  const n = Math.min(gtTraj.length, predTraj.length);
  let squared = 0;
  for (let i = 0; i < n; i += 1) {
    const gx = Number(gtTraj[i].xM ?? gtTraj[i].x ?? 0);
    const gz = Number(gtTraj[i].zM ?? gtTraj[i].y ?? 0);
    const px = Number(predTraj[i].xM ?? predTraj[i].x ?? 0);
    const pz = Number(predTraj[i].zM ?? predTraj[i].y ?? 0);
    squared += (gx - px) ** 2 + (gz - pz) ** 2;
  }
  return { tp, fp, fn, precision, recall, f1, trajectoryRmse: n ? Math.sqrt(squared / n) : null, trajectoryPoints: n };
}

const pct = (value: number) => (value * 100).toFixed(1) + '%';
const Metric = ({ label, value, detail }: { label: string; value: string; detail: string }) => (
  <div className="rounded-lg border border-white/10 bg-black/20 p-3">
    <div className="text-[9px] uppercase tracking-wider text-slate-500">{label}</div>
    <div className="mt-1 text-xl font-semibold text-white font-mono-num">{value}</div>
    <div className="mt-1 text-[9px] text-slate-500">{detail}</div>
  </div>
);

type BackgroundCheckpoint = { trainedAt?: string; sampleCount?: number; accuracy?: number; modelType?: string; vehicleControl?: boolean; };

export function ResearchDatasetPanel() {
  const [tab, setTab] = useState<Tab>('overview');
  const [bundle, setBundle] = useState<EvaluationBundle | null>(null);
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState('');
  const [modelStatus, setModelStatus] = useState('No ONNX model loaded');
  const [modelDetails, setModelDetails] = useState<string[]>([]);
  const [loadingModel, setLoadingModel] = useState(false);
  const [backgroundCheckpoint, setBackgroundCheckpoint] = useState<BackgroundCheckpoint | null>(null);
  const [backgroundStatus, setBackgroundStatus] = useState('Checking for a background-trained checkpoint…');
  useEffect(() => {
    let cancelled = false;
    fetch('/training/latest-model.json', { cache: 'no-store' })
      .then(async (response) => { if (!response.ok) throw new Error('No checkpoint has been published yet.'); return response.json() as Promise<BackgroundCheckpoint>; })
      .then((checkpoint) => {
        if (cancelled) return;
        if (checkpoint.modelType !== 'decision-tree-scene-research' || checkpoint.vehicleControl !== false) throw new Error('Checkpoint format or safety metadata is not recognized.');
        setBackgroundCheckpoint(checkpoint);
        setBackgroundStatus('Latest background checkpoint loaded.');
      })
      .catch((error) => { if (!cancelled) setBackgroundStatus(error instanceof Error ? error.message : 'Checkpoint unavailable.'); });
    return () => { cancelled = true; };
  }, []);
  const fileRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<BrowserOnnxModel | null>(null);
  const metrics = useMemo(() => bundle ? evaluate(bundle) : null, [bundle]);

  const loadEvaluation = async (file?: File) => {
    if (!file) return;
    setError('');
    try {
      const raw = JSON.parse(await file.text()) as Record<string, unknown>;
      const parsed = raw && typeof raw === 'object' && raw.topics
        ? normalizeAutowareExport(raw) as unknown as EvaluationBundle
        : raw as unknown as EvaluationBundle;
      if (!parsed || typeof parsed !== 'object' || !parsed.groundTruth || !parsed.predictions) {
        throw new Error('Expected groundTruth and predictions objects in the JSON file.');
      }
      setBundle(parsed);
      setFileName(file.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read evaluation bundle.');
      setBundle(null);
    }
  };

  const loadModel = async (file?: File) => {
    if (!file) return;
    setLoadingModel(true);
    setModelStatus('Loading model in browser…');
    setModelDetails([]);
    try {
      const runtime = new BrowserOnnxModel();
      const ok = await runtime.load(await file.arrayBuffer(), { executionProviders: ['webgpu', 'wasm'] });
      if (!ok) throw new Error(runtime.error ?? 'Model load failed');
      modelRef.current = runtime;
      setModelStatus('Model session ready · inference contract detected');
      setModelDetails([
        'Inputs: ' + runtime.inputNames.join(', '),
        'Outputs: ' + runtime.outputNames.join(', '),
        'Configure model-specific preprocessing before inference.',
      ]);
    } catch (err) {
      setModelStatus('Model could not be loaded');
      setModelDetails([err instanceof Error ? err.message : 'Unknown ONNX error']);
    } finally {
      setLoadingModel(false);
    }
  };

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: 'overview', label: 'Overview', icon: <BarChart3 className="w-3.5 h-3.5" /> },
    { id: 'perception', label: 'Perception', icon: <ScanEye className="w-3.5 h-3.5" /> },
    { id: 'prediction', label: 'Prediction', icon: <Waypoints className="w-3.5 h-3.5" /> },
    { id: 'planning', label: 'Planning', icon: <Target className="w-3.5 h-3.5" /> },
  ];

  return (
    <section className="w-full rounded-xl border border-indigo-400/20 bg-indigo-500/[0.06] p-3 text-left space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[10px] uppercase tracking-[0.18em] text-indigo-300 font-mono-num">FSD 6 · research mode</div>
          <h3 className="text-sm font-semibold text-white">Multi-dataset evaluation & model bench</h3>
          <p className="text-[9px] text-slate-400 mt-1">Offline research dashboard · no real-vehicle control</p>
        </div>
        <div className="flex items-center gap-1.5 rounded-lg border border-emerald-400/20 bg-emerald-400/[0.06] px-2 py-1.5 text-[9px] text-emerald-200">
          <CheckCircle2 className="w-3.5 h-3.5" /> Simulation isolated
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <Metric label="Dataset" value={bundle?.dataset ?? '—'} detail={bundle ? (bundle.split ?? 'Imported bundle') : 'No evaluation loaded'} />
        <Metric label="Ground truth" value={String(bundle?.groundTruth?.objects?.length ?? 0)} detail="Annotated objects" />
        <Metric label="Predictions" value={String(bundle?.predictions?.objects?.length ?? 0)} detail="Model detections" />
        <Metric label="Trajectory pairs" value={String(metrics?.trajectoryPoints ?? 0)} detail="Aligned points" />
      </div>

      <div className="flex flex-wrap gap-1 border-b border-white/10 pb-2">
        {tabs.map((item) => (
          <button key={item.id} type="button" onClick={() => setTab(item.id)} className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[10px] font-semibold transition-colors ${tab === item.id ? 'bg-indigo-400/20 text-indigo-100 border border-indigo-300/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}>
            {item.icon}{item.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="space-y-3">
          <div className="rounded-lg border border-cyan-300/20 bg-cyan-400/[0.04] p-3">
            <div className="text-[10px] font-semibold text-cyan-100">Background research trainer · runs while the website is closed</div>
            <div className="mt-1 text-[9px] text-slate-400">{backgroundStatus}</div>
            {backgroundCheckpoint && <div className="mt-2 grid grid-cols-3 gap-2 text-[9px]">
              <div><div className="text-slate-500">Samples</div><div className="text-white">{backgroundCheckpoint.sampleCount ?? 0}</div></div>
              <div><div className="text-slate-500">Held-out accuracy</div><div className="text-white">{typeof backgroundCheckpoint.accuracy === 'number' ? (backgroundCheckpoint.accuracy * 100).toFixed(1) + '%' : 'N/A'}</div></div>
              <div><div className="text-slate-500">Trained</div><div className="text-white">{backgroundCheckpoint.trainedAt ? new Date(backgroundCheckpoint.trainedAt).toLocaleDateString() : 'Unknown'}</div></div>
            </div>}
            <p className="mt-2 text-[8px] text-slate-500">Offline research classifier only. Training starts after permitted labelled feature rows are added.</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <div className="flex items-center gap-2 text-[10px] font-semibold text-white"><FileUp className="w-3.5 h-3.5 text-cyan-300" /> Import evaluation / Autoware export</div>
              <p className="mt-1 text-[9px] text-slate-400">Load a benchmark bundle or an Autoware ROS 2 topic JSON export. Trajectories are normalized for offline inspection.</p>
              <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" onChange={(e) => void loadEvaluation(e.target.files?.[0])} />
              <button type="button" onClick={() => fileRef.current?.click()} className="mt-2 rounded-md bg-cyan-400/15 border border-cyan-300/25 px-2.5 py-1.5 text-[9px] font-semibold text-cyan-200 hover:bg-cyan-400/25">Choose evaluation JSON</button>
              {fileName && <div className="mt-2 text-[9px] text-emerald-300">{fileName} loaded</div>}
              {error && <div className="mt-2 text-[9px] text-rose-300">{error}</div>}
            </div>
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <div className="flex items-center gap-2 text-[10px] font-semibold text-white"><BrainCircuit className="w-3.5 h-3.5 text-violet-300" /> Browser ONNX model bench</div>
              <p className="mt-1 text-[9px] text-slate-400">Load a local ONNX model into a browser session. Model-specific preprocessing is required before inference.</p>
              <input type="file" accept=".onnx,application/octet-stream" className="hidden" id="crashlabs-onnx-model" onChange={(e) => void loadModel(e.target.files?.[0])} />
              <label htmlFor="crashlabs-onnx-model" className={`mt-2 inline-flex cursor-pointer rounded-md border px-2.5 py-1.5 text-[9px] font-semibold ${loadingModel ? 'border-white/10 text-slate-500' : 'border-violet-300/25 bg-violet-400/15 text-violet-200 hover:bg-violet-400/25'}`}>{loadingModel ? 'Loading…' : 'Load local .onnx model'}</label>
              <div className="mt-2 text-[9px] text-slate-300">{modelStatus}</div>
              {modelDetails.map((detail, i) => <div key={i} className="mt-1 break-all text-[8px] text-slate-500">{detail}</div>)}
            </div>
          </div>
          {metrics && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <Metric label="Precision" value={pct(metrics.precision)} detail={`${metrics.tp} true positives`} />
              <Metric label="Recall" value={pct(metrics.recall)} detail={`${metrics.fn} missed objects`} />
              <Metric label="F1 score" value={pct(metrics.f1)} detail={`${metrics.fp} false positives`} />
              <Metric label="Trajectory RMSE" value={metrics.trajectoryRmse === null ? 'N/A' : metrics.trajectoryRmse.toFixed(3) + ' m'} detail="First trajectory pair" />
            </div>
          )}
          {!bundle && <div className="rounded-lg border border-dashed border-white/15 p-4 text-center text-[10px] text-slate-500">Import an evaluation bundle to calculate benchmark metrics. No sample scores are fabricated.</div>}
        </div>
      )}

      {tab === 'perception' && (
        <div className="space-y-2">
          <div className="grid grid-cols-3 gap-2">
            <Metric label="True positives" value={String(metrics?.tp ?? '—')} detail="IoU ≥ 0.50, same class" />
            <Metric label="False positives" value={String(metrics?.fp ?? '—')} detail="Unmatched predictions" />
            <Metric label="False negatives" value={String(metrics?.fn ?? '—')} detail="Missed annotations" />
          </div>
          <p className="text-[9px] text-slate-400">Object matching uses class labels and 2D bounding-box intersection-over-union. Coordinates must use the same normalized or pixel coordinate space in both arrays.</p>
          <div className="rounded-lg border border-white/10 bg-black/20 p-3 text-[9px] text-slate-400">Expected fields: <code className="text-cyan-200">groundTruth.objects[]</code> and <code className="text-cyan-200">predictions.objects[]</code>. Each object needs a label and either bbox [x1,y1,x2,y2] or xMin/yMin/xMax/yMax.</div>
        </div>
      )}

      {tab === 'prediction' && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <Metric label="Aligned trajectory points" value={String(metrics?.trajectoryPoints ?? '—')} detail="Compared in order" />
            <Metric label="Trajectory RMSE" value={metrics?.trajectoryRmse === null || !metrics ? '—' : metrics.trajectoryRmse.toFixed(3) + ' m'} detail="2D point error" />
          </div>
          <p className="text-[9px] text-slate-400">Prediction metrics are calculated only when the bundle supplies paired ground-truth and predicted trajectories. Point fields may use xM/zM or x/y.</p>
        </div>
      )}

      {tab === 'planning' && (
        <div className="space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <Metric label="Ground-truth plans" value={String(bundle?.groundTruth?.trajectories?.length ?? 0)} detail="Imported trajectories" />
            <Metric label="Predicted plans" value={String(bundle?.predictions?.trajectories?.length ?? 0)} detail="Model trajectories" />
            <Metric label="Planning evaluation" value={metrics?.trajectoryRmse === null || !metrics ? 'Pending' : 'Computed'} detail="Trajectory error only" />
          </div>
          <div className="rounded-lg border border-amber-300/15 bg-amber-400/[0.05] p-3 text-[9px] leading-relaxed text-amber-100/80"><TriangleAlert className="inline w-3.5 h-3.5 mr-1" /> This dashboard reports offline benchmark statistics. It does not certify a planner, assess real-world safety, or issue vehicle commands.</div>
        </div>
      )}

      <div className="border-t border-white/10 pt-3 space-y-2">
        <div className="flex items-center gap-2 text-[10px] font-semibold text-slate-200"><Database className="w-3.5 h-3.5 text-indigo-300" /> Dataset sources</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {RESEARCH_DATASETS.map((dataset) => (
            <article key={dataset.id} className="rounded-lg border border-white/10 bg-black/20 p-2.5">
              <div className="flex items-center justify-between gap-2"><span className="text-[10px] font-semibold text-slate-100">{dataset.name}</span><span className="text-[8px] text-slate-500">{dataset.provider}</span></div>
              <p className="mt-1 text-[9px] leading-relaxed text-slate-400">{dataset.description}</p>
              <div className="mt-2 flex flex-wrap gap-1">{dataset.capabilities.slice(0, 4).map((cap) => <span key={cap} className="rounded bg-white/5 px-1.5 py-0.5 text-[8px] text-slate-300">{cap}</span>)}</div>
              <a href={dataset.accessUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-[9px] font-semibold text-cyan-300 hover:text-cyan-200">Official dataset <ExternalLink className="w-3 h-3" /></a>
            </article>
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <a href="https://github.com/commaai/openpilot" target="_blank" rel="noreferrer" className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5"><div className="flex items-center gap-2 text-[10px] font-semibold text-white"><Layers3 className="w-3.5 h-3.5 text-cyan-300" /> openpilot architecture</div><p className="mt-1 text-[9px] text-slate-400">Reference for modular services and planning concepts.</p></a>
          <a href="https://github.com/autowarefoundation/autoware" target="_blank" rel="noreferrer" className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5"><div className="flex items-center gap-2 text-[10px] font-semibold text-white"><Layers3 className="w-3.5 h-3.5 text-violet-300" /> Autoware architecture</div><p className="mt-1 text-[9px] text-slate-400">Reference for perception, occupancy and behavior planning.</p></a>
        </div>
        <div className="flex items-start gap-2 rounded-lg bg-amber-400/[0.07] border border-amber-300/15 p-2"><Cpu className="w-3.5 h-3.5 mt-0.5 text-amber-300 shrink-0" /><p className="text-[9px] leading-relaxed text-amber-100/80">ONNX Runtime Web creates a browser session. Inference requires a model-specific tensor preprocessor and output decoder; the loaded model is not connected to vehicle controls.</p></div>
      </div>
    </section>
  );
}
