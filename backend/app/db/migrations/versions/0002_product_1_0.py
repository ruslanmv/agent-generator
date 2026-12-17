"""Agent Generator 1.0: versions, durable runs, knowledge, providers, secrets.

Additive: existing users, projects and runs are kept.

Revision ID: 0002
Revises: 0001
"""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def _timestamps() -> list[sa.Column[Any]]:
    return [
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    ]


def upgrade() -> None:
    with op.batch_alter_table("users") as batch:
        batch.add_column(sa.Column("password_hash", sa.String(255), nullable=True))
        batch.add_column(
            sa.Column("token_version", sa.Integer(), server_default="0", nullable=False)
        )
        batch.add_column(
            sa.Column("disabled", sa.Boolean(), server_default=sa.false(), nullable=False)
        )

    with op.batch_alter_table("projects") as batch:
        batch.alter_column("model", existing_type=sa.String(64), type_=sa.String(128))
        batch.add_column(sa.Column("current_version_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("connection_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("template_id", sa.String(64), nullable=True))
        batch.add_column(sa.Column("publish_key_hash", sa.String(64), nullable=True))
        batch.add_column(sa.Column("publish_key_hint", sa.String(16), nullable=True))
        batch.add_column(sa.Column("published_at", sa.DateTime(), nullable=True))

    op.create_table(
        "agent_versions",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "agent_id",
            sa.String(36),
            sa.ForeignKey(
                "projects.id", ondelete="CASCADE", name="fk_agent_versions_agent_id_projects"
            ),
            nullable=False,
        ),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("spec_json", sa.Text(), nullable=False),
        sa.Column("spec_hash", sa.String(80), nullable=False),
        sa.Column("files", sa.JSON(), nullable=False),
        sa.Column("manifest", sa.JSON(), nullable=False),
        sa.Column("validation", sa.JSON(), nullable=False),
        sa.Column("runnable", sa.Boolean(), nullable=False),
        sa.Column("engine_version", sa.String(32), nullable=False),
        sa.Column("runtime_version", sa.String(32), nullable=False),
        sa.Column("planner", sa.String(16), nullable=True),
        sa.Column("note", sa.String(280), nullable=True),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("agent_id", "number", name="agent_number"),
    )
    op.create_index("ix_agent_versions_agent_id", "agent_versions", ["agent_id"])

    with op.batch_alter_table("runs") as batch:
        batch.alter_column("status", existing_type=sa.String(16), type_=sa.String(32))
        batch.add_column(sa.Column("version_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("kind", sa.String(16), server_default="run", nullable=False))
        batch.add_column(sa.Column("conversation_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("model", sa.String(128), nullable=True))
        batch.add_column(sa.Column("connection_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("output", sa.Text(), nullable=True))
        batch.add_column(sa.Column("result", sa.JSON(), nullable=True))
        batch.add_column(sa.Column("usage", sa.JSON(), nullable=True))
        batch.add_column(sa.Column("error_code", sa.String(64), nullable=True))
        batch.add_column(sa.Column("retry_of", sa.String(36), nullable=True))
        batch.add_column(
            sa.Column("cancel_requested", sa.Boolean(), server_default=sa.false(), nullable=False)
        )
        batch.add_column(sa.Column("worker_id", sa.String(64), nullable=True))
        batch.add_column(sa.Column("heartbeat_at", sa.DateTime(), nullable=True))
        batch.add_column(sa.Column("started_at", sa.DateTime(), nullable=True))
        batch.add_column(sa.Column("finished_at", sa.DateTime(), nullable=True))
        batch.create_foreign_key(
            "fk_runs_version_id_agent_versions",
            "agent_versions",
            ["version_id"],
            ["id"],
            ondelete="CASCADE",
        )
        batch.create_index("ix_runs_status", ["status"])
        batch.create_index("ix_runs_owner_created", ["owner_id", "created_at"])
        batch.create_index("ix_runs_conversation", ["conversation_id"])

    with op.batch_alter_table("run_events") as batch:
        batch.alter_column("kind", existing_type=sa.String(16), type_=sa.String(32))

    # Runs that were in flight under the old in-process engine can never finish.
    op.execute(
        "UPDATE runs SET status = 'failed', error_code = 'worker_lost', "
        "error = 'Interrupted by an upgrade.' WHERE status IN ('pending', 'running')"
    )

    op.create_table(
        "provider_connections",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "owner_id",
            sa.String(36),
            sa.ForeignKey(
                "users.id", ondelete="CASCADE", name="fk_provider_connections_owner_id_users"
            ),
            nullable=False,
        ),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("base_url", sa.String(512), nullable=False),
        sa.Column("default_model", sa.String(128), nullable=True),
        sa.Column("has_key", sa.Boolean(), nullable=False),
        sa.Column("last_test", sa.JSON(), nullable=True),
        *_timestamps(),
    )
    op.create_index("ix_provider_connections_owner_id", "provider_connections", ["owner_id"])

    op.create_table(
        "stored_secrets",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("scope", sa.String(80), nullable=False),
        sa.Column("key", sa.String(128), nullable=False),
        sa.Column("ciphertext", sa.Text(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        *_timestamps(),
        sa.UniqueConstraint("scope", "key", name="scope_key"),
    )
    op.create_index("ix_stored_secrets_scope", "stored_secrets", ["scope"])

    op.create_table(
        "knowledge_files",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "agent_id",
            sa.String(36),
            sa.ForeignKey(
                "projects.id", ondelete="CASCADE", name="fk_knowledge_files_agent_id_projects"
            ),
            nullable=False,
        ),
        sa.Column(
            "owner_id",
            sa.String(36),
            sa.ForeignKey("users.id", ondelete="CASCADE", name="fk_knowledge_files_owner_id_users"),
            nullable=False,
        ),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("chunk_count", sa.Integer(), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.Column("chunks", sa.JSON(), nullable=False),
        *_timestamps(),
    )
    op.create_index("ix_knowledge_files_agent_id", "knowledge_files", ["agent_id"])
    op.create_index(
        "ix_knowledge_files_agent_created", "knowledge_files", ["agent_id", "created_at"]
    )

    op.create_table(
        "run_approvals",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "run_id",
            sa.String(36),
            sa.ForeignKey("runs.id", ondelete="CASCADE", name="fk_run_approvals_run_id_runs"),
            nullable=False,
        ),
        sa.Column("request_id", sa.String(64), nullable=False),
        sa.Column("tool", sa.String(64), nullable=False),
        sa.Column("task_id", sa.String(64), nullable=True),
        sa.Column("arguments", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("reason", sa.String(500), nullable=True),
        sa.Column("decided_by", sa.String(36), nullable=True),
        sa.Column("delivered", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("decided_at", sa.DateTime(), nullable=True),
    )
    op.create_index("ix_run_approvals_run_id", "run_approvals", ["run_id"])

    op.create_table(
        "product_events",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("name", sa.String(64), nullable=False),
        sa.Column(
            "user_id",
            sa.String(36),
            sa.ForeignKey("users.id", ondelete="CASCADE", name="fk_product_events_user_id_users"),
            nullable=True,
        ),
        sa.Column("props", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_product_events_user_id", "product_events", ["user_id"])
    op.create_index("ix_product_events_name_created", "product_events", ["name", "created_at"])

    op.create_table(
        "revoked_tokens",
        sa.Column("jti", sa.String(36), primary_key=True),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_revoked_tokens_expires_at", "revoked_tokens", ["expires_at"])


def downgrade() -> None:
    for table in (
        "revoked_tokens",
        "product_events",
        "run_approvals",
        "knowledge_files",
        "stored_secrets",
        "provider_connections",
    ):
        op.drop_table(table)
    with op.batch_alter_table("runs") as batch:
        batch.drop_index("ix_runs_conversation")
        batch.drop_index("ix_runs_owner_created")
        batch.drop_index("ix_runs_status")
        batch.drop_constraint("fk_runs_version_id_agent_versions", type_="foreignkey")
        for column in (
            "finished_at",
            "started_at",
            "heartbeat_at",
            "worker_id",
            "cancel_requested",
            "retry_of",
            "error_code",
            "usage",
            "result",
            "output",
            "connection_id",
            "model",
            "conversation_id",
            "kind",
            "version_id",
        ):
            batch.drop_column(column)
    op.drop_table("agent_versions")
    with op.batch_alter_table("projects") as batch:
        for column in (
            "published_at",
            "publish_key_hint",
            "publish_key_hash",
            "template_id",
            "connection_id",
            "current_version_id",
        ):
            batch.drop_column(column)
    with op.batch_alter_table("users") as batch:
        for column in ("disabled", "token_version", "password_hash"):
            batch.drop_column(column)
