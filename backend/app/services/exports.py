"""Build the download of an agent version — shared by the REST export and MCP.

The pure format builders live in :mod:`app.services.export_formats`; this module loads
what they need (the stored version and, when asked for, the document index) and checks
the options. Output is deterministic: the same version, format and options always give
byte-identical bytes, so the SHA-256 identifies the download. Secrets are never included;
documents only when explicitly asked for.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.platform import AgentVersion
from app.db.models.project import Project
from app.errors import ApiError
from app.services import export_formats, knowledge
from app.services.export_formats import ExportFormat, StoredProject


@dataclass(frozen=True)
class ExportArchive:
    filename: str
    data: bytes
    media_type: str
    format: ExportFormat
    #: Hash of the approved specification the download was generated from.
    spec_hash: str
    version: int
    #: Number of files in the download (1 for a notebook).
    file_count: int
    includes_knowledge: bool

    @property
    def sha256(self) -> str:
        return "sha256:" + hashlib.sha256(self.data).hexdigest()


def stored_project(row: AgentVersion) -> StoredProject:
    """The parts of a stored version (loaded with its files) that the builders need."""
    spec = json.loads(row.spec_json)
    return StoredProject(
        root=str(spec.get("name") or "agent"),
        number=row.number,
        spec_hash=row.spec_hash,
        framework=str(spec.get("framework") or ""),
        runnable=row.runnable,
        files=dict(row.files),
        manifest=dict(row.manifest or {}),
    )


def render(
    project: StoredProject,
    fmt: ExportFormat,
    extra: dict[str, bytes],
    license_id: str | None,
) -> tuple[bytes, int]:
    """Blocking: ``project`` in ``fmt`` and its file count.

    Raises :class:`export_formats.FormatUnavailable` with the reason.
    """
    if fmt == "colab":
        return export_formats.colab_notebook(project).encode("utf-8"), 1
    entries: dict[str, bytes] = {path: text.encode("utf-8") for path, text in project.files.items()}
    if fmt == "vscode":
        entries.update(
            {
                path: text.encode("utf-8")
                for path, text in export_formats.vscode_files(project).items()
            }
        )
    elif fmt == "hf_space":
        port, reason = export_formats.http_port(project)
        if port is None:
            raise export_formats.FormatUnavailable("no_http_server", reason or "No HTTP server.")
        entries["README.md"] = export_formats.hf_space_readme(project, port, license_id).encode(
            "utf-8"
        )
    entries.update(extra)
    return export_formats.zip_bytes(project.root, entries), len(entries)


async def knowledge_entries(session: AsyncSession, agent_id: str) -> dict[str, bytes]:
    """The document index (and CSV files, which the data tools read) for a ZIP download."""
    extra: dict[str, bytes] = {}
    index = await knowledge.build_index(session, agent_id)
    payload = {"version": 1, "chunks": [chunk.__dict__ for chunk in index.chunks]}
    extra["knowledge/index.json"] = json.dumps(payload, ensure_ascii=False, indent=1).encode(
        "utf-8"
    )
    for file in await knowledge._ready_files(session, agent_id, with_data=True):
        if file.filename.lower().endswith(".csv"):
            extra[f"knowledge/files/{file.filename}"] = file.data
    return extra


async def build_export(
    session: AsyncSession,
    agent: Project,
    version: AgentVersion,
    *,
    fmt: ExportFormat = "zip",
    include_knowledge: bool = False,
    license_id: str | None = None,
) -> ExportArchive:
    """``version`` (loaded with its files) in ``fmt``. The caller checks ownership."""
    if include_knowledge and fmt == "colab":
        raise ApiError(
            422,
            "format_not_supported",
            "Documents are not bundled into notebooks. Download the ZIP to include them.",
        )
    if license_id is not None and fmt != "hf_space":
        raise ApiError(
            422, "format_not_supported", "A licence can only be set for the hf_space format."
        )
    project = stored_project(version)
    extra = await knowledge_entries(session, agent.id) if include_knowledge else {}
    try:
        data, count = await asyncio.to_thread(render, project, fmt, extra, license_id)
    except export_formats.FormatUnavailable as exc:
        raise ApiError(exc.status, exc.code, exc.message) from exc
    return ExportArchive(
        filename=export_formats.filename(project, fmt),
        data=data,
        media_type=export_formats.media_type(fmt),
        format=fmt,
        spec_hash=version.spec_hash,
        version=version.number,
        file_count=count,
        includes_knowledge=include_knowledge,
    )


async def build_archive(
    session: AsyncSession,
    agent: Project,
    version: AgentVersion,
    *,
    include_knowledge: bool = False,
) -> ExportArchive:
    """The project ZIP of ``version`` — what MCP's export tool and the default download give."""
    return await build_export(
        session, agent, version, fmt="zip", include_knowledge=include_knowledge
    )
