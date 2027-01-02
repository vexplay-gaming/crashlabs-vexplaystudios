# Background research training

CrashLabs can download the private nuScenes Mini folder from Google Drive onto an
ephemeral GitHub-hosted Actions runner. The dataset itself is never committed to
the repository, published to Cloud Run, or uploaded as a workflow artifact.

## One-time repository configuration

Create these GitHub Actions settings:

- Repository secret `GOOGLE_SERVICE_ACCOUNT_JSON`: the complete JSON key for the
  dedicated read-only Google service account.
- Repository variable `NUSCENES_DRIVE_FOLDER_ID`: the ID of the shared extracted
  nuScenes Mini folder.

Share only the dataset folder with the service account as **Viewer**. Keep the
folder's general access set to **Restricted**. Never commit the JSON key or paste
it into logs, source files, or chat.

## Run it

1. Open the repository's **Actions** tab.
2. Select **Background research training**.
3. Choose **Run workflow**.

The workflow is manual because downloading several gigabytes on every code push
or weekly schedule would waste Actions minutes and bandwidth. It downloads the
folder contents recursively to the runner's temporary directory, then checks for
the expected nuScenes Mini folders: `samples/`, `sweeps/`, `maps/`, and
`v1.0-mini/`.

## Current training limitation

Downloading the dataset is not the same as training a model on it. The current
trainer is a compact scikit-learn decision tree trained from reviewed numeric
scene-feature rows in `training-data/*.jsonl`; it does not ingest raw camera
images or LiDAR point clouds. At least 10 valid rows across at least two labels
are required. A separate, carefully validated offline preprocessing and
annotation pipeline is needed before nuScenes data can become those rows.

The workflow uploads only the small model checkpoint and evaluation report when
training succeeds. It never uploads the raw nuScenes dataset.

## Research boundaries

Provider datasets have separate access requirements and terms. This workflow
does not bypass registration, download gates, or licensing. Results are for
offline research and simulation only, not vehicle control or safety certification.
