"""Studio support: the framework catalogue and generation preview.

``GET /api/v1/frameworks`` lists every framework the creation wizard shows, with what this
server really does with it: ``run`` (generated and runnable here), ``export`` (generated
for export only) or ``unavailable`` (no generator in this release). Nothing is listed as
supported because an older catalogue mentioned it.

``POST /api/v1/agents/preview`` renders a specification exactly as ``POST /api/v1/agents``
would — same validation, same generator, same canonical hash — and returns the files and
static compatibility checks without storing anything.
"""

from __future__ import annotations

import asyncio
import json
from typing import Annotated, Literal

from agent_generator.agent_runtime.tools import TOOL_CATALOG
from agent_generator.application.runtime_project import RUNNABLE_FRAMEWORK, spec_hash
from agent_generator.domain.capability_matrix import CAPABILITY_MATRIX
from agent_generator.domain.project_spec import FrameworkChoice, ProjectSpec
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.db.models.user import User
from app.errors import ApiError
from app.security.deps import get_current_user
from app.security.ratelimit import limiter
from app.services import agents as agent_service
from app.settings import get_settings

router = APIRouter(prefix="/api/v1", tags=["studio"])

CurrentUser = Annotated[User, Depends(get_current_user)]

Support = Literal["run", "export", "unavailable"]
Philosophy = Literal["graph", "pipeline", "brainstorm", "data", "declarative"]

#: Previews larger than this are refused rather than truncated (a partial preview would
#: misrepresent what is generated).
MAX_PREVIEW_BYTES = 2_000_000

_CLOUDS = ["aws", "azure", "gcp", "ibm", "on_prem"]
_CONTAINER_NOTE = (
    "The exported project is a standard Python package with a Dockerfile, so it can be "
    "deployed wherever containers run. Deployment to each cloud is not tested by this server."
)


class FrameworkEntry(BaseModel):
    #: Catalogue id. For generated frameworks this equals the specification's framework value.
    id: str
    #: The ProjectSpec ``framework`` value, or ``None`` when no generator exists.
    spec_id: str | None
    name: str
    vendor: str
    philosophy: Philosophy
    summary: str
    risk: str
    support: Support
    #: Why the framework does not run here (``export``) or is not offered (``unavailable``).
    reason: str | None = None
    #: Artifact modes the generator supports (``code_only``, ``yaml_only``, ``code_and_yaml``).
    artifact_modes: list[str] = Field(default_factory=list)
    tool_templates: bool = False
    mcp_wrapper: bool = False
    #: Where the generated artifact can be deployed, and on what basis.
    clouds: list[str] = Field(default_factory=list)
    cloud_note: str = ""


class PatternEntry(BaseModel):
    id: str
    name: str
    summary: str
    #: ``available`` patterns are structures the specification expresses and the runtime
    #: executes; ``unavailable`` ones are explained, not offered.
    available: bool
    reason: str | None = None


class FrameworksOut(BaseModel):
    frameworks: list[FrameworkEntry]
    patterns: list[PatternEntry]
    runnable_framework: str


def _modes(fw: FrameworkChoice) -> list[str]:
    caps = CAPABILITY_MATRIX.get(fw.value, {})
    return [m for m in ("code_only", "yaml_only", "code_and_yaml") if caps.get(m)]


def _generated(
    fw: FrameworkChoice,
    *,
    name: str,
    vendor: str,
    philosophy: Philosophy,
    summary: str,
    risk: str,
    clouds: list[str] | None = None,
    cloud_note: str = _CONTAINER_NOTE,
) -> FrameworkEntry:
    caps = CAPABILITY_MATRIX.get(fw.value, {})
    runs_here = fw == RUNNABLE_FRAMEWORK
    return FrameworkEntry(
        id=fw.value,
        spec_id=fw.value,
        name=name,
        vendor=vendor,
        philosophy=philosophy,
        summary=summary,
        risk=risk,
        support="run" if runs_here else "export",
        reason=None
        if runs_here
        else (
            f"Generates a {name} project to run in your own environment. This server runs "
            f"{RUNNABLE_FRAMEWORK.value} agents only."
        ),
        artifact_modes=_modes(fw),
        tool_templates=bool(caps.get("tool_templates")),
        # The runnable project is the agent runtime itself; it has no MCP wrapper option.
        mcp_wrapper=bool(caps.get("mcp_wrapper")) and not runs_here,
        clouds=clouds if clouds is not None else list(_CLOUDS),
        cloud_note=cloud_note,
    )


def _unavailable(
    id_: str, *, name: str, vendor: str, philosophy: Philosophy, summary: str, risk: str
) -> FrameworkEntry:
    return FrameworkEntry(
        id=id_,
        spec_id=None,
        name=name,
        vendor=vendor,
        philosophy=philosophy,
        summary=summary,
        risk=risk,
        support="unavailable",
        reason=f"No {name} generator exists in this release. Choose another framework.",
    )


def framework_catalogue() -> list[FrameworkEntry]:
    entries = [
        _generated(
            FrameworkChoice.LANGGRAPH,
            name="LangGraph",
            vendor="LangChain",
            philosophy="graph",
            summary="Explicit task graph; independent steps run in parallel and a step waits "
            "for all of its prerequisites.",
            risk="Every transition is modelled up front, so open-ended exploration needs care.",
        ),
        _generated(
            FrameworkChoice.CREWAI,
            name="CrewAI",
            vendor="CrewAI",
            philosophy="pipeline",
            summary="Role-based crews of agents working through a list of tasks.",
            risk="Hand-offs are mostly linear; limited self-correction between tasks.",
        ),
        _generated(
            FrameworkChoice.CREWAI_FLOW,
            name="CrewAI Flow",
            vendor="CrewAI",
            philosophy="graph",
            summary="Event-driven flow with named steps.",
            risk="Newer API with fewer community recipes.",
        ),
        _generated(
            FrameworkChoice.REACT,
            name="ReAct",
            vendor="Community",
            philosophy="brainstorm",
            summary="Reason → act → observe loop around tools.",
            risk="Loops need explicit limits to terminate.",
        ),
        _generated(
            FrameworkChoice.WATSONX_ORCHESTRATE,
            name="watsonx Orchestrate",
            vendor="IBM",
            philosophy="declarative",
            summary="Agent definition (YAML) for import into IBM watsonx Orchestrate.",
            risk="Runs only inside an IBM watsonx Orchestrate tenant; import is not verified "
            "against a live tenant by this server.",
            clouds=["ibm"],
            cloud_note="The artifact is imported into the IBM watsonx Orchestrate service.",
        ),
        _unavailable(
            "autogen",
            name="AutoGen",
            vendor="Microsoft",
            philosophy="brainstorm",
            summary="Conversational agents that write, critique and revise together.",
            risk="Conversations can drift or loop without supervision.",
        ),
        _unavailable(
            "strands",
            name="AWS Strands",
            vendor="AWS",
            philosophy="pipeline",
            summary="Model-driven agents from the AWS Strands Agents SDK.",
            risk="AWS-centric tooling.",
        ),
        _unavailable(
            "llamaindex",
            name="LlamaIndex",
            vendor="LlamaIndex",
            philosophy="data",
            summary="Data-centric agents over retrieval pipelines.",
            risk="Strong at retrieval; multi-step tool use needs extra design.",
        ),
        _unavailable(
            "custom",
            name="Custom template",
            vendor="Agent Generator",
            philosophy="declarative",
            summary="Your own declarative project template.",
            risk="Custom templates must stay declarative; arbitrary code is never executed.",
        ),
    ]
    return entries


def pattern_catalogue() -> list[PatternEntry]:
    return [
        PatternEntry(
            id="single",
            name="Single agent",
            summary="One agent, one task, reasoning with its tools until it can answer.",
            available=True,
        ),
        PatternEntry(
            id="sequential",
            name="Sequential pipeline",
            summary="Each task starts when the previous one finishes and receives its output.",
            available=True,
        ),
        PatternEntry(
            id="parallel",
            name="Parallel, then merge",
            summary="Independent tasks run at the same time; a final task combines their outputs.",
            available=True,
        ),
        PatternEntry(
            id="supervisor",
            name="Supervisor",
            summary="A lead agent decides at run time which worker handles each step.",
            available=False,
            reason="Tasks run in the order their dependencies define; choosing workers at run "
            "time is not implemented.",
        ),
        PatternEntry(
            id="group_chat",
            name="Group chat",
            summary="Agents discuss freely until they agree.",
            available=False,
            reason="Free-form multi-agent conversation is not implemented.",
        ),
    ]


@router.get("/frameworks", response_model=FrameworksOut)
async def frameworks() -> FrameworksOut:
    """Framework and orchestration-pattern catalogue for the creation wizard."""
    return FrameworksOut(
        frameworks=framework_catalogue(),
        patterns=pattern_catalogue(),
        runnable_framework=RUNNABLE_FRAMEWORK.value,
    )


# ── preview ──────────────────────────────────────────────────────────


class PreviewIn(BaseModel):
    spec: ProjectSpec


class PreviewFileOut(BaseModel):
    path: str
    language: str
    size: int
    content: str


class PreviewCheckOut(BaseModel):
    area: str
    status: Literal["ok", "warn", "err"]
    message: str


class PreviewOut(BaseModel):
    #: sha256 of the canonical specification — the hash version 1 will have if created as is.
    spec_hash: str
    runnable: bool
    errors: list[str]
    warnings: list[str]
    files: list[PreviewFileOut]
    manifest: dict[str, object]
    #: Static checks of the combination (no network, no model call).
    checks: list[PreviewCheckOut]


_DISPLAY_NAMES = {
    "langgraph": "LangGraph",
    "crewai": "CrewAI",
    "crewai_flow": "CrewAI Flow",
    "react": "ReAct",
    "watsonx_orchestrate": "watsonx Orchestrate",
}
_MODE_NAMES = {"code_only": "Code", "yaml_only": "YAML", "code_and_yaml": "Code + YAML"}


def _language(path: str) -> str:
    for suffix, name in (
        (".py", "python"),
        (".md", "markdown"),
        (".json", "json"),
        (".toml", "toml"),
        (".yaml", "yaml"),
        (".yml", "yaml"),
        (".txt", "text"),
        ("Dockerfile", "dockerfile"),
    ):
        if path.endswith(suffix):
            return name
    return "text"


def static_checks(spec: ProjectSpec) -> list[PreviewCheckOut]:
    """Facts about the combination, derived from the engine's own tables."""
    checks: list[PreviewCheckOut] = []
    fw = spec.framework
    caps = CAPABILITY_MATRIX.get(fw.value, {})
    name = _DISPLAY_NAMES.get(fw.value, fw.value)
    if fw == RUNNABLE_FRAMEWORK:
        checks.append(PreviewCheckOut(area="Framework", status="ok", message=f"{name} runs here."))
    else:
        checks.append(
            PreviewCheckOut(
                area="Framework",
                status="warn",
                message=f"{name} is generated for export only; it cannot run on this server.",
            )
        )
    mode = spec.artifact_mode.value
    if caps.get(mode):
        checks.append(
            PreviewCheckOut(
                area="Artifacts",
                status="ok",
                message=f"{_MODE_NAMES.get(mode, mode)} artifacts are supported.",
            )
        )
    else:
        supported = ", ".join(_MODE_NAMES.get(m, m) for m in _modes(fw)) or "none"
        checks.append(
            PreviewCheckOut(
                area="Artifacts",
                status="err",
                message=f"{name} does not support {_MODE_NAMES.get(mode, mode)} artifacts; "
                f"supported: {supported}.",
            )
        )
    if spec.runtime.mcp_wrapper:
        status: Literal["ok", "warn", "err"]
        if fw == RUNNABLE_FRAMEWORK:
            status, message = (
                "warn",
                "The runnable project does not include an MCP wrapper; this setting has no "
                "effect for agents that run here.",
            )
        elif caps.get("mcp_wrapper"):
            status, message = "ok", "An MCP wrapper is generated."
        else:
            status, message = "err", f"{name} cannot generate an MCP wrapper."
        checks.append(PreviewCheckOut(area="MCP wrapper", status=status, message=message))
    if spec.tools:
        if caps.get("tool_templates"):
            checks.append(
                PreviewCheckOut(
                    area="Tools",
                    status="ok",
                    message=f"{len(spec.tools)} tool(s) are generated into the project.",
                )
            )
        else:
            checks.append(
                PreviewCheckOut(
                    area="Tools",
                    status="warn",
                    message=f"{name} artifacts do not include tool code; tools must be "
                    "provided by the target platform.",
                )
            )
        unknown = [t.template for t in spec.tools if t.template not in TOOL_CATALOG]
        if unknown and fw == RUNNABLE_FRAMEWORK:
            checks.append(
                PreviewCheckOut(
                    area="Tools",
                    status="err",
                    message="Not in the reviewed tool catalogue: " + ", ".join(sorted(unknown)),
                )
            )
    overrides = [a.id for a in spec.agents if a.llm_override]
    if overrides:
        checks.append(
            PreviewCheckOut(
                area="Model",
                status="warn",
                message="Per-agent model overrides are kept in the specification but the runtime "
                "uses the project model for every agent: " + ", ".join(overrides),
            )
        )
    return checks


@router.post("/agents/preview", response_model=PreviewOut)
async def preview(body: PreviewIn, user: CurrentUser) -> PreviewOut:
    """Generate the project for a specification without saving it.

    Uses the same generation as creating an agent, so ``spec_hash`` and the files are what
    version 1 would contain. Validation failures are returned as errors, not hidden.
    """
    limiter.check(f"preview:{user.id}", get_settings().rate_limit_plan_per_minute)
    checks = static_checks(body.spec)
    try:
        generated = await asyncio.to_thread(agent_service.generate_blocking, body.spec)
    except ApiError as exc:
        if exc.code not in {"spec_not_runnable", "generation_failed"}:
            raise
        details = exc.details if isinstance(exc.details, dict) else {}
        errors = [str(e) for e in details.get("errors") or [exc.message]]
        warnings = [str(w) for w in details.get("warnings") or []]
        return PreviewOut(
            spec_hash=spec_hash(body.spec),
            runnable=False,
            errors=errors,
            warnings=warnings,
            files=[],
            manifest={},
            checks=checks,
        )
    total = sum(len(content.encode("utf-8")) for content in generated.files.values())
    if total > MAX_PREVIEW_BYTES:
        raise ApiError(
            413,
            "preview_too_large",
            f"The generated project is {total} bytes; previews are limited to "
            f"{MAX_PREVIEW_BYTES} bytes. Create the agent and open its files instead.",
        )
    files = [
        PreviewFileOut(
            path=path, language=_language(path), size=len(content.encode("utf-8")), content=content
        )
        for path, content in sorted(generated.files.items())
    ]
    manifest = json.loads(json.dumps(generated.manifest, default=str))
    return PreviewOut(
        spec_hash=generated.spec_hash,
        runnable=generated.runnable,
        errors=list(generated.validation.get("errors") or []),
        warnings=list(generated.validation.get("warnings") or []),
        files=files,
        manifest=manifest,
        checks=checks,
    )
