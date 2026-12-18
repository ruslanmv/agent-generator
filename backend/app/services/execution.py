"""Execution service: durable run queue + isolated worker processes.

How a run executes
------------------
1. The API inserts a ``runs`` row in state ``queued``. That row *is* the job, so
   queued work survives a restart.
2. A :class:`Supervisor` (embedded in the API process, or ``python -m app.worker``)
   claims the row with a conditional update, so exactly one supervisor runs it.
3. The supervisor starts a **child process** — the same agent runtime that is vendored
   into exported projects — with a scrubbed environment, a private working directory
   and (on POSIX) resource limits. The API process never imports or evaluates anything
   derived from the agent.
4. The child reads one job from stdin and writes JSON-lines events to stdout. The
   supervisor persists them; clients read them from the database.
5. The run ends in exactly one terminal state: ``succeeded``, ``failed``,
   ``cancelled`` or ``timed_out``.

What runs in the child is the reviewed runtime plus the agent's declarative
specification. No user-authored code is executed.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import structlog
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.db.models.platform import AgentVersion, RevokedToken, RunApproval
from app.db.models.project import Project
from app.db.models.run import (
    ACTIVE_STATES,
    CANCELLED,
    FAILED,
    OPEN_STATES,
    PREPARING,
    QUEUED,
    RUNNING,
    SUCCEEDED,
    TERMINAL_STATES,
    TIMED_OUT,
    WAITING,
    Run,
    RunEvent,
)
from app.db.models.user import User
from app.db.session import affected_rows, get_sessionmaker
from app.errors import ApiError
from app.secrets import get_secrets_backend
from app.services import analytics, drafts, knowledge, model_gateway
from app.settings import get_settings

log = structlog.get_logger("execution")

WORKER_MODULE = "agent_generator.agent_runtime.worker"
MAX_FIELD_CHARS = 20_000
HEARTBEAT_SECONDS = 5.0
TICK_SECONDS = 0.2
SWEEP_SECONDS = 15.0

# Environment handed to the child. Everything else — every AG_* setting, database URL
# and credential of the API process — is withheld.
_ENV_ALLOWLIST = (
    "PATH",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "LANG",
    "LC_ALL",
    "TZ",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
)


# ── enqueue ──────────────────────────────────────────────────────────


async def enqueue_run(
    session: AsyncSession,
    user: User,
    agent: Project,
    version: AgentVersion,
    *,
    text: str,
    kind: str = "run",
    conversation_id: str | None = None,
    retry_of: str | None = None,
    dry_run: bool = False,
) -> Run:
    """Validate and queue a run. Raises :class:`ApiError` when it cannot be accepted.

    The run is pinned to ``version`` (its id is stored on the row and the worker loads the
    specification by that id), so it executes exactly that version even if the agent is
    edited while the run waits in the queue.
    """
    settings = get_settings()
    if settings.worker_mode == "off":
        raise ApiError(503, "execution_disabled", "Running agents is switched off on this server.")
    text = (text or "").strip()
    if not text:
        raise ApiError(422, "input_required", "Give the agent something to work on.")
    if len(text) > settings.max_input_chars:
        raise ApiError(
            413,
            "input_too_long",
            f"The input is longer than {settings.max_input_chars} characters.",
        )
    if not version.runnable:
        raise ApiError(
            409,
            "agent_not_runnable",
            "This agent can be exported but not run here. "
            + "; ".join(version.validation.get("errors", [])[:2]),
        )
    spec = json.loads(version.spec_json)
    model = str((spec.get("llm") or {}).get("model") or "").strip()
    if not model:
        raise ApiError(
            409, "model_not_configured", "This agent has no model. Choose one in its settings."
        )
    # Fails early (and clearly) if the connection is missing or no longer allowed.
    await model_gateway.resolve_connection(session, user.id, agent.connection_id)

    since = utcnow() - timedelta(days=1)
    today = (
        await session.execute(
            select(func.count())
            .select_from(Run)
            .where(Run.owner_id == user.id, Run.created_at >= since)
        )
    ).scalar_one()
    if today >= settings.max_runs_per_day:
        raise ApiError(
            429,
            "daily_run_limit",
            f"You have used today's {settings.max_runs_per_day} runs. Try again tomorrow.",
        )
    waiting = (
        await session.execute(
            select(func.count())
            .select_from(Run)
            .where(Run.owner_id == user.id, Run.status.in_(OPEN_STATES))
        )
    ).scalar_one()
    if waiting >= settings.max_queued_runs_per_user + settings.max_concurrent_runs_per_user:
        raise ApiError(
            429,
            "too_many_active_runs",
            "You already have runs in progress. Wait for one to finish.",
        )

    run = Run(
        project_id=agent.id,
        owner_id=user.id,
        version_id=version.id,
        status=QUEUED,
        kind=kind,
        conversation_id=conversation_id or (str(uuid4()) if kind == "chat" else None),
        prompt=text,
        model=model,
        connection_id=agent.connection_id,
        retry_of=retry_of,
        dry_run=dry_run,
    )
    session.add(run)
    await session.flush()
    session.add(_event_row(run.id, 1, "status", {"status": QUEUED}))
    analytics.record(session, "run_queued", user.id, {"kind": kind, "framework": agent.framework})
    return run


async def request_cancel(session: AsyncSession, run: Run) -> Run:
    """Cancel a run. Queued runs stop immediately; running ones are killed by their worker."""
    if run.status in TERMINAL_STATES:
        return run
    result = await session.execute(
        update(Run)
        .where(Run.id == run.id, Run.status.in_((QUEUED, "pending")))
        .values(
            status=CANCELLED,
            cancel_requested=True,
            finished_at=utcnow(),
            error_code="cancelled",
            error="Cancelled before it started.",
        )
    )
    if affected_rows(result):
        last = (
            await session.execute(select(func.max(RunEvent.seq)).where(RunEvent.run_id == run.id))
        ).scalar_one()
        session.add(_event_row(run.id, (last or 0) + 1, "status", {"status": CANCELLED}))
    else:
        await session.execute(update(Run).where(Run.id == run.id).values(cancel_requested=True))
    await session.flush()
    await session.refresh(run)
    return run


async def conversation_history(session: AsyncSession, run: Run) -> list[dict[str, str]]:
    if not run.conversation_id:
        return []
    stmt = (
        select(Run.prompt, Run.output)
        .where(
            Run.conversation_id == run.conversation_id,
            Run.project_id == run.project_id,
            Run.owner_id == run.owner_id,
            Run.status == SUCCEEDED,
            Run.id != run.id,
            Run.created_at <= run.created_at,
        )
        .order_by(Run.created_at)
    )
    history: list[dict[str, str]] = []
    for prompt, output in (await session.execute(stmt)).all():
        history.append({"role": "user", "content": prompt or ""})
        history.append({"role": "assistant", "content": output or ""})
    return history


# ── helpers ──────────────────────────────────────────────────────────


def _event_row(run_id: str, seq: int, kind: str, payload: dict[str, Any]) -> RunEvent:
    return RunEvent(
        run_id=run_id,
        seq=seq,
        kind=kind[:32],
        payload=payload,
        created_at=utcnow().isoformat(timespec="milliseconds") + "Z",
    )


def _clip(value: Any) -> Any:  # noqa: ANN401 — arbitrary JSON
    """Bound the size of anything stored in an event."""
    if isinstance(value, str):
        if len(value) > MAX_FIELD_CHARS:
            return value[:MAX_FIELD_CHARS] + f"… [{len(value) - MAX_FIELD_CHARS} more characters]"
        return value
    if isinstance(value, dict):
        return {str(k)[:200]: _clip(v) for k, v in list(value.items())[:200]}
    if isinstance(value, list):
        return [_clip(v) for v in value[:500]]
    if isinstance(value, bool | int | float) or value is None:
        return value
    return str(value)[:MAX_FIELD_CHARS]


def _child_env(workdir: Path) -> dict[str, str]:
    env = {key: os.environ[key] for key in _ENV_ALLOWLIST if key in os.environ}
    env.update({"HOME": str(workdir), "USERPROFILE": str(workdir), "TMPDIR": str(workdir)})
    env.update({"TEMP": str(workdir), "TMP": str(workdir)})
    return env


def _resource_limits(timeout: int, memory_mb: int) -> Any:  # noqa: ANN401 — preexec callable
    def apply() -> None:  # pragma: no cover - runs in the child, POSIX only
        if sys.platform != "win32":  # only installed as preexec_fn on POSIX
            import resource

            cpu = timeout + 30
            resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))
            resource.setrlimit(resource.RLIMIT_FSIZE, (64 * 1024 * 1024, 64 * 1024 * 1024))
            resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
            with contextlib.suppress(ValueError, OSError):
                resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
            if memory_mb > 0:
                limit = memory_mb * 1024 * 1024
                with contextlib.suppress(ValueError, OSError):
                    resource.setrlimit(resource.RLIMIT_AS, (limit, limit))

    return apply


def _spawn(spec_path: Path, workdir: Path, timeout: int, memory_mb: int) -> subprocess.Popen[str]:
    # -I: isolated mode (ignores PYTHON* variables, user site and the working directory).
    command = [
        sys.executable,
        "-I",
        "-u",
        "-X",
        "utf8",
        "-m",
        WORKER_MODULE,
        "--spec",
        str(spec_path),
    ]
    options: dict[str, Any] = {
        "stdin": subprocess.PIPE,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "cwd": str(workdir),
        "env": _child_env(workdir),
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
        "bufsize": 1,
    }
    if sys.platform != "win32":
        options["start_new_session"] = True
        options["preexec_fn"] = _resource_limits(timeout, memory_mb)
    else:
        options["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
    return subprocess.Popen(command, **options)  # noqa: S603 — fixed argv, no shell


def _kill(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    with contextlib.suppress(ProcessLookupError, PermissionError, OSError):
        if sys.platform != "win32":
            os.killpg(proc.pid, signal.SIGKILL)
        else:
            proc.kill()


def _write_line(proc: subprocess.Popen[str], payload: dict[str, Any]) -> bool:
    try:
        assert proc.stdin is not None
        proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
        proc.stdin.flush()
        return True
    except (BrokenPipeError, OSError, ValueError):
        return False


def _reap(proc: subprocess.Popen[str]) -> int | None:
    try:
        return proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        _kill(proc)
        with contextlib.suppress(subprocess.TimeoutExpired):
            return proc.wait(timeout=5)
    return None


def _prepare_workdir(spec_json: str) -> tuple[Path, Path]:
    workdir = Path(tempfile.mkdtemp(prefix="ag-run-"))
    spec_path = workdir / "agent.spec.json"
    spec_path.write_text(spec_json, encoding="utf-8")
    return workdir, spec_path


@dataclass
class _Control:
    """Live state of one executing run."""

    run_id: str
    proc: subprocess.Popen[str] | None = None
    shutdown: bool = False
    seq: int = 1
    buffer: list[tuple[str, dict[str, Any]]] = field(default_factory=list)
    usage: dict[str, Any] | None = None
    pending_approvals: dict[str, float] = field(default_factory=dict)
    waited_seconds: float = 0.0


@dataclass
class _Outcome:
    status: str
    error_code: str | None = None
    error: str | None = None
    output: str | None = None
    result: dict[str, Any] | None = None


class Supervisor:
    """Claims queued runs and executes each in its own child process."""

    def __init__(self, worker_id: str | None = None) -> None:
        self.worker_id = worker_id or f"{os.getpid()}-{uuid4().hex[:8]}"
        self._controls: dict[str, _Control] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._wake = asyncio.Event()
        self._stopping = False
        self._loop_task: asyncio.Task[None] | None = None
        self._last_sweep = 0.0
        self._last_cleanup = 0.0
        self.started_at = time.monotonic()

    # lifecycle --------------------------------------------------------
    async def start(self) -> None:
        if self._loop_task is None:
            self._stopping = False
            self._loop_task = asyncio.create_task(self.run_forever(), name="run-supervisor")

    async def stop(self, timeout: float = 15.0) -> None:  # noqa: ASYNC109 — a join deadline
        self._stopping = True
        for control in self._controls.values():
            control.shutdown = True
        self._wake.set()
        tasks = [t for t in (*self._tasks.values(), self._loop_task) if t is not None]
        if tasks:
            _, pending = await asyncio.wait(tasks, timeout=timeout)
            for task in pending:
                task.cancel()
        self._loop_task = None

    def nudge(self) -> None:
        self._wake.set()

    @property
    def active_runs(self) -> int:
        return len(self._tasks)

    @property
    def running(self) -> bool:
        return self._loop_task is not None and not self._loop_task.done()

    async def run_forever(self) -> None:
        log.info("supervisor.start", worker_id=self.worker_id)
        while not self._stopping:
            try:
                now = time.monotonic()
                if now - self._last_sweep >= SWEEP_SECONDS:
                    self._last_sweep = now
                    await self._sweep()
                await self._claim()
            except Exception:
                log.exception("supervisor.loop_error")
            self._wake.clear()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), timeout=0.5)
        log.info("supervisor.stop", worker_id=self.worker_id)

    # queue ------------------------------------------------------------
    async def _claim(self) -> None:
        settings = get_settings()
        capacity = settings.max_concurrent_runs - len(self._tasks)
        if capacity <= 0:
            return
        async with get_sessionmaker()() as session:
            queued = (
                await session.execute(
                    select(Run.id, Run.owner_id)
                    .where(Run.status.in_((QUEUED, "pending")), Run.version_id.is_not(None))
                    .order_by(Run.created_at)
                    .limit(100)
                )
            ).all()
            if not queued:
                return
            active = dict(
                (
                    await session.execute(
                        select(Run.owner_id, func.count())
                        .where(Run.status.in_(ACTIVE_STATES))
                        .group_by(Run.owner_id)
                    )
                ).all()
            )
            for run_id, owner_id in queued:
                if capacity <= 0:
                    break
                if active.get(owner_id, 0) >= settings.max_concurrent_runs_per_user:
                    continue
                claimed = await session.execute(
                    update(Run)
                    .where(Run.id == run_id, Run.status.in_((QUEUED, "pending")))
                    .values(status=PREPARING, worker_id=self.worker_id, heartbeat_at=utcnow())
                )
                await session.commit()
                if not affected_rows(claimed):
                    continue  # another supervisor got it
                active[owner_id] = active.get(owner_id, 0) + 1
                capacity -= 1
                control = _Control(run_id=run_id)
                self._controls[run_id] = control
                self._tasks[run_id] = asyncio.create_task(
                    self._execute(control), name=f"run-{run_id}"
                )

    async def _sweep(self) -> None:
        """Fail runs whose worker disappeared; prune expired bookkeeping."""
        settings = get_settings()
        cutoff = utcnow() - timedelta(seconds=settings.worker_stale_seconds)
        async with get_sessionmaker()() as session:
            lost = (
                (
                    await session.execute(
                        select(Run.id).where(
                            Run.status.in_(ACTIVE_STATES),
                            (Run.heartbeat_at.is_(None)) | (Run.heartbeat_at < cutoff),
                        )
                    )
                )
                .scalars()
                .all()
            )
            for run_id in lost:
                if run_id in self._controls:
                    continue
                await self._finish(
                    session,
                    run_id,
                    _Outcome(
                        FAILED,
                        "worker_lost",
                        "The worker running this agent stopped unexpectedly. Run it again.",
                    ),
                )
            now = time.monotonic()
            if now - self._last_cleanup >= 3600 or self._last_cleanup == 0.0:
                self._last_cleanup = now
                await session.execute(
                    delete(RevokedToken).where(RevokedToken.expires_at < utcnow())
                )
                await drafts.cleanup(session)
                if settings.retention_days > 0:
                    old = utcnow() - timedelta(days=settings.retention_days)
                    await session.execute(
                        delete(Run).where(Run.status.in_(TERMINAL_STATES), Run.created_at < old)
                    )
            await session.commit()

    # one run ----------------------------------------------------------
    async def _execute(self, control: _Control) -> None:
        try:
            await self._run(control)
        except ApiError as exc:
            await self._finish_new_session(control, _Outcome(FAILED, exc.code, exc.message))
        except Exception:
            log.exception("run.internal_error", run_id=control.run_id)
            await self._finish_new_session(
                control,
                _Outcome(
                    FAILED,
                    "internal_error",
                    "The run could not be completed because of an internal error.",
                ),
            )
        finally:
            if control.proc is not None:
                _kill(control.proc)
            self._controls.pop(control.run_id, None)
            self._tasks.pop(control.run_id, None)
            self._wake.set()

    async def _run(self, control: _Control) -> Path | None:
        settings = get_settings()
        run_id = control.run_id
        workdir: Path | None = None
        try:
            async with get_sessionmaker()() as session:
                run = await session.get(Run, run_id)
                if run is None:
                    return None
                version = await session.get(AgentVersion, run.version_id)
                if version is None:
                    raise ApiError(
                        409, "version_not_found", "The agent version for this run no longer exists."
                    )
                spec = json.loads(version.spec_json)
                control.seq = (
                    await session.execute(
                        select(func.max(RunEvent.seq)).where(RunEvent.run_id == run_id)
                    )
                ).scalar_one() or 0
                connection = await model_gateway.resolve_connection(
                    session, run.owner_id, run.connection_id
                )
                history = await conversation_history(session, run) if run.kind == "chat" else []
                secrets = get_secrets_backend()
                env = {
                    record.key: value
                    for record in await secrets.list(run.project_id)
                    if (value := await secrets.get(run.project_id, record.key)) is not None
                }
                if settings.allow_private_tool_urls:
                    env["AGENT_ALLOW_PRIVATE_NETWORK"] = "1"
                run_dir, spec_path = await asyncio.to_thread(_prepare_workdir, version.spec_json)
                workdir = run_dir
                job: dict[str, Any] = {
                    "input": run.prompt or "",
                    "history": history,
                    "llm": {
                        "base_url": connection.base_url,
                        "model": run.model,
                        "api_key": connection.api_key,
                        "timeout": settings.model_request_timeout_seconds,
                    },
                    "env": env,
                    "tool_mode": "auto",
                    "approvals": True,
                    "dry_run": bool(run.dry_run),
                }
                if (spec.get("knowledge") or {}).get("enabled"):
                    index_path, files_dir = await knowledge.materialize(
                        session, run.project_id, run_dir
                    )
                    job["knowledge_index"] = index_path
                    job["files_dir"] = files_dir
                limit = int((spec.get("limits") or {}).get("timeout_seconds") or 300)
                timeout = max(5, min(limit, settings.run_timeout_seconds_max))
                owner_id, kind = run.owner_id, run.kind
                await session.execute(
                    update(Run)
                    .where(Run.id == run_id)
                    .values(status=RUNNING, started_at=utcnow(), heartbeat_at=utcnow())
                )
                control.seq += 1
                session.add(_event_row(run_id, control.seq, "status", {"status": RUNNING}))
                await session.commit()

            outcome = await self._supervise(control, job, spec_path, run_dir, timeout)
            async with get_sessionmaker()() as session:
                await self._flush(session, control)
                finished = await self._finish(
                    session, run_id, outcome, usage=control.usage, seq=control.seq
                )
                if finished:
                    analytics.record(
                        session, "run_finished", owner_id, {"status": outcome.status, "kind": kind}
                    )
                await session.commit()
            return workdir
        finally:
            if workdir is not None:
                await asyncio.to_thread(shutil.rmtree, workdir, True)

    async def _supervise(
        self,
        control: _Control,
        job: dict[str, Any],
        spec_path: Path,
        workdir: Path,
        timeout: int,  # noqa: ASYNC109 — the run's wall-clock budget, enforced below
    ) -> _Outcome:
        settings = get_settings()
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[str | None] = asyncio.Queue()
        stderr_tail: deque[str] = deque(maxlen=40)
        proc = await asyncio.to_thread(_spawn, spec_path, workdir, timeout, settings.run_memory_mb)
        control.proc = proc

        def pump_stdout() -> None:
            try:
                assert proc.stdout is not None
                for line in proc.stdout:
                    loop.call_soon_threadsafe(queue.put_nowait, line)
            except (ValueError, OSError):
                pass
            finally:
                with contextlib.suppress(RuntimeError):
                    loop.call_soon_threadsafe(queue.put_nowait, None)

        def pump_stderr() -> None:
            with contextlib.suppress(ValueError, OSError):
                assert proc.stderr is not None
                for line in proc.stderr:
                    stderr_tail.append(line.rstrip()[:500])

        threading.Thread(
            target=pump_stdout, daemon=True, name=f"run-out-{control.run_id[:8]}"
        ).start()
        threading.Thread(
            target=pump_stderr, daemon=True, name=f"run-err-{control.run_id[:8]}"
        ).start()

        if not await asyncio.to_thread(_write_line, proc, job):
            _kill(proc)
            await asyncio.to_thread(_reap, proc)
            log.error(
                "run.worker_start_failed", run_id=control.run_id, stderr=list(stderr_tail)[-5:]
            )
            return _Outcome(
                FAILED, "worker_start_failed", "The agent process could not be started."
            )
        job.clear()  # drop credentials from this process as soon as they are handed over

        started = time.monotonic()
        last_heartbeat = started
        last_flush = started
        last_control_check = 0.0
        final: _Outcome | None = None
        stop_reason: _Outcome | None = None

        while True:
            try:
                line = await asyncio.wait_for(queue.get(), timeout=TICK_SECONDS)
            except TimeoutError:
                line = ""
            if line is None:
                break
            if line:
                event = self._parse(line)
                if event is not None:
                    terminal = await self._handle_event(control, event)
                    if terminal is not None:
                        final = terminal
            now = time.monotonic()

            if control.buffer and (now - last_flush >= TICK_SECONDS or len(control.buffer) >= 50):
                last_flush = now
                async with get_sessionmaker()() as session:
                    await self._flush(session, control)
                    await session.commit()

            if stop_reason is None and now - last_control_check >= 0.4:
                last_control_check = now
                if control.shutdown:
                    stop_reason = _Outcome(
                        FAILED,
                        "worker_shutdown",
                        "The server stopped while this agent was running. Run it again.",
                    )
                else:
                    async with get_sessionmaker()() as session:
                        if await self._cancel_requested(session, control.run_id):
                            stop_reason = _Outcome(CANCELLED, "cancelled", "Cancelled.")
                        elif control.pending_approvals:
                            await self._deliver_approvals(session, control, proc, now)
                        if now - last_heartbeat >= HEARTBEAT_SECONDS:
                            last_heartbeat = now
                            await session.execute(
                                update(Run)
                                .where(Run.id == control.run_id)
                                .values(heartbeat_at=utcnow(), usage=control.usage)
                            )
                        await session.commit()
                if stop_reason is None:
                    waiting_now = sum(now - since for since in control.pending_approvals.values())
                    active = now - started - control.waited_seconds - waiting_now
                    if active > timeout:
                        stop_reason = _Outcome(
                            TIMED_OUT,
                            "timed_out",
                            f"The run exceeded its time limit of {timeout} seconds.",
                        )
                if stop_reason is not None:
                    _kill(proc)

        code = await asyncio.to_thread(_reap, proc)
        if stop_reason is not None:
            return stop_reason
        if final is not None:
            return final
        log.error(
            "run.worker_crashed",
            run_id=control.run_id,
            exit_code=code,
            stderr=list(stderr_tail)[-10:],
        )
        return _Outcome(FAILED, "worker_crashed", "The agent process stopped unexpectedly.")

    @staticmethod
    def _parse(line: str) -> dict[str, Any] | None:
        try:
            event = json.loads(line)
        except ValueError:
            return None
        if not isinstance(event, dict) or not isinstance(event.get("type"), str):
            return None
        return event

    async def _handle_event(self, control: _Control, event: dict[str, Any]) -> _Outcome | None:
        kind = event.pop("type")
        if kind == "status":
            return None  # the supervisor is the only source of run status
        payload = _clip(event)
        if kind == "token":
            last = control.buffer[-1] if control.buffer else None
            if last and last[0] == "token" and last[1].get("task_id") == payload.get("task_id"):
                last[1]["text"] = str(last[1].get("text", "")) + str(payload.get("text", ""))
            else:
                control.buffer.append((kind, payload))
            return None
        control.buffer.append((kind, payload))
        if kind == "usage":
            control.usage = {
                k: payload.get(k)
                for k in (
                    "prompt_tokens",
                    "completion_tokens",
                    "total_tokens",
                    "model_calls",
                    "measured",
                )
            }
        elif kind == "approval_request":
            request_id = str(payload.get("approval_id") or "")
            control.pending_approvals[request_id] = time.monotonic()
            async with get_sessionmaker()() as session:
                await self._flush(session, control)
                session.add(
                    RunApproval(
                        run_id=control.run_id,
                        request_id=request_id[:64],
                        tool=str(payload.get("tool") or "")[:64],
                        task_id=(
                            str(payload.get("task_id"))[:64] if payload.get("task_id") else None
                        ),
                        arguments=payload.get("arguments")
                        if isinstance(payload.get("arguments"), dict)
                        else {},
                    )
                )
                await session.execute(
                    update(Run)
                    .where(Run.id == control.run_id, Run.status == RUNNING)
                    .values(status=WAITING)
                )
                control.seq += 1
                session.add(_event_row(control.run_id, control.seq, "status", {"status": WAITING}))
                await session.commit()
        elif kind == "approval_decision":
            since = control.pending_approvals.pop(str(payload.get("approval_id") or ""), None)
            if since is not None:
                control.waited_seconds += time.monotonic() - since
            if not control.pending_approvals:
                async with get_sessionmaker()() as session:
                    await self._flush(session, control)
                    await session.execute(
                        update(Run)
                        .where(Run.id == control.run_id, Run.status == WAITING)
                        .values(status=RUNNING)
                    )
                    control.seq += 1
                    session.add(
                        _event_row(control.run_id, control.seq, "status", {"status": RUNNING})
                    )
                    await session.commit()
        elif kind == "result":
            if isinstance(payload.get("usage"), dict):
                control.usage = payload["usage"]
            return _Outcome(
                SUCCEEDED,
                output=str(payload.get("output") or ""),
                result={
                    "citations": payload.get("citations") or [],
                    "task_outputs": payload.get("task_outputs") or {},
                    "tool_calls": payload.get("tool_calls") or 0,
                },
            )
        elif kind == "error":
            return _Outcome(
                FAILED,
                str(payload.get("code") or "run_failed")[:64],
                str(payload.get("message") or "The run failed.")[:2000],
            )
        return None

    async def _deliver_approvals(
        self, session: AsyncSession, control: _Control, proc: subprocess.Popen[str], now: float
    ) -> None:
        settings = get_settings()
        rows = (
            (
                await session.execute(
                    select(RunApproval).where(
                        RunApproval.run_id == control.run_id, RunApproval.delivered.is_(False)
                    )
                )
            )
            .scalars()
            .all()
        )
        for row in rows:
            since = control.pending_approvals.get(row.request_id)
            if row.status == "pending":
                if since is None or now - since < settings.approval_timeout_seconds:
                    continue
                row.status = "expired"
                row.reason = "No decision was made in time."
                row.decided_at = utcnow()
            decision = {
                "approval_id": row.request_id,
                "approved": row.status == "approved",
                "reason": row.reason or "",
            }
            await asyncio.to_thread(_write_line, proc, decision)
            row.delivered = True

    @staticmethod
    async def _cancel_requested(session: AsyncSession, run_id: str) -> bool:
        flag = (
            await session.execute(select(Run.cancel_requested).where(Run.id == run_id))
        ).scalar_one_or_none()
        return bool(flag)

    async def _flush(self, session: AsyncSession, control: _Control) -> None:
        if not control.buffer:
            return
        pending, control.buffer = control.buffer, []
        for kind, payload in pending:
            control.seq += 1
            session.add(_event_row(control.run_id, control.seq, kind, payload))
        await session.flush()

    async def _finish_new_session(self, control: _Control, outcome: _Outcome) -> None:
        try:
            async with get_sessionmaker()() as session:
                control.seq = (
                    await session.execute(
                        select(func.max(RunEvent.seq)).where(RunEvent.run_id == control.run_id)
                    )
                ).scalar_one() or control.seq
                control.buffer.clear()
                await self._finish(
                    session, control.run_id, outcome, usage=control.usage, seq=control.seq
                )
                await session.commit()
        except Exception:
            log.exception("run.finish_failed", run_id=control.run_id)

    @staticmethod
    async def _finish(
        session: AsyncSession,
        run_id: str,
        outcome: _Outcome,
        *,
        usage: dict[str, Any] | None = None,
        seq: int | None = None,
    ) -> bool:
        """Move a run to its terminal state exactly once. Returns False if it already ended."""
        values: dict[str, Any] = {
            "status": outcome.status,
            "finished_at": utcnow(),
            "error_code": outcome.error_code,
            "error": outcome.error,
            "output": outcome.output,
            "result": outcome.result,
        }
        if usage is not None:
            values["usage"] = usage
        result = await session.execute(
            update(Run).where(Run.id == run_id, Run.status.not_in(TERMINAL_STATES)).values(**values)
        )
        if not affected_rows(result):
            return False
        # Unanswered approvals cannot be acted on any more.
        await session.execute(
            update(RunApproval)
            .where(RunApproval.run_id == run_id, RunApproval.status == "pending")
            .values(status="expired", decided_at=utcnow(), reason="The run ended.", delivered=True)
        )
        if seq is None:
            seq = (
                await session.execute(
                    select(func.max(RunEvent.seq)).where(RunEvent.run_id == run_id)
                )
            ).scalar_one() or 0
        payload: dict[str, Any] = {"status": outcome.status}
        if outcome.error_code:
            payload.update(code=outcome.error_code, message=outcome.error)
        session.add(_event_row(run_id, seq + 1, "status", payload))
        log.info(
            "run.finished", run_id=run_id, status=outcome.status, error_code=outcome.error_code
        )
        return True


_supervisor: Supervisor | None = None


def get_supervisor() -> Supervisor | None:
    return _supervisor


def set_supervisor(supervisor: Supervisor | None) -> None:
    global _supervisor
    _supervisor = supervisor


def nudge() -> None:
    """Tell the embedded supervisor that new work is queued (no-op for external workers)."""
    if _supervisor is not None:
        _supervisor.nudge()
