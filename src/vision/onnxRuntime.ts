/**
 * Optional ONNX Runtime Web adapter for research-only browser inference.
 * Runtime code is loaded from a pinned CDN URL so its WASM binaries are not
 * included in the app's production publishing bundle.
 */
export interface OnnxRuntimeOptions {
  executionProviders?: Array<'webgpu' | 'wasm'>;
  wasmPaths?: string;
}
export interface OnnxTensorLike { data: Float32Array | Int32Array | Uint8Array; dims: readonly number[]; type: string; }
export interface OnnxSessionLike {
  inputNames: string[];
  outputNames: string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OnnxTensorLike>>;
  release(): Promise<void>;
}
type OnnxModule = {
  InferenceSession: { create(model: string | ArrayBuffer, options?: Record<string, unknown>): Promise<OnnxSessionLike> };
  env: { wasm: { numThreads: number; wasmPaths?: string } };
};

const ORT_VERSION = '1.23.0';
const ORT_MODULE_URL = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/ort.min.mjs`;
const ORT_WASM_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
let runtimePromise: Promise<OnnxModule> | null = null;

async function getRuntime(): Promise<OnnxModule> {
  if (!runtimePromise) {
    runtimePromise = import(/* @vite-ignore */ ORT_MODULE_URL) as Promise<OnnxModule>;
    runtimePromise.catch(() => { runtimePromise = null; });
  }
  const runtime = await runtimePromise;
  runtime.env.wasm.numThreads = 1;
  runtime.env.wasm.wasmPaths = ORT_WASM_BASE;
  return runtime;
}

export class BrowserOnnxModel {
  private session: OnnxSessionLike | null = null;
  private loading: Promise<boolean> | null = null;
  public error: string | null = null;
  public get ready(): boolean { return this.session !== null; }
  public get inputNames(): string[] { return this.session ? [...this.session.inputNames] : []; }
  public get outputNames(): string[] { return this.session ? [...this.session.outputNames] : []; }

  public async load(model: string | ArrayBuffer, options: OnnxRuntimeOptions = {}): Promise<boolean> {
    if (this.session) return true;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const ort = await getRuntime();
        if (options.wasmPaths) ort.env.wasm.wasmPaths = options.wasmPaths;
        this.session = await ort.InferenceSession.create(model, {
          executionProviders: options.executionProviders ?? ['wasm'],
          graphOptimizationLevel: 'all',
        });
        this.error = null;
        return true;
      } catch (error) {
        this.error = error instanceof Error ? error.message : 'Unable to load ONNX model';
        return false;
      } finally { this.loading = null; }
    })();
    return this.loading;
  }

  public async run(feeds: Record<string, unknown>): Promise<Record<string, OnnxTensorLike>> {
    if (!this.session) throw new Error('Load an ONNX model before running inference.');
    return this.session.run(feeds);
  }
  public async dispose(): Promise<void> {
    const current = this.session;
    this.session = null;
    if (current) await current.release();
  }
}
