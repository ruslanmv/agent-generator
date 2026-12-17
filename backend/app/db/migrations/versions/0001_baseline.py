"""Baseline: the pre-1.0 schema.

Databases created before migrations existed already contain these tables (they were
made with ``create_all``), so every statement here is conditional. Running this on
such a database only records the revision.

Revision ID: 0001
Revises:
"""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def _timestamps() -> list[sa.Column[Any]]:
    return [
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    ]


def upgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())

    if "users" not in existing:
        op.create_table(
            "users",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("provider", sa.String(16), nullable=False),
            sa.Column("provider_user_id", sa.String(64), nullable=False),
            sa.Column("username", sa.String(128), nullable=False),
            sa.Column("email", sa.String(320), nullable=True),
            sa.Column("avatar_url", sa.String(512), nullable=True),
            sa.Column("role", sa.String(16), nullable=False),
            *_timestamps(),
            sa.UniqueConstraint("provider", "provider_user_id", name="provider_identity"),
        )

    if "projects" not in existing:
        op.create_table(
            "projects",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "owner_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE", name="fk_projects_owner_id_users"),
                nullable=False,
            ),
            sa.Column("name", sa.String(128), nullable=False),
            sa.Column("description", sa.Text(), nullable=True),
            sa.Column("framework", sa.String(32), nullable=False),
            sa.Column("hyperscaler", sa.String(16), nullable=True),
            sa.Column("pattern", sa.String(16), nullable=True),
            sa.Column("model", sa.String(64), nullable=True),
            sa.Column("state", sa.JSON(), nullable=True),
            sa.Column("visibility", sa.String(16), nullable=False),
            *_timestamps(),
        )
        op.create_index("ix_projects_owner_id", "projects", ["owner_id"])
        op.create_index("ix_projects_owner_updated", "projects", ["owner_id", "updated_at"])

    if "project_files" not in existing:
        op.create_table(
            "project_files",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "project_id",
                sa.String(36),
                sa.ForeignKey(
                    "projects.id", ondelete="CASCADE", name="fk_project_files_project_id_projects"
                ),
                nullable=False,
            ),
            sa.Column("path", sa.String(512), nullable=False),
            sa.Column("content", sa.Text(), nullable=False),
            *_timestamps(),
        )
        op.create_index("ix_project_files_project_id", "project_files", ["project_id"])
        op.create_index(
            "ix_project_files_project_path", "project_files", ["project_id", "path"], unique=True
        )

    if "runs" not in existing:
        op.create_table(
            "runs",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "project_id",
                sa.String(36),
                sa.ForeignKey(
                    "projects.id", ondelete="CASCADE", name="fk_runs_project_id_projects"
                ),
                nullable=False,
            ),
            sa.Column(
                "owner_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE", name="fk_runs_owner_id_users"),
                nullable=False,
            ),
            sa.Column("status", sa.String(16), nullable=False),
            sa.Column("prompt", sa.Text(), nullable=True),
            sa.Column("error", sa.Text(), nullable=True),
            *_timestamps(),
        )
        op.create_index("ix_runs_project_id", "runs", ["project_id"])
        op.create_index("ix_runs_project_created", "runs", ["project_id", "created_at"])

    if "run_events" not in existing:
        op.create_table(
            "run_events",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "run_id",
                sa.String(36),
                sa.ForeignKey("runs.id", ondelete="CASCADE", name="fk_run_events_run_id_runs"),
                nullable=False,
            ),
            sa.Column("seq", sa.Integer(), nullable=False),
            sa.Column("kind", sa.String(16), nullable=False),
            sa.Column("payload", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.String(40), nullable=False),
        )
        op.create_index("ix_run_events_run_id", "run_events", ["run_id"])
        op.create_index("ix_run_events_run_seq", "run_events", ["run_id", "seq"], unique=True)

    if "audit_events" not in existing:
        op.create_table(
            "audit_events",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "actor_id",
                sa.String(36),
                sa.ForeignKey(
                    "users.id", ondelete="SET NULL", name="fk_audit_events_actor_id_users"
                ),
                nullable=True,
            ),
            sa.Column("actor_username", sa.String(128), nullable=True),
            sa.Column("method", sa.String(8), nullable=False),
            sa.Column("path", sa.String(512), nullable=False),
            sa.Column("status_code", sa.Integer(), nullable=False),
            sa.Column("request_id", sa.String(36), nullable=True),
            sa.Column("ip", sa.String(64), nullable=True),
            sa.Column("user_agent", sa.String(512), nullable=True),
            *_timestamps(),
        )
        op.create_index("ix_audit_events_actor_id", "audit_events", ["actor_id"])
        op.create_index("ix_audit_events_actor_created", "audit_events", ["actor_id", "created_at"])


def downgrade() -> None:
    for table in ("audit_events", "run_events", "runs", "project_files", "projects", "users"):
        op.drop_table(table)
