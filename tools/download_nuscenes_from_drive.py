#!/usr/bin/env python3
"""Download a private Google Drive folder using a GitHub Actions service account.

The dataset is downloaded only to the ephemeral GitHub-hosted runner. It is not
committed, published, or uploaded as a workflow artifact.
"""
from __future__ import annotations

import io
import json
import os
import re
from pathlib import Path
from typing import Any

from google.oauth2 import service_account
from googleapiclient.discovery import build
from googleapiclient.http import MediaIoBaseDownload

FOLDER_MIME = "application/vnd.google-apps.folder"
SCOPES = ["https://www.googleapis.com/auth/drive.readonly"]
CHUNK_SIZE = 16 * 1024 * 1024


def safe_name(value: str) -> str:
    name = value.replace("/", "_").replace("\\", "_").strip()
    name = re.sub(r"[\x00-\x1f]", "_", name)
    if name in {"", ".", ".."}:
        raise ValueError("Google Drive returned an unsafe empty/path filename")
    return name[:240]


def get_service():
    raw = os.environ.get("GOOGLE_SERVICE_ACCOUNT_JSON", "")
    folder_id = os.environ.get("NUSCENES_DRIVE_FOLDER_ID", "")
    if not raw or not folder_id:
        raise SystemExit("Missing GOOGLE_SERVICE_ACCOUNT_JSON or NUSCENES_DRIVE_FOLDER_ID.")
    try:
        info = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise SystemExit("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON.") from exc
    credentials = service_account.Credentials.from_service_account_info(
        info, scopes=SCOPES
    )
    return build("drive", "v3", credentials=credentials, cache_discovery=False), folder_id


def list_children(service, parent_id: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    page_token = None
    while True:
        response = service.files().list(
            q=f"'{parent_id}' in parents and trashed = false",
            pageSize=1000,
            pageToken=page_token,
            orderBy="name",
            fields="nextPageToken,files(id,name,mimeType,size,md5Checksum)",
            supportsAllDrives=True,
            includeItemsFromAllDrives=True,
        ).execute(num_retries=5)
        items.extend(response.get("files", []))
        page_token = response.get("nextPageToken")
        if not page_token:
            return items


def main() -> None:
    service, root_id = get_service()
    output_value = os.environ.get("NUSCENES_OUTPUT_DIR")
    if not output_value:
        raise SystemExit("NUSCENES_OUTPUT_DIR is not set.")
    output = Path(output_value)
    output.mkdir(parents=True, exist_ok=True)

    folders: list[tuple[str, Path]] = [(root_id, output)]
    downloaded = 0
    total_bytes = 0

    while folders:
        folder_id, local_dir = folders.pop(0)
        local_dir.mkdir(parents=True, exist_ok=True)
        for item in list_children(service, folder_id):
            name = safe_name(item["name"])
            target = local_dir / name
            if item.get("mimeType") == FOLDER_MIME:
                folders.append((item["id"], target))
                continue
            if item.get("mimeType") == "application/vnd.google-apps.shortcut":
                print(f"Skipping Drive shortcut: {name}")
                continue
            if target.exists():
                target = target.with_name(
                    f"{target.stem}-{item['id'][:8]}{target.suffix}"
                )

            request = service.files().get_media(
                fileId=item["id"], supportsAllDrives=True
            )
            with io.FileIO(target, "wb") as handle:
                downloader = MediaIoBaseDownload(
                    handle, request, chunksize=CHUNK_SIZE
                )
                done = False
                while not done:
                    _, done = downloader.next_chunk(num_retries=5)

            downloaded += 1
            size = target.stat().st_size
            total_bytes += size
            print(
                f"Downloaded file {downloaded}; {size} bytes "
                f"(total {total_bytes} bytes)"
            )

    expected = ["samples", "sweeps", "maps", "v1.0-mini"]
    missing = [name for name in expected if not (output / name).is_dir()]
    if missing:
        raise SystemExit(
            "Download completed, but expected nuScenes Mini folders were not "
            f"found at the folder root: {', '.join(missing)}. Check that the "
            "shared Drive folder is the extracted v1.0-mini dataset folder."
        )

    summary = {
        "dataset": "nuScenes Mini",
        "filesDownloaded": downloaded,
        "bytesDownloaded": total_bytes,
        "expectedFoldersPresent": expected,
        "localPath": str(output),
        "privacy": "downloaded to ephemeral GitHub Actions runner; not published",
        "trainingNote": (
            "Raw nuScenes files are not automatically converted into labelled "
            "training rows. The existing research trainer still requires reviewed "
            "training-data/*.jsonl feature labels."
        ),
    }
    (output.parent / "nuscenes-download-summary.json").write_text(
        json.dumps(summary, indent=2) + "\n", encoding="utf-8"
    )
    print("nuScenes Mini download and folder validation completed.")


if __name__ == "__main__":
    main()
