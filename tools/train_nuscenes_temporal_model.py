#!/usr/bin/env python3
"""Train an offline temporal nuScenes Mini metadata model.

For each scene, use object-category counts in sample t to predict which broad
object groups appear in sample t+1. This is genuine supervised learning from
nuScenes ground-truth annotations, but it is metadata-based: it does not train
on camera pixels or LiDAR points and is not suitable for vehicle control.
"""
from __future__ import annotations

import json
import os
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score, f1_score, precision_recall_fscore_support
from sklearn.model_selection import GroupShuffleSplit
from sklearn.multioutput import MultiOutputClassifier

ROOT = Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ.get("NUSCENES_DATA_DIR", str(Path(__file__).resolve().parents[1] / "data" / "nuscenes-mini")))
OUT_DIR = ROOT / "research-output" / "nuscenes"
GROUPS = ["vehicle", "pedestrian", "cyclist", "static_obstacle", "other"]
FEATURES = [f"current_{name}_count" for name in GROUPS] + ["current_total_objects"]
LABELS = [f"next_{name}_present" for name in GROUPS]


def read_table(name: str) -> list[dict[str, Any]]:
    path = DATA_ROOT / "v1.0-mini" / f"{name}.json"
    if not path.is_file():
        raise FileNotFoundError(f"Missing nuScenes table: {path}")
    with path.open(encoding="utf-8") as handle:
        value = json.load(handle)
    if not isinstance(value, list):
        raise ValueError(f"Expected a JSON array in {path}")
    return value


def group_for_category(name: str) -> str:
    if name in {"vehicle.bicycle", "vehicle.motorcycle"}:
        return "cyclist"
    if name.startswith("vehicle."):
        return "vehicle"
    if name.startswith("human.pedestrian"):
        return "pedestrian"
    if name in {"movable_object.barrier", "movable_object.trafficcone"}:
        return "static_obstacle"
    return "other"


def main() -> None:
    samples = read_table("sample")
    annotations = read_table("sample_annotation")
    categories = {row["token"]: row["name"] for row in read_table("category")}
    by_sample: dict[str, Counter[str]] = defaultdict(Counter)
    for annotation in annotations:
        category_name = categories.get(annotation.get("category_token"))
        if category_name:
            by_sample[annotation["sample_token"]][group_for_category(category_name)] += 1

    scenes: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for sample in samples:
        scenes[sample["scene_token"]].append(sample)

    x_rows: list[list[float]] = []
    y_rows: list[list[int]] = []
    groups: list[str] = []
    for scene_token, scene_samples in scenes.items():
        ordered = sorted(scene_samples, key=lambda row: row["timestamp"])
        for current, future in zip(ordered, ordered[1:]):
            counts = by_sample[current["token"]]
            future_counts = by_sample[future["token"]]
            x_rows.append([float(counts.get(group, 0)) for group in GROUPS] +
                          [float(sum(counts.values()))])
            y_rows.append([int(future_counts.get(group, 0) > 0) for group in GROUPS])
            groups.append(scene_token)

    if len(x_rows) < 20 or len(set(groups)) < 3:
        raise SystemExit(
            f"Not enough temporal samples: {len(x_rows)} pairs across {len(set(groups))} scenes. "
            "Check that the complete v1.0-mini metadata was downloaded."
        )

    x = np.asarray(x_rows, dtype=np.float32)
    y = np.asarray(y_rows, dtype=np.int32)
    group_array = np.asarray(groups)
    splitter = GroupShuffleSplit(n_splits=1, test_size=0.25, random_state=42)
    train_idx, test_idx = next(splitter.split(x, y, group_array))
    model = MultiOutputClassifier(
        RandomForestClassifier(
            n_estimators=250, max_depth=10, min_samples_leaf=2,
            class_weight="balanced_subsample", random_state=42, n_jobs=-1
        )
    )
    model.fit(x[train_idx], y[train_idx])
    predicted = model.predict(x[test_idx])

    precision, recall, f1, support = precision_recall_fscore_support(
        y[test_idx], predicted, average=None, zero_division=0
    )
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    checkpoint_path = OUT_DIR / "nuscenes-temporal-model.joblib"
    joblib.dump({
        "model": model,
        "feature_names": FEATURES,
        "label_names": LABELS,
        "research_only": True,
        "vehicle_control": False,
    }, checkpoint_path)

    report = {
        "modelType": "multioutput-random-forest-temporal-metadata",
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "dataset": "nuScenes Mini",
        "task": "predict broad object-group presence in the next annotated sample",
        "samplePairs": len(x_rows),
        "sceneCount": len(set(groups)),
        "trainPairs": int(len(train_idx)),
        "testPairs": int(len(test_idx)),
        "trainScenes": int(len(set(group_array[train_idx]))),
        "testScenes": int(len(set(group_array[test_idx]))),
        "features": FEATURES,
        "labels": LABELS,
        "subsetAccuracy": float(accuracy_score(y[test_idx], predicted)),
        "microF1": float(f1_score(y[test_idx], predicted, average="micro", zero_division=0)),
        "perLabel": {
            LABELS[i]: {
                "precision": float(precision[i]),
                "recall": float(recall[i]),
                "f1": float(f1[i]),
                "support": int(support[i]),
            } for i in range(len(LABELS))
        },
        "researchOnly": True,
        "vehicleControl": False,
        "limitations": [
            "Uses nuScenes ground-truth annotation metadata, not raw camera pixels or LiDAR points.",
            "Predicts broad object-group presence for the next annotated sample only.",
            "nuScenes Mini is small; metrics are a research baseline, not a safety measure.",
            "Scene-separated holdout reduces leakage between adjacent samples.",
        ],
    }
    (OUT_DIR / "nuscenes-training-report.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf-8"
    )
    print(
        f"Trained nuScenes temporal model: {len(x_rows)} sample pairs, "
        f"{len(set(groups))} scenes, held-out micro-F1={report['microF1']:.3f}"
    )
    print(f"Checkpoint: {checkpoint_path}")
    print(f"Report: {OUT_DIR / 'nuscenes-training-report.json'}")


if __name__ == "__main__":
    main()
