# Background research training

CrashLabs now has a GitHub Actions job that runs independently of the website.

## Run it
- Open the repository's **Actions** tab.
- Select **Background research training**.
- Choose **Run workflow** for an immediate run.
- Otherwise it runs weekly (Monday at 08:17 UTC).

## What it currently trains
The job trains a compact scikit-learn decision-tree classifier from labelled numeric
scene features in `training-data/*.jsonl`. It publishes a compact JSON checkpoint
and a held-out evaluation report under `public/training/`. Vite serves these files
at `/training/latest-model.json` and `/training/training-report.json`.

This is a first background-training foundation, not end-to-end video neural-network
training. Provider demo links are not dataset downloads, and raw video cannot be
trained on meaningfully without a defined annotation/label pipeline. The provider
datasets have separate access requirements and terms; this workflow does not
bypass registration, download gates, or licensing.

## Limits
- The initial run will report that there is no training data until permitted JSONL
  samples are added.
- At least 10 valid rows across at least two labels are required.
- The held-out score is a dataset metric, not a safety certification.
- The resulting classifier is for offline research and simulation only. It must not
  be connected to vehicle controls.
