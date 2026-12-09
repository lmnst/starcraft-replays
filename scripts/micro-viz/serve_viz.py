"""Zero-dependency local preview server for Replay Archive & Micro Viz.

Usage:
  python scripts/micro-viz/serve_viz.py --port 8765
  Open http://127.0.0.1:8765/micro-viz/

Use --raw-gzip to simulate GitHub Pages static hosting (serves .viz.json.gz
without Content-Encoding: gzip so you can test browser DecompressionStream).
"""

from __future__ import annotations

import argparse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import mimetypes
from pathlib import Path
import sys
from urllib.parse import unquote, urlsplit


REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SITE_DIR = REPO_ROOT / "site"

EXTRA_MIME = {
    ".wasm": "application/wasm",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".gz": "application/gzip",
    ".rep": "application/octet-stream",
    ".mpq": "application/octet-stream",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".bmp": "image/bmp",
    ".jpg": "image/jpeg",
    ".woff2": "font/woff2",
}


def safe_resolve(root: Path, rel: str) -> tuple[Path | None, bool]:
    """Return (file_path, needs_trailing_slash_redirect)."""
    root_r = root.resolve()
    raw_rel = rel.lstrip("/")
    candidate = (root_r / raw_rel).resolve() if raw_rel else root_r
    try:
        candidate.relative_to(root_r)
    except ValueError:
        return None, False
    if candidate.is_dir():
        if rel and not rel.endswith("/"):
            return None, True
        idx = candidate / "index.html"
        return (idx if idx.is_file() else None), False
    return (candidate if candidate.is_file() else None), False


def guess_content_type(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in EXTRA_MIME:
        return EXTRA_MIME[ext]
    mt, _ = mimetypes.guess_type(str(path))
    return mt or "application/octet-stream"


def make_handler(site_dir: Path, raw_gzip: bool = False):
    class PreviewHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args) -> None:
            sys.stderr.write(f"[micro-viz] {self.address_string()} - {fmt % args}\n")

        def do_HEAD(self) -> None:
            self._dispatch()

        def do_GET(self) -> None:
            self._dispatch()

        def _dispatch(self) -> None:
            parts = urlsplit(self.path)
            raw_path = unquote(parts.path)
            fp, redirect_dir = safe_resolve(site_dir, raw_path)
            if redirect_dir:
                loc = parts.path + "/" + (f"?{parts.query}" if parts.query else "")
                self.send_response(HTTPStatus.MOVED_PERMANENTLY)
                self.send_header("Location", loc)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if fp is None:
                self.send_error(HTTPStatus.NOT_FOUND, "Not found")
                return

            size = fp.stat().st_size
            is_gz_json = fp.name.endswith(".viz.json.gz") and not raw_gzip
            self.send_response(HTTPStatus.OK)
            if is_gz_json:
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Encoding", "gzip")
            else:
                self.send_header("Content-Type", guess_content_type(fp))
            self.send_header("Content-Length", str(size))
            if fp.suffix.lower() in (".mpq", ".wasm"):
                self.send_header("Cache-Control", "public, max-age=86400")
            else:
                self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            if self.command == "HEAD":
                return
            with fp.open("rb") as f:
                while True:
                    chunk = f.read(256 * 1024)
                    if not chunk:
                        break
                    try:
                        self.wfile.write(chunk)
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                        break

    return PreviewHandler


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--site-dir", type=Path, default=DEFAULT_SITE_DIR)
    parser.add_argument(
        "--raw-gzip",
        action="store_true",
        help="Serve .viz.json.gz as raw gzip bytes without Content-Encoding (matches GitHub Pages)",
    )
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), make_handler(args.site_dir, raw_gzip=args.raw_gzip))
    print(f"Serving {args.site_dir} at http://{args.host}:{args.port}/micro-viz/", flush=True)
    if args.raw_gzip:
        print("  mode: --raw-gzip (simulating GitHub Pages static hosting)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping preview server.", flush=True)
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
