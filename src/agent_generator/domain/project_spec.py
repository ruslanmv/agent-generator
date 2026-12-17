"""Canonical project specification — the single source of truth."""

from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field, model_validator


class FrameworkChoice(str, Enum):
    CREWAI = "crewai"
    CREWAI_FLOW = "crewai_flow"
    LANGGRAPH = "langgraph"
    REACT = "react"
    WATSONX_ORCHESTRATE = "watsonx_orchestrate"


class ArtifactMode(str, Enum):
    CODE_ONLY = "code_only"
    YAML_ONLY = "yaml_only"
    CODE_AND_YAML = "code_and_yaml"


class OutputTier(str, Enum):
    STARTER = "starter"
    PRODUCTION = "production"


class AgentSpec(BaseModel):
    id: str = Field(..., description="Unique agent identifier (snake_case).")
    role: str = Field(..., description="Agent role name.")
    goal: str = Field(..., description="What this agent tries to achieve.")
    backstory: str = Field(default="", description="Background context for the agent.")
    tools: list[str] = Field(default_factory=list, description="Tool IDs this agent can use.")
    llm_override: Optional[str] = Field(default=None, description="Optional model override.")


class TaskSpec(BaseModel):
    id: str = Field(..., description="Unique task identifier (snake_case).")
    description: str = Field(..., description="What this task does.")
    agent_id: str = Field(..., description="ID of the agent responsible.")
    expected_output: str = Field(..., description="What the task should produce.")
    depends_on: list[str] = Field(default_factory=list, description="IDs of prerequisite tasks.")


class ToolSpec(BaseModel):
    id: str = Field(..., description="Unique tool identifier.")
    template: str = Field(..., description="Tool catalog template key.")
    inputs: dict[str, str] = Field(default_factory=dict, description="Template variable overrides.")


class LLMSpec(BaseModel):
    provider: str = Field(default="watsonx")
    model: str = Field(default="meta-llama/llama-3-3-70b-instruct")
    temperature: float = Field(default=0.0, ge=0.0, le=2.0)
    max_tokens: int = Field(
        default=1024, ge=16, le=32768, description="Upper bound on tokens per model reply."
    )


class RuntimeSpec(BaseModel):
    serve_api: bool = Field(default=False)
    mcp_wrapper: bool = Field(default=False)
    mcp_port: int = Field(default=8080, ge=1, le=65535)
    healthcheck_path: str = Field(default="/health")


class KnowledgeSpec(BaseModel):
    """How the agent uses documents the owner attached to it."""

    enabled: bool = Field(default=False, description="Attach the knowledge base to the agent.")
    top_k: int = Field(default=4, ge=1, le=20, description="Passages returned per search.")


class MemorySpec(BaseModel):
    """Conversation memory carried between turns of one conversation."""

    conversation: bool = Field(default=True, description="Send prior turns to the model.")
    max_turns: int = Field(default=20, ge=0, le=200, description="Prior turns kept in context.")


class PermissionsSpec(BaseModel):
    """What the agent is allowed to do. Enforced by the runtime, not the model."""

    network: bool = Field(default=False, description="Allow tools that reach the network.")
    external_write: bool = Field(
        default=False,
        description="Allow tools that change something outside the agent (send, post, write).",
    )
    require_approval: list[str] = Field(
        default_factory=list,
        description="Tool IDs that always wait for a human decision before they run.",
    )


class LimitsSpec(BaseModel):
    """Execution budget. Prevents runaway loops and unbounded spend."""

    max_steps: int = Field(default=8, ge=1, le=50, description="Model turns per task.")
    max_tool_calls: int = Field(default=16, ge=0, le=200, description="Tool calls per run.")
    timeout_seconds: int = Field(default=300, ge=5, le=3600, description="Wall-clock limit.")


class ProjectSpec(BaseModel):
    """Canonical specification for a multi-agent project."""

    name: str = Field(
        ...,
        description="Project slug (kebab-case).",
        pattern=r"^[a-z0-9][a-z0-9-]*$",
    )
    version: str = Field(default="1.0", description="Schema version.")
    template_tier: OutputTier = Field(default=OutputTier.PRODUCTION)
    metadata: dict[str, str] = Field(default_factory=dict)
    description: str = Field(..., max_length=500)
    framework: FrameworkChoice
    artifact_mode: ArtifactMode = Field(default=ArtifactMode.CODE_ONLY)
    llm: LLMSpec = Field(default_factory=LLMSpec)
    agents: list[AgentSpec] = Field(..., min_length=1)
    tasks: list[TaskSpec] = Field(..., min_length=1)
    tools: list[ToolSpec] = Field(default_factory=list)
    runtime: RuntimeSpec = Field(default_factory=RuntimeSpec)
    # ── Runnable-agent profile (additive; every field has a safe default) ──
    instructions: str = Field(
        default="",
        max_length=8000,
        description="Standing instructions (system prompt) every agent in the project follows.",
    )
    knowledge: KnowledgeSpec = Field(default_factory=KnowledgeSpec)
    memory: MemorySpec = Field(default_factory=MemorySpec)
    permissions: PermissionsSpec = Field(default_factory=PermissionsSpec)
    limits: LimitsSpec = Field(default_factory=LimitsSpec)

    @model_validator(mode="after")
    def validate_references(self) -> "ProjectSpec":
        agent_ids = {a.id for a in self.agents}
        task_ids = {t.id for t in self.tasks}
        tool_ids = {t.id for t in self.tools}

        for task in self.tasks:
            if task.agent_id not in agent_ids:
                raise ValueError(f"Task '{task.id}' references unknown agent '{task.agent_id}'")
            for dep in task.depends_on:
                if dep not in task_ids:
                    raise ValueError(f"Task '{task.id}' depends on unknown task '{dep}'")

        for agent in self.agents:
            for tool_id in agent.tools:
                if tool_id not in tool_ids:
                    raise ValueError(f"Agent '{agent.id}' references unknown tool '{tool_id}'")

        for tool_id in self.permissions.require_approval:
            if tool_id not in tool_ids:
                raise ValueError(f"Approval is required for unknown tool '{tool_id}'")

        return self
