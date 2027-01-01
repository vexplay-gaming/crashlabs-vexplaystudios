import { RawDetection, VisionObjectClass } from './types';

type CocoModel = {
  detect: (
    img: HTMLVideoElement | HTMLCanvasElement | ImageData,
    maxNumBoxes?: number,
    minScore?: number
  ) => Promise<Array<{ bbox: [number, number, number, number]; class: string; score: number }>>;
};

const LABEL_MAP: Record<string, VisionObjectClass | undefined> = {
  car: 'car',
  truck: 'truck',
  bus: 'bus',
  motorcycle: 'motorcycle',
  bicycle: 'bicycle',
  person: 'person',
  'traffic light': 'traffic_light',
  'stop sign': 'stop_sign',
};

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
        const tf = await import('@tensorflow/tfjs');
        await tf.ready();
        const cocoSsd = await import('@tensorflow-models/coco-ssd');
        this.model = (await cocoSsd.load({ base: 'lite_mobilenet_v2' })) as CocoModel;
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

  public async detect(
    source: HTMLVideoElement | HTMLCanvasElement,
    width: number,
    height: number,
    minScore = 0.34
  ): Promise<RawDetection[]> {
    if (!this.model || !this.ready || width <= 0 || height <= 0) return [];
    const preds = await this.model.detect(source, 16, minScore);
    const out: RawDetection[] = [];
    for (let i = 0; i < preds.length; i++) {
      const p = preds[i];
      const mapped = LABEL_MAP[p.class];
      if (!mapped) continue;
      const [bx, by, bw, bh] = p.bbox;
      const xMin = Math.max(0, Math.min(1, bx / width));
      const yMin = Math.max(0, Math.min(1, by / height));
      const xMax = Math.max(0, Math.min(1, (bx + bw) / width));
      const yMax = Math.max(0, Math.min(1, (by + bh) / height));
      if (xMax - xMin < 0.015 || yMax - yMin < 0.015) continue;
      out.push({
        label: mapped,
        xMin,
        yMin,
        xMax,
        yMax,
        confidence: p.score,
        source: 'local',
      });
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
