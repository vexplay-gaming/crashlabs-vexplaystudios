import { RawDetection, VisionObjectClass } from './types';

type CocoModel = {
  detect: (
    img: HTMLVideoElement | HTMLCanvasElement | ImageData,
    maxNumBoxes?: number,
    minScore?: number
  ) => Promise<Array<{ bbox: [number, number, number, number]; class: string; score: number }>>;
};

type CocoSsdGlobal = { load(options?: { base?: string }): Promise<CocoModel> };
type TensorFlowGlobal = { ready(): Promise<void> };

const LABEL_MAP: Record<string, VisionObjectClass | undefined> = {
  car: 'car', truck: 'truck', bus: 'bus', motorcycle: 'motorcycle',
  bicycle: 'bicycle', person: 'person', 'traffic light': 'traffic_light',
  'stop sign': 'stop_sign',
};

const TFJS_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js';
const COCO_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js';
let scriptsReady: Promise<void> | null = null;

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[data-crashlab-src="${src}"]`);
    if (existing?.dataset.loaded === 'true') return resolve();
    const script = existing ?? document.createElement('script');
    const done = () => { script.dataset.loaded = 'true'; resolve(); };
    script.addEventListener('load', done, { once: true });
    script.addEventListener('error', () => reject(new Error(`Unable to load ML runtime: ${src}`)), { once: true });
    if (!existing) {
      script.src = src;
      script.async = true;
      script.dataset.crashlabSrc = src;
      document.head.appendChild(script);
    }
  });
}

async function loadCocoGlobals(): Promise<{ tf: TensorFlowGlobal; coco: CocoSsdGlobal }> {
  if (!scriptsReady) {
    scriptsReady = (async () => {
      await loadScript(TFJS_URL);
      await loadScript(COCO_URL);
    })().catch((error) => { scriptsReady = null; throw error; });
  }
  await scriptsReady;
  const globals = globalThis as typeof globalThis & { tf?: TensorFlowGlobal; cocoSsd?: CocoSsdGlobal };
  if (!globals.tf || !globals.cocoSsd) throw new Error('The hosted object-detection runtime did not initialize.');
  return { tf: globals.tf, coco: globals.cocoSsd };
}

export class BrowserObjectDetector {
  private model: CocoModel | null = null;
  private loadingPromise: Promise<boolean> | null = null;
  public ready = false;
  public loading = false;
  public error: string | null = null;

  public async ensureLoaded(): Promise<boolean> {
    if (this.ready && this.model) return true;
    if (this.loadingPromise) return this.loadingPromise;
    this.loading = true;
    this.error = null;
    this.loadingPromise = (async () => {
      try {
        const { tf, coco } = await loadCocoGlobals();
        await tf.ready();
        this.model = await coco.load({ base: 'lite_mobilenet_v2' });
        this.ready = true;
        this.loading = false;
        return true;
      } catch (err) {
        this.error = err instanceof Error ? err.message : 'Failed to load local object detector';
        this.loading = false;
        this.loadingPromise = null;
        return false;
      }
    })();
    return this.loadingPromise;
  }

  public async detect(source: HTMLVideoElement | HTMLCanvasElement, width: number, height: number, minScore = 0.34): Promise<RawDetection[]> {
    if (!this.model || !this.ready || width <= 0 || height <= 0) return [];
    const preds = await this.model.detect(source, 16, minScore);
    const out: RawDetection[] = [];
    for (const p of preds) {
      const mapped = LABEL_MAP[p.class];
      if (!mapped) continue;
      const [bx, by, bw, bh] = p.bbox;
      const xMin = Math.max(0, Math.min(1, bx / width));
      const yMin = Math.max(0, Math.min(1, by / height));
      const xMax = Math.max(0, Math.min(1, (bx + bw) / width));
      const yMax = Math.max(0, Math.min(1, (by + bh) / height));
      if (xMax - xMin < 0.015 || yMax - yMin < 0.015) continue;
      out.push({ label: mapped, xMin, yMin, xMax, yMax, confidence: p.score, source: 'local' });
    }
    return out;
  }

  public dispose(): void {
    this.model = null;
    this.ready = false;
    this.loading = false;
    this.loadingPromise = null;
  }
}
