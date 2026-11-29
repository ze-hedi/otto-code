"""Download a Docker Hub image over the direct connection and write a `docker load` archive.

Usage: python3 -I pull_image.py <repo> <tag> <out.tar>
The Docker daemon is pinned to an unreachable proxy, so we fetch blobs ourselves.
Every blob is checked against its sha256 digest.
"""

import hashlib
import io
import json
import sys
import tarfile
import urllib.error
import urllib.request
from pathlib import Path

REGISTRY = "https://registry-1.docker.io"
ACCEPT = (
    "application/vnd.oci.image.index.v1+json, "
    "application/vnd.docker.distribution.manifest.list.v2+json, "
    "application/vnd.oci.image.manifest.v1+json, "
    "application/vnd.docker.distribution.manifest.v2+json"
)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def token(repo: str) -> str:
    url = f"https://auth.docker.io/token?service=registry.docker.io&scope=repository:{repo}:pull"
    with urllib.request.urlopen(url, timeout=30) as r:
        return json.load(r)["token"]


def get_json(url: str, tok: str) -> dict:
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {tok}", "Accept": ACCEPT})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def fetch_blob(repo: str, digest: str, tok: str, dest: Path) -> None:
    # Blob URLs redirect to a CDN that rejects our bearer token, so follow the redirect by hand.
    url = f"{REGISTRY}/v2/{repo}/blobs/{digest}"
    opener = urllib.request.build_opener(NoRedirect)
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {tok}"})
    try:
        resp = opener.open(req, timeout=60)
    except urllib.error.HTTPError as e:
        if e.code not in (301, 302, 303, 307, 308):
            raise
        resp = urllib.request.urlopen(e.headers["Location"], timeout=60)
    h = hashlib.sha256()
    with resp, open(dest, "wb") as f:
        while chunk := resp.read(1 << 20):
            h.update(chunk)
            f.write(chunk)
    if f"sha256:{h.hexdigest()}" != digest:
        raise RuntimeError(f"digest mismatch for {digest}")


def main(repo: str, tag: str, out: str) -> None:
    tok = token(repo)
    manifest = get_json(f"{REGISTRY}/v2/{repo}/manifests/{tag}", tok)
    if "manifests" in manifest:  # index / manifest list: pick linux/amd64
        entry = next(
            m
            for m in manifest["manifests"]
            if m.get("platform", {}).get("os") == "linux"
            and m.get("platform", {}).get("architecture") == "amd64"
        )
        manifest = get_json(f"{REGISTRY}/v2/{repo}/manifests/{entry['digest']}", tok)

    work = Path(out).with_suffix(".blobs")
    work.mkdir(parents=True, exist_ok=True)
    digests = [manifest["config"]["digest"]] + [layer["digest"] for layer in manifest["layers"]]
    for i, d in enumerate(digests):
        dest = work / d.split(":")[1]
        if not dest.exists():
            print(f"[{i + 1}/{len(digests)}] {d[:19]}...", flush=True)
            fetch_blob(repo, d, tok, dest)

    def name(digest: str) -> str:
        return f"blobs/sha256/{digest.split(':')[1]}"

    load_manifest = [
        {
            "Config": name(digests[0]),
            "RepoTags": [f"{repo}:{tag}"],
            "Layers": [name(d) for d in digests[1:]],
        }
    ]
    with tarfile.open(out, "w") as tar:
        for d in dict.fromkeys(digests):  # a layer can repeat; store it once
            tar.add(work / d.split(":")[1], arcname=name(d))
        data = json.dumps(load_manifest).encode()
        info = tarfile.TarInfo("manifest.json")
        info.size = len(data)
        tar.addfile(info, io.BytesIO(data))
    print(f"wrote {out}")


if __name__ == "__main__":
    main(*sys.argv[1:4])
