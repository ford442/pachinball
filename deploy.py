#!/usr/bin/env python3
"""
Deploy the production build to the Contabo storage manager.

Usage:
  1. Build:  npm run build
  2. Configure credentials (see .env.deploy.example), then:
     python deploy.py
     python deploy.py --list-only          # dry-run: print transfer plan only
     python deploy.py --prune --dry-run    # list remote files absent from dist/
     python deploy.py --force-all          # send every file, even same-sized ones (rollback)

The deploy service zips dist/ locally and uploads a single bundle over HTTPS.
SFTP credentials stay on the VPS; only DEPLOY_TOKEN is required locally.

--prune --dry-run is read-only: it lists stale remote files (present on the
server, absent from the local build) via the existing /sizes endpoint. It
never deletes anything — there is no remote-delete API call in this script.
Actual pruning (removal) is intentionally NOT implemented yet; this mode
exists so a human can review the stale-file list before that capability is
added.

Requirements:
  pip install requests
"""

from __future__ import annotations

import argparse
import io
import os
import sys
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import requests

DEFAULT_BASE_URL = "https://storage.noahcohn.com"
DEFAULT_PROJECT_NAME = "pachinball"
DEFAULT_BUILD_DIR = "dist"
ENV_FILE_NAME = ".env.deploy"
SKIP_DIR_PARTS = frozenset({".git", "node_modules", "__pycache__"})


@dataclass(frozen=True)
class DeployConfig:
    token: str
    base_url: str
    project_name: str
    build_dir: str
    target_folder: str


class DeployConfigError(Exception):
    """Raised when required deploy configuration is missing or invalid."""


def load_env_file(path: Path) -> None:
    """Load KEY=VALUE pairs from a dotenv-style file into os.environ."""
    if not path.is_file():
        return

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].strip()
        if "=" not in line:
            continue

        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip()
        if not key:
            continue

        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]

        os.environ.setdefault(key, value)


def require_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise DeployConfigError(
            f"Missing required environment variable: {name}\n"
            f"Copy .env.deploy.example to {ENV_FILE_NAME} and set {name}, "
            f"or export it in your shell before running deploy.py."
        )
    return value


def load_deploy_config(env_file: Path | None = None) -> DeployConfig:
    load_env_file(env_file or Path(ENV_FILE_NAME))

    token = require_env("DEPLOY_TOKEN")
    base_url = os.environ.get("DEPLOY_BASE_URL", DEFAULT_BASE_URL).strip() or DEFAULT_BASE_URL
    project_name = os.environ.get("DEPLOY_PROJECT_NAME", DEFAULT_PROJECT_NAME).strip() or DEFAULT_PROJECT_NAME
    build_dir = os.environ.get("DEPLOY_BUILD_DIR", DEFAULT_BUILD_DIR).strip() or DEFAULT_BUILD_DIR
    target_folder = os.environ.get("DEPLOY_TARGET_FOLDER", "").strip() or project_name

    return DeployConfig(
        token=token,
        base_url=base_url.rstrip("/"),
        project_name=project_name,
        build_dir=build_dir,
        target_folder=target_folder,
    )


def iter_build_files(build_path: Path) -> Iterable[Path]:
    for file in sorted(build_path.rglob("*")):
        if not file.is_file():
            continue
        rel = file.relative_to(build_path)
        if any(part in SKIP_DIR_PARTS for part in rel.parts):
            continue
        yield rel


def fetch_remote_sizes(config: DeployConfig) -> dict[str, int]:
    url = f"{config.base_url.rstrip('/')}/api/deploy/{config.project_name}/sizes"
    headers = {"X-Deploy-Token": config.token}
    try:
        response = requests.get(
            url,
            params={"target_folder": config.target_folder},
            headers=headers,
            timeout=60,
        )
        if response.status_code == 200:
            files = response.json().get("files") or {}
            print(f"Remote size map: {len(files)} file(s)")
            return {str(k).replace("\\", "/"): int(v) for k, v in files.items()}
        print(f"  ! sizes HTTP {response.status_code}; uploading all files")
    except Exception as exc:
        print(f"  ! Could not fetch remote sizes ({exc}); uploading all files")
    return {}


# A file whose NAME carries no content hash can change without changing its size. `build-info.json` is
# the sharp case: `{"buildId":"<12 hex>","wasmSha256":"<64 hex>"}` is 107 bytes for every commit, so a
# size-only comparison skipped it and left the previous build's id live (the Release 3/5 staging deploy:
# new index.html and assets, old build-info.json, and `verify-live.mjs` would have failed). Only hashed
# `assets/*` and bulky media (models, textures, audio, backbox clips) are worth skipping by size.
ALWAYS_UPLOAD_MAX_BYTES = 512 * 1024


def always_upload(rel: str, size: int) -> bool:
    """True for files that must be sent even when the remote copy has the same size."""
    return not rel.startswith("assets/") and size <= ALWAYS_UPLOAD_MAX_BYTES


def build_zip(build_path: Path, *, verbose: bool = True, skip_sizes: dict[str, int] | None = None) -> bytes:
    """Zip the contents of build_path into an in-memory archive."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for rel in iter_build_files(build_path):
            rel_s = str(rel).replace("\\", "/")
            local_size = (build_path / rel).stat().st_size
            if skip_sizes and skip_sizes.get(rel_s) == local_size and not always_upload(rel_s, local_size):
                if verbose:
                    print(f"  = {rel} ({local_size} bytes, unchanged)")
                continue
            zf.write(build_path / rel, rel_s)
            if verbose:
                print(f"  + {rel}")
    return buf.getvalue()


def print_transfer_plan(config: DeployConfig, build_path: Path) -> None:
    files = list(iter_build_files(build_path))
    total_bytes = sum((build_path / rel).stat().st_size for rel in files)
    bundle_url = f"{config.base_url}/api/deploy/{config.project_name}/bundle"

    print("Deploy dry-run (--list-only)")
    print("=======================")
    print(f"Project:        {config.project_name}")
    print(f"Build dir:      {build_path.resolve()}")
    print(f"Remote service: {config.base_url}")
    print(f"Bundle URL:     {bundle_url}")
    print(f"Target folder:  {config.target_folder}")
    print(f"Auth:           DEPLOY_TOKEN is set ({len(config.token)} chars)")
    print(f"Files:          {len(files)}")
    print(f"Uncompressed:   {total_bytes / 1024:.1f} KB")
    print()
    print("Files that would be uploaded:")
    for rel in files:
        size_kb = (build_path / rel).stat().st_size / 1024
        print(f"  {rel} ({size_kb:.1f} KB)")
    print()
    print("No files were uploaded.")


def print_prune_plan(config: DeployConfig, build_path: Path) -> None:
    """List remote files that are absent from the local build (dry-run only).

    Read-only: reuses the existing /sizes endpoint to enumerate remote
    files, diffs them against dist/, and prints the stale set. Does not
    delete anything -- there is no remote-delete request anywhere in this
    module. Non-dry-run pruning is a future addition, not implemented here.
    """
    local_files = {str(rel).replace("\\", "/") for rel in iter_build_files(build_path)}

    print("Prune dry-run (--prune --dry-run)")
    print("==================================")
    print(f"Project:        {config.project_name}")
    print(f"Build dir:      {build_path.resolve()}")
    print(f"Target folder:  {config.target_folder}")
    print()

    remote_sizes = fetch_remote_sizes(config)
    if not remote_sizes:
        print("No remote file listing available (endpoint unreachable, errored, or empty).")
        print("Nothing to report; no files were deleted.")
        return

    stale = sorted(set(remote_sizes) - local_files)

    print(f"Remote files:   {len(remote_sizes)}")
    print(f"Local files:    {len(local_files)}")
    print(f"Stale remote:   {len(stale)} (present on server, absent from dist/)")
    print()

    if stale:
        print("Remote files that would be pruned (NOT deleted -- dry-run only):")
        for rel in stale:
            size_kb = remote_sizes[rel] / 1024
            print(f"  - {rel} ({size_kb:.1f} KB)")
    else:
        print("No stale remote files found.")

    print()
    print("No files were deleted. --prune has no non-dry-run mode yet.")


def deploy_bundle(config: DeployConfig, build_path: Path, *, force_all: bool = False) -> bool:
    """Zip the build and upload it as a single bundle."""
    url = f"{config.base_url}/api/deploy/{config.project_name}/bundle"
    headers = {"X-Deploy-Token": config.token}

    skip_sizes: dict[str, int] = {}
    if not force_all:
        print("Checking remote file sizes...")
        skip_sizes = fetch_remote_sizes(config)
    print("Building zip archive...")
    zip_bytes = build_zip(build_path, skip_sizes=skip_sizes)
    print(f"Archive size: {len(zip_bytes) / 1024:.1f} KB\n")

    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        if not zf.namelist():
            print("All files identical in size on the target; nothing to upload.")
            return True

    print("Uploading bundle...")
    try:
        response = requests.post(
            url,
            files={"bundle": ("build.zip", zip_bytes, "application/zip")},
            # force=1: the server otherwise skips any file whose size equals the remote copy's, which
            # keeps a same-length index.html / sw.js / build-info.json from the previous build live.
            # The zip already leaves out the unchanged hashed assets, so everything in it is meant.
            data={"target_folder": config.target_folder, "force": "1"},
            headers=headers,
            # the storage manager unpacks over SFTP after receiving: ~25 min for a full 560-file bundle
            timeout=int(os.environ.get("DEPLOY_TIMEOUT", "1800")),
        )
    except Exception as exc:
        print(f"  ✗ Upload exception: {exc}")
        return False

    if response.status_code == 200:
        data = response.json()
        print(f"  ✓ {data.get('uploaded', 0)} files uploaded")
        if data.get("failed"):
            print("  Failures:")
            for failure in data["failed"]:
                print(f"    ✗ {failure['path']}: {failure['error']}")
        return not data.get("failed")

    print(f"  ✗ {response.status_code}: {response.text[:400]}")
    return False


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Deploy the production build bundle.")
    parser.add_argument(
        "--list-only",
        action="store_true",
        help="Print the transfer plan without uploading.",
    )
    parser.add_argument(
        "--prune",
        action="store_true",
        help="List stale remote files absent from dist/. Must be combined with --dry-run; "
        "there is no non-dry-run prune mode yet (nothing is ever deleted).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Required alongside --prune. Read-only: lists stale remote files without deleting them.",
    )
    parser.add_argument(
        "--force-all",
        action="store_true",
        help="Upload every file, including media whose size matches the remote copy.",
    )
    parser.add_argument(
        "--env-file",
        default=ENV_FILE_NAME,
        help=f"Path to dotenv-style deploy config (default: {ENV_FILE_NAME}).",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    try:
        config = load_deploy_config(Path(args.env_file))
    except DeployConfigError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)

    print(f"\n=== Deploying '{config.project_name}' via {config.base_url} ===\n")

    build_path = Path(config.build_dir)
    if not build_path.exists() or not build_path.is_dir():
        print(f"ERROR: Build directory '{config.build_dir}/' does not exist.")
        print("Please run your build command first (e.g. `npm run build`).")
        sys.exit(1)

    if args.prune:
        if not args.dry_run:
            print("ERROR: --prune currently requires --dry-run (no delete mode is implemented yet).")
            sys.exit(1)
        print_prune_plan(config, build_path)
        sys.exit(0)

    if args.list_only:
        print_transfer_plan(config, build_path)
        sys.exit(0)

    try:
        health = requests.get(f"{config.base_url}/api/deploy/health", timeout=10)
        if health.status_code == 200:
            print(f"Deploy service: {health.json().get('status', 'unknown')}")
    except Exception:
        print(f"Warning: Could not contact {config.base_url} (continuing anyway).")

    print()
    success = deploy_bundle(config, build_path, force_all=args.force_all)

    print(f"\n=== {'Deployment complete' if success else 'Deployment finished with errors'} ===")
    sys.exit(0 if success else 1)


if __name__ == "__main__":
    main()
