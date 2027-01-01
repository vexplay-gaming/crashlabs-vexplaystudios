import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_LEN = 6 * 1024 * 1024; // ~4.5 MB image binary

const SCENE_SCHEMA = {
  type: 'object',
  properties: {
    trafficLight: {
      type: 'string',
      enum: ['none', 'red', 'amber', 'green'],
      description: 'Active signal phase governing the ego lane ahead, or none if no traffic light applies.',
    },
    stopSign: {
      type: 'boolean',
      description: 'True if a stop sign governing the ego lane is visible ahead.',
    },
    crosswalk: {
      type: 'boolean',
      description: 'True if a pedestrian crosswalk is visible ahead.',
    },
    constructionZone: {
      type: 'boolean',
      description: 'True if cones, barricades, work signs, or roadwork affect the road ahead.',
    },
    roadCondition: {
      type: 'string',
      enum: ['dry', 'wet', 'snow_ice', 'night', 'fog', 'unknown'],
      description: 'Observed road surface or visibility condition.',
    },
    speedLimitKmh: {
      type: 'number',
      description: 'Posted speed limit converted to km/h if clearly visible, otherwise 0.',
    },
    laneCount: {
      type: 'integer',
      description: 'Approximate number of lanes in the ego direction of travel (1 to 6).',
    },
    egoLaneIndex: {
      type: 'integer',
      description: 'Zero-based ego lane index from the leftmost lane in ego direction.',
    },
    recommendedAction: {
      type: 'string',
      enum: ['proceed', 'slow_down', 'stop', 'yield', 'change_left', 'change_right'],
      description: 'Best immediate defensive driving action for the ego vehicle.',
    },
    sceneSummary: {
      type: 'string',
      description: 'One concise sentence describing traffic flow, signals, and key risks ahead.',
    },
    hazards: {
      type: 'array',
      description: 'Notable hazards affecting the ego path.',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          severity: { type: 'string', enum: ['low', 'medium', 'high'] },
          location: { type: 'string', enum: ['left', 'center', 'right'] },
        },
        required: ['label', 'severity', 'location'],
      },
    },
    objects: {
      type: 'array',
      description: 'Important road actors visible in the frame with normalized [0..1] bounding boxes.',
      items: {
        type: 'object',
        properties: {
          label: {
            type: 'string',
            enum: ['car', 'truck', 'bus', 'motorcycle', 'bicycle', 'person', 'cone', 'traffic_light'],
          },
          xMin: { type: 'number' },
          yMin: { type: 'number' },
          xMax: { type: 'number' },
          yMax: { type: 'number' },
          confidence: { type: 'number' },
          brakeLights: { type: 'boolean' },
        },
        required: ['label', 'xMin', 'yMin', 'xMax', 'yMax', 'confidence'],
      },
    },
  },
  required: [
    'trafficLight',
    'stopSign',
    'crosswalk',
    'constructionZone',
    'roadCondition',
    'speedLimitKmh',
    'laneCount',
    'egoLaneIndex',
    'recommendedAction',
    'sceneSummary',
    'hazards',
    'objects',
  ],
};

let sharedAi: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) return null;
  if (!sharedAi) {
    sharedAi = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return sharedAi;
}

function clamp01(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : 0;
  return Math.max(0, Math.min(1, v));
}

function sanitizeAnalysis(raw: Record<string, unknown>) {
  const validLights = new Set(['none', 'red', 'amber', 'green']);
  const validCond = new Set(['dry', 'wet', 'snow_ice', 'night', 'fog', 'unknown']);
  const validAct = new Set(['proceed', 'slow_down', 'stop', 'yield', 'change_left', 'change_right']);
  const validObjLabels = new Set([
    'car',
    'truck',
    'bus',
    'motorcycle',
    'bicycle',
    'person',
    'cone',
    'traffic_light',
  ]);
  const validSev = new Set(['low', 'medium', 'high']);
  const validLoc = new Set(['left', 'center', 'right']);

  const objectsRaw = Array.isArray(raw.objects) ? raw.objects : [];
  const objects = objectsRaw
    .slice(0, 18)
    .map((item) => {
      const o = item as Record<string, unknown>;
      const label = typeof o.label === 'string' && validObjLabels.has(o.label) ? o.label : 'car';
      const xMin = clamp01(o.xMin);
      const yMin = clamp01(o.yMin);
      const xMax = clamp01(o.xMax);
      const yMax = clamp01(o.yMax);
      if (xMax - xMin < 0.015 || yMax - yMin < 0.015) return null;
      return {
        label,
        xMin,
        yMin,
        xMax,
        yMax,
        confidence: clamp01(o.confidence ?? 0.7),
        brakeLights: Boolean(o.brakeLights),
      };
    })
    .filter(Boolean);

  const hazardsRaw = Array.isArray(raw.hazards) ? raw.hazards : [];
  const hazards = hazardsRaw.slice(0, 6).map((item) => {
    const h = item as Record<string, unknown>;
    return {
      label: typeof h.label === 'string' ? h.label.slice(0, 60) : 'Hazard ahead',
      severity: typeof h.severity === 'string' && validSev.has(h.severity) ? h.severity : 'medium',
      location: typeof h.location === 'string' && validLoc.has(h.location) ? h.location : 'center',
    };
  });

  const laneCount = Math.max(
    1,
    Math.min(6, Math.round(typeof raw.laneCount === 'number' && Number.isFinite(raw.laneCount) ? raw.laneCount : 2))
  );
  const egoLaneIndex = Math.max(
    0,
    Math.min(
      laneCount - 1,
      Math.round(typeof raw.egoLaneIndex === 'number' && Number.isFinite(raw.egoLaneIndex) ? raw.egoLaneIndex : 0)
    )
  );
  const speedLimitKmh =
    typeof raw.speedLimitKmh === 'number' && Number.isFinite(raw.speedLimitKmh)
      ? Math.max(0, Math.min(180, Math.round(raw.speedLimitKmh)))
      : 0;

  return {
    trafficLight: typeof raw.trafficLight === 'string' && validLights.has(raw.trafficLight) ? raw.trafficLight : 'none',
    stopSign: Boolean(raw.stopSign),
    crosswalk: Boolean(raw.crosswalk),
    constructionZone: Boolean(raw.constructionZone),
    roadCondition:
      typeof raw.roadCondition === 'string' && validCond.has(raw.roadCondition) ? raw.roadCondition : 'unknown',
    speedLimitKmh,
    laneCount,
    egoLaneIndex,
    recommendedAction:
      typeof raw.recommendedAction === 'string' && validAct.has(raw.recommendedAction)
        ? raw.recommendedAction
        : 'proceed',
    sceneSummary:
      typeof raw.sceneSummary === 'string' && raw.sceneSummary.trim()
        ? raw.sceneSummary.trim().slice(0, 220)
        : 'Scene analyzed.',
    hazards,
    objects,
  };
}

function classifyGeminiError(err: unknown): { status: number; message: string; code: string } {
  const e = err as { status?: number; message?: string };
  const msg = String(e?.message || err || 'Unknown upstream error');
  const status = typeof e?.status === 'number' ? e.status : 0;

  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) {
    return {
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Vision AI quota reached. Wait a moment or check billing in Settings > Secrets.',
    };
  }
  if (status === 403 || status === 401 || /PERMISSION_DENIED|API_KEY_INVALID|invalid api key/i.test(msg)) {
    return {
      status: 403,
      code: 'AUTH_ERROR',
      message: 'Gemini API key is missing or invalid. Please check Settings > Secrets.',
    };
  }
  if (status === 404 || /NOT_FOUND/i.test(msg)) {
    return {
      status: 404,
      code: 'MODEL_NOT_FOUND',
      message: 'Configured vision model was not found upstream.',
    };
  }
  return {
    status: 502,
    code: 'UPSTREAM_ERROR',
    message: `Vision AI analysis failed: ${msg.slice(0, 180)}`,
  };
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '8mb' }));

  const samplesDir = path.resolve(__dirname, 'public/samples');
  if (fs.existsSync(samplesDir)) {
    app.use('/samples', express.static(samplesDir));
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, visionConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()) });
  });

  app.post('/api/vision/analyze', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
        code: 'MISSING_API_KEY',
      });
      return;
    }

    const body = req.body as { imageBase64?: unknown; mimeType?: unknown; egoSpeedKmh?: unknown };
    const imageBase64 = typeof body?.imageBase64 === 'string' ? body.imageBase64.trim() : '';
    const mimeType = typeof body?.mimeType === 'string' ? body.mimeType.trim() : 'image/jpeg';
    const egoSpeedKmh =
      typeof body?.egoSpeedKmh === 'number' && Number.isFinite(body.egoSpeedKmh)
        ? Math.max(0, Math.min(260, Math.round(body.egoSpeedKmh)))
        : 0;

    if (!imageBase64) {
      res.status(400).json({ error: 'Missing imageBase64 payload.', code: 'BAD_REQUEST' });
      return;
    }
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: 'Unsupported image MIME type.', code: 'BAD_REQUEST' });
      return;
    }
    if (imageBase64.length > MAX_BASE64_LEN) {
      res.status(413).json({ error: 'Image frame is too large.', code: 'PAYLOAD_TOO_LARGE' });
      return;
    }

    const startedAt = Date.now();
    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction:
          'You are an autonomous driving perception analyst evaluating a forward-facing dashcam frame for shadow-mode simulation. ' +
          'Return accurate structured JSON only. Pay close attention to traffic light state governing the ego lane, stop signs, crosswalks, ' +
          'construction cones, brake lights on cars ahead, posted speed limit signs (convert mph to km/h if needed), road wetness/darkness, ' +
          'and normalized [0..1] bounding boxes for important vehicles, pedestrians, cyclists, cones, and traffic lights (top-left origin).',
        input: [
          {
            type: 'image',
            mime_type: mimeType,
            data: imageBase64,
          },
          {
            type: 'text',
            text:
              `Analyze this dashcam frame. Estimated ego vehicle speed: ${egoSpeedKmh} km/h. ` +
              'Identify road rules, signal phase for our lane, hazards, recommended defensive action, and key actors with normalized [0..1] boxes.',
          },
        ],
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: SCENE_SCHEMA,
        },
        store: false,
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: 'Empty response from vision model.', code: 'EMPTY_RESPONSE' });
        return;
      }

      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      const analysis = sanitizeAnalysis(parsed);
      res.json({
        analysis,
        latencyMs: Date.now() - startedAt,
        timestampMs: Date.now(),
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({
        error: classified.message,
        code: classified.code,
      });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CrashLab server listening on http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start CrashLab server:', err);
  process.exit(1);
});
