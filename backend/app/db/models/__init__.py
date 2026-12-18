"""ORM models. Import sub-modules to register tables on Base.metadata."""

from app.db.models.account import PersonalTemplate, UserPreferences
from app.db.models.audit import AuditEvent
from app.db.models.consent import AgentDraft, DraftApproval, IdempotencyRecord
from app.db.models.platform import (
    AgentVersion,
    KnowledgeFile,
    ProductEvent,
    ProviderConnection,
    RevokedToken,
    RunApproval,
    StoredSecret,
)
from app.db.models.project import Project, ProjectFile
from app.db.models.run import Run, RunEvent
from app.db.models.test_case import TestCase
from app.db.models.user import User

__all__ = [
    "AgentDraft",
    "AgentVersion",
    "AuditEvent",
    "DraftApproval",
    "IdempotencyRecord",
    "KnowledgeFile",
    "PersonalTemplate",
    "ProductEvent",
    "Project",
    "ProjectFile",
    "ProviderConnection",
    "RevokedToken",
    "Run",
    "RunApproval",
    "RunEvent",
    "StoredSecret",
    "TestCase",
    "User",
    "UserPreferences",
]
