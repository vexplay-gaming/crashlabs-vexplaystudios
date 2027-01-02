#!/usr/bin/env python3
"""Train a small offline research classifier from licensed, pre-labelled JSONL features.

This deliberately trains on numeric scene descriptors, not raw video pixels. Video
frames must be annotated/converted into the documented feature schema first.
"""
from __future__ import annotations

import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sklearn.metrics import accuracy_score, classification_report
from sklearn.model_selection import train_test_split
from sklearn.tree import DecisionTreeClassifier, _tree, export_text

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "training-data"
OUT_DIR = ROOT / "public" / "training"
FEATURES = [
    "object_count",
    "mean_confidence",
    "nearest_object_distance_m",
    "lane_curvature",
    "lane_offset_m",
    "ego_speed_kmh",
    "visibility_score",
    "traffic_density",
]
LABELS = {"clear", "following", "curve", "merge", "hazard"}


def finite_number(value: Any, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number")
    return float(value)


def load_rows() -> tuple[list[list[float]], list[str], list[str]]:
    x: list[list[float]] = []
    y: list[str] = []
    sources: list[str] = []
    for file in sorted(DATA_DIR.glob("*.jsonl")) if DATA_DIR.exists() else []:
        for line_no, line in enumerate(file.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            try:
                row = json.loads(line)
                label = row.get("label")
                if label not in LABELS:
                    raise ValueError(f"label must be one of {sorted(LABELS)}")
                features = row.get("features", {})
                x.append([finite_number(features.get(key), key) for key in FEATURES])
                y.append(label)
                sources.append(str(row.get("source", file.name))[:100])
            except Exception as exc:
                raise ValueError(f"{file.name}:{line_no}: {exc}") from exc
    return x, y, sources


def export_tree(model: DecisionTreeClassifier) -> dict[str, Any]:
    tree = model.tree_
    return {
        "featureOrder": FEATURES,
        "classes": [str(c) for c in model.classes_],
        "childrenLeft": tree.children_left.tolist(),
        "childrenRight": tree.children_right.tolist(),
        "feature": [int(v) for v in tree.feature.tolist()],
        "threshold": [float(v) for v in tree.threshold.tolist()],
        "value": tree.value[:, 0, :].tolist(),
    }


def main() -> None:
    x, y, sources = load_rows()
    if not x:
        print("No training-data/*.jsonl files found. Nothing trained; add permitted labelled samples and rerun.")
        return
    if len(x) < 10 or len(set(y)) < 2:
        raise SystemExit("Need at least 10 labelled rows across at least 2 classes before training.")

    counts = {label: y.count(label) for label in sorted(set(y))}
    test_fraction = max(0.2, len(counts) / len(x))
    stratify = y if min(counts.values()) >= 2 and math.ceil(len(x) * test_fraction) >= len(counts) else None
    x_train, x_test, y_train, y_test = train_test_split(
        x, y, test_size=test_fraction, random_state=42, stratify=stratify
    )
    model = DecisionTreeClassifier(
        max_depth=8, min_samples_leaf=2, class_weight="balanced", random_state=42
    )
    model.fit(x_train, y_train)
    predictions = model.predict(x_test)
    accuracy = float(accuracy_score(y_test, predictions))

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    checkpoint = {
        "schemaVersion": 1,
        "modelType": "decision-tree-scene-research",
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "sampleCount": len(x),
        "trainCount": len(x_train),
        "testCount": len(x_test),
        "accuracy": accuracy,
        "labelCounts": counts,
        "sourceCount": len(set(sources)),
        "model": export_tree(model),
        "researchOnly": True,
        "vehicleControl": False,
    }
    (OUT_DIR / "latest-model.json").write_text(
        json.dumps(checkpoint, separators=(",", ":")) + "\n", encoding="utf-8"
    )
    report = {
        "trainedAt": checkpoint["trainedAt"],
        "sampleCount": len(x),
        "accuracy": accuracy,
        "labelCounts": counts,
        "classificationReport": classification_report(
            y_test, predictions, output_dict=True, zero_division=0
        ),
        "tree": export_text(model, feature_names=FEATURES),
        "researchOnly": True,
        "vehicleControl": False,
    }
    (OUT_DIR / "training-report.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Trained research classifier on {len(x)} rows; held-out accuracy={accuracy:.3f}")


if __name__ == "__main__":
    main()
