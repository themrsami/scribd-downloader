import contextlib
import importlib.util
import io
import os
import sys
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from queue import Empty, Queue
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field


ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scribd-downloader.py"
DOWNLOADS = ROOT / "downloads"
DOWNLOADS.mkdir(exist_ok=True)
HOST = os.getenv("SCRIBD_WEB_HOST", "127.0.0.1")
PORT = int(os.getenv("SCRIBD_WEB_PORT", "6719"))


def _load_cli_module():
    spec = importlib.util.spec_from_file_location("scribd_downloader_cli", SCRIPT)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Cannot load {SCRIPT}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


cli = _load_cli_module()


class CreateJobRequest(BaseModel):
    urls: list[str] = Field(default_factory=list)
    format: str = "pdf"


@dataclass
class Job:
    id: str
    urls: list[str]
    fmt: str
    status: str = "queued"  # queued|running|done|failed
    message: str = "Queued"
    files: list[dict[str, str]] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    log: list[str] = field(default_factory=list)
    timings: dict[str, float] = field(default_factory=dict)
    start_perf: float | None = field(default=None, repr=False)


jobs: dict[str, Job] = {}
jobs_lock = threading.Lock()
queue: Queue[str] = Queue()
worker_started = False
worker_lock = threading.Lock()

browser_lock = threading.Lock()
browser_driver = None
browser_profile_dir: tempfile.TemporaryDirectory[str] | None = None


class _JobLogWriter(io.TextIOBase):
    def __init__(self, job: Job):
        self.job = job
        self._buf = ""

    def writable(self) -> bool:
        return True

    def _mark(self, key: str) -> None:
        if self.job.start_perf is None or key in self.job.timings:
            return
        self.job.timings[key] = round(time.perf_counter() - self.job.start_perf, 2)

    def write(self, s: str) -> int:
        if not s:
            return 0
        self._buf += s.replace("\r\n", "\n").replace("\r", "\n")
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            line = line.rstrip()
            if not line:
                continue
            with jobs_lock:
                self.job.log.append(line)
                low = line.lower()
                if "viewer ready" in low:
                    self._mark("viewer_ready_s")
                if "saving pdf" in low or "reading document text" in low:
                    self._mark("export_start_s")
                if "loading page batch" in low:
                    self._mark("first_batch_s")
                if "merging" in low and "disk-spooled" in low:
                    self._mark("merge_start_s")
                if "saved successfully to" in low:
                    self._mark("saved_s")
                if any(k in low for k in ("viewer ready", "saving pdf", "loading page batch", "merging", "saved successfully")):
                    self.job.message = line[:140]
        return len(s)

    def flush(self) -> None:
        if self._buf.strip():
            with jobs_lock:
                self.job.log.append(self._buf.strip())
                low = self._buf.lower()
                if "saved successfully to" in low:
                    self._mark("saved_s")
            self._buf = ""


def _job_dict(job: Job) -> dict[str, Any]:
    return {
        "id": job.id,
        "status": job.status,
        "message": job.message,
        "files": job.files,
        "errors": job.errors,
        "log": job.log[-200:],
        "timings": job.timings,
    }


def _safe_download_path(name: str) -> Path:
    path = (DOWNLOADS / name).resolve()
    if DOWNLOADS.resolve() not in path.parents and path != DOWNLOADS.resolve():
        raise HTTPException(status_code=404, detail="File not found")
    if not path.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    return path


def _collect_output_files(before: set[Path]) -> list[dict[str, str]]:
    after = {p for p in DOWNLOADS.iterdir() if p.is_file() and p.name != ".gitkeep"}
    new_files = sorted(after - before, key=lambda p: p.stat().st_mtime)
    return [{"name": p.name, "url": f"/files/{p.name}"} for p in new_files]


def _get_browser():
    global browser_driver, browser_profile_dir
    with browser_lock:
        if browser_driver is not None:
            return browser_driver
        browser_profile_dir = tempfile.TemporaryDirectory(prefix="scribd-web-chrome-profile-")
        browser_driver = cli.create_browser(browser_profile_dir.name)
        return browser_driver


def _reset_browser() -> None:
    global browser_driver, browser_profile_dir
    with browser_lock:
        driver, browser_driver = browser_driver, None
        profile_dir, browser_profile_dir = browser_profile_dir, None
    if driver is not None:
        try:
            driver.quit()
        except Exception:
            pass
    if profile_dir is not None:
        try:
            profile_dir.cleanup()
        except Exception:
            pass


def _run_job(job_id: str) -> None:
    with jobs_lock:
        job = jobs.get(job_id)
        if not job:
            return
        job.status = "running"
        job.message = "Starting..."
        job.start_perf = time.perf_counter()
        job.timings = {"queued_s": 0.0}
    try:
        fmt = cli.parse_formats(job.fmt)
    except Exception as e:
        with jobs_lock:
            job.status = "failed"
            job.message = "Invalid format"
            job.errors.append(str(e))
        return

    planned, invalid = cli.plan_downloads(job.urls)
    with jobs_lock:
        job.errors.extend([f"Invalid Scribd URL: {u}" for u in invalid])

    if not planned:
        with jobs_lock:
            job.status = "failed"
            job.message = "No valid Scribd document URLs"
        return

    all_files: list[dict[str, str]] = []
    seen_names: set[str] = set()
    for i, item in enumerate(planned, start=1):
        with jobs_lock:
            job.message = f"Converting {i}/{len(planned)}: {item['base_name']}"
        log_writer = _JobLogWriter(job)
        try:
            driver = _get_browser()
            with contextlib.redirect_stdout(log_writer), contextlib.redirect_stderr(log_writer):
                cli.download_document(item, fmt, str(DOWNLOADS), driver=driver)
            log_writer.flush()
            for ext in fmt:
                name = f"{item['base_name']}.{ext}"
                path = DOWNLOADS / name
                if path.is_file() and name not in seen_names:
                    seen_names.add(name)
                    all_files.append({"name": name, "url": f"/files/{name}"})
        except Exception as e:
            log_writer.flush()
            msg = str(e).strip() or type(e).__name__
            with jobs_lock:
                job.errors.append(f"Failed: {item['base_name']}: {msg}")
            # Reset browser after driver/session failures so next job gets a clean one.
            wd_exc = getattr(cli, "WebDriverException", ())
            if isinstance(e, wd_exc) or "webdriver" in type(e).__name__.lower() or "invalidsession" in type(e).__name__.lower():
                _reset_browser()

    with jobs_lock:
        job.files = all_files
        if job.start_perf is not None:
            job.timings["total_s"] = round(time.perf_counter() - job.start_perf, 2)
        if all_files and not job.errors:
            job.status = "done"
            job.message = f"Done. {len(all_files)} file(s) saved in {job.timings.get('total_s', '?')}s."
        elif all_files:
            job.status = "done"
            job.message = f"Completed with errors. {len(all_files)} file(s) saved in {job.timings.get('total_s', '?')}s."
        else:
            job.status = "failed"
            job.message = f"Conversion failed after {job.timings.get('total_s', '?')}s. Check log/errors."


def _worker() -> None:
    while True:
        try:
            job_id = queue.get(timeout=1)
        except Empty:
            continue
        try:
            _run_job(job_id)
        except Exception as e:
            with jobs_lock:
                job = jobs.get(job_id)
                if job:
                    job.status = "failed"
                    job.message = "Unexpected worker error"
                    job.errors.append(str(e))
        finally:
            queue.task_done()


def _ensure_worker() -> None:
    global worker_started
    with worker_lock:
        if worker_started:
            return
        t = threading.Thread(target=_worker, daemon=True, name="scribd-web-worker")
        t.start()
        worker_started = True


app = FastAPI(title="Scribd Downloader Web", version="1.0.0")


@app.on_event("startup")
def startup() -> None:
    _ensure_worker()
    if os.getenv("SCRIBD_WEB_PREWARM", "1").strip().lower() not in {"0", "false", "no"}:
        def _prewarm() -> None:
            try:
                _get_browser()
            except Exception as e:
                print(f"[webapp] browser prewarm failed: {e}", file=sys.stderr)

        threading.Thread(target=_prewarm, daemon=True, name="scribd-web-prewarm").start()


@app.on_event("shutdown")
def shutdown() -> None:
    _reset_browser()


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/jobs")
def create_job(req: CreateJobRequest) -> dict[str, Any]:
    urls = [u.strip() for u in req.urls if u and u.strip()]
    if not urls:
        raise HTTPException(status_code=400, detail="Provide at least one Scribd URL")
    fmt = (req.format or "pdf").strip().lower()
    try:
        cli.parse_formats(fmt)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e)) from e

    job = Job(id=uuid.uuid4().hex[:12], urls=urls, fmt=fmt)
    with jobs_lock:
        jobs[job.id] = job
        # keep recent jobs bounded
        if len(jobs) > 100:
            for old_id in list(jobs.keys())[:-100]:
                if jobs[old_id].status in {"done", "failed"}:
                    del jobs[old_id]
    _ensure_worker()
    queue.put(job.id)
    return _job_dict(job)


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str) -> dict[str, Any]:
    with jobs_lock:
        job = jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        return _job_dict(job)


@app.get("/files/{name}")
def get_file(name: str):
    path = _safe_download_path(name)
    return FileResponse(path, filename=path.name)


app.mount("/", StaticFiles(directory=str(ROOT / "webapp" / "static"), html=True), name="static")
