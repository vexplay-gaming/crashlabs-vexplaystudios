# CrashLabs FSD 6 Research Evaluation Bundle

Use the RealWorldLab **FSD 6 · Research Mode** panel to import a JSON evaluation
bundle. This file is a compact interchange format; export annotations and model
outputs from the dataset's official tooling, then map them into this schema.

## Example

```json
{
  "dataset": "bdd100k",
  "split": "validation",
  "metadata": {
    "coordinateSpace": "normalized_xyxy",
    "trajectoryUnits": "meters",
    "notes": "Example schema only; replace with measured data."
  },
  "groundTruth": {
    "objects": [
      { "label": "car", "bbox": [0.12, 0.2, 0.34, 0.58] },
      { "label": "person", "xMin": 0.7, "yMin": 0.3, "xMax": 0.78, "yMax": 0.62 }
    ],
    "trajectories": [
      [
        { "xM": 0.0, "zM": 8.0 },
        { "xM": 0.1, "zM": 12.0 }
      ]
    ]
  },
  "predictions": {
    "objects": [
      { "label": "car", "bbox": [0.13, 0.2, 0.35, 0.59], "confidence": 0.94 }
    ],
    "trajectories": [
      [
        { "xM": 0.1, "zM": 8.2 },
        { "xM": 0.2, "zM": 12.3 }
      ]
    ]
  }
}
```

## Metrics

- Object matches require the same class label and IoU of at least 0.50.
- Precision = TP / (TP + FP).
- Recall = TP / (TP + FN).
- F1 = harmonic mean of precision and recall.
- Trajectory RMSE is computed over the first ground-truth/prediction trajectory
  pair and the number of paired points. The current dashboard expects points in
  matching order and units.

Bounding boxes must share the same coordinate system (both normalized or both
pixel coordinates). Trajectory points must share the same frame and units.
Metrics are not meaningful when the coordinate systems, timestamps, object
classes, or trajectory samples are mismatched.

## Current limitations

The dashboard evaluates imported outputs; it does not automatically convert
raw nuPlan, nuScenes, Waymo, or BDD100K source files. Use each dataset's official
devkit to export annotations into this bundle format. The ONNX panel loads a
browser model and displays its tensor input/output names, but model-specific
preprocessing, postprocessing, and inference integration remain model-dependent.
