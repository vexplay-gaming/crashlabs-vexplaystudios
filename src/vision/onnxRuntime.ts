/**
 * Optional ONNX Runtime Web adapter for research-only browser inference.
 * Models are supplied by the user or hosted by their own project; no model is
 * downloaded automatically and no model output is connected to vehicle controls.
 */
export interface OnnxRuntimeOptions {
  executionProviders?: Array<'webgpu' | 'wasm'>;
  wasmPaths?: string;
}

export interface OnnxTensorLike {
  data: Float32Array | Int32Array | Uint8Array;
  dims: readonly number[];
  type: string;
}

export interface OnnxSessionLike {
  inputNames: string[];
  outputNames: string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OnnxTensorLike>>;
  release(): Promise<void>;
}

type OnnxModule = {
  InferenceSession: {
    create(model: string | ArrayBuffer, options?: Record<string, unknown>): Promise<OnnxSessionLike>;
  };
  env: { wasm: { numThreads: number; wasmPaths?: string } };
};

export class BrowserOnnxModel {
  private session: OnnxSessionLike | null = null;
  private loading: Promise<boolean> | null = null;
  public error: string | null = null;

  public get ready(): boolean {
    return this.session !== null;
  }

  public get inputNames(): string[] {
    return this.session ? [...this.session.inputNames] : [];
  }

  public get outputNames(): string[] {
    return this.session ? [...this.session.outputNames] : [];
  }

  public async load(model: string | ArrayBuffer, options: OnnxRuntimeOptions = {}): Promise<boolean> {
    if (this.session) return true;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const ort = await import('onnxruntime-web') as unknown as OnnxModule;
        ort.env.wasm.numThreads = 1;
        if (options.wasmPaths) ort.env.wasm.wasmPaths = options.wasmPaths;
        const providers = options.executionProviders ?? ['wasm'];
        this.session = await ort.InferenceSession.create(model, {
          executionProviders: providers,
          graphOptimizationLevel: 'all',
        });
        this.error = null;
        return true;
      } catch (error) {
        this.error = error instanceof Error ? error.message : 'Unable to load ONNX model';
        return false;
      } finally {
        this.loading = null;
      }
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
