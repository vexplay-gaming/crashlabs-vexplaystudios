# CrashLabs Research Architecture

This document describes a simulator-only research stack. It is not a certified
vehicle controller and must not be connected to steering, throttle, or braking
hardware.

## Dataset pipeline

- **comma2k19**: primary synchronized road-video and vehicle-telemetry source.
- **nuPlan / nuScenes**: urban scenes, intersections, traffic controls, multi-sensor
  annotations, and planning benchmark exports.
- **Waymo Open Dataset**: 3D perception, motion labels, and occupancy-oriented data.
- **BDD100K**: varied lighting, weather, road types, and annotated driving video.

CrashLabs keeps large datasets external. Obtain each dataset from its official
portal, comply with its license and access rules, and export small permitted clips
plus JSON/CSV metadata. Use `normalizeTelemetry` in
`src/vision/datasetRegistry.ts` to normalize common telemetry fields.

### Browser import contract

A practical browser clip bundle contains:
- a video file (MP4/WebM),
- a telemetry CSV or JSON file with timestamps,
- optional annotation JSON (objects, lanes, traffic lights, signs),
- a metadata JSON file describing dataset, camera calibration, units, and license.

Do not assume all datasets share the same coordinate system or timestamp origin.
Record units and coordinate frames in metadata before comparing results.

## FSD-inspired simulator modules

| Layer | CrashLabs research responsibility |
| --- | --- |
| Perception | Camera detections, lane estimates, object tracks, sensor-quality flags |
| Prediction | Tracked-object motion hypotheses and uncertainty summaries |
| Behavior | Simulator scenario labels: follow, yield, stop, merge, turn |
| Planning | Candidate trajectories and cost breakdowns inside the simulation |
| Control | Simulation-only actuator commands with hard bounds and emergency stop |
| Calibration | Camera geometry and sensor alignment estimates |
| Evaluation | Compare predicted objects/trajectories with dataset annotations |

Use openpilot and Autoware as architectural references, not drop-in safety
certification. Keep model inference, planning, and simulation controls separated.

## Browser ML

- Existing TensorFlow.js + COCO-SSD path remains the lightweight default detector.
- `src/vision/onnxRuntime.ts` adds an optional ONNX Runtime Web session wrapper.
- Prefer WebGPU when available, with WASM as a portable fallback.
- Load only models with known input/output tensor contracts; preprocessing and
  label maps are model-specific.
- Run inference at a bounded cadence, keep it off the render-critical path, and
  release sessions when the lab closes.
- Model outputs are research overlays and benchmark data only.

## Evaluation milestones

1. Validate telemetry parsing and timestamp alignment on comma2k19 clips.
2. Add one exported nuPlan or nuScenes scene with ground-truth annotations.
3. Add BDD100K day/night/weather samples for perception robustness comparisons.
4. Add Waymo-derived compact annotations for 3D/motion evaluation.
5. Report precision/recall, lane error, tracking continuity, trajectory error,
   latency, and dropped-frame rate per dataset split.
6. Keep a held-out evaluation split and label synthetic vs. real data clearly.

## Dataset licensing

CrashLabs does not redistribute the full nuPlan, nuScenes, Waymo, or BDD100K
datasets. Users must obtain them through the official provider pages. Keep
download credentials and private dataset paths out of browser bundles and Git.
