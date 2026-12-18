"""v0.3.0 MCP gateway (M1): drafts, human approvals and idempotency records.

Additive: three new tables, nothing existing changes.

Revision ID: 0003_mcp_drafts
Revises: 0003_test_lab
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0003_mcp_drafts"
down_revision = "0003_test_lab"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "agent_drafts",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column(
            "owner_id",
            sa.String(36),
            sa.ForeignKey("users.id", ondelete="CASCADE", name="fk_agent_drafts_owner_id_users"),
            nullable=False,
        ),
        sa.Column("spec_json", sa.Text(), nullable=False),
        sa.Column("spec_hash", sa.String(80), nullable=False),
        sa.Column("planner", sa.String(16), nullable=False),
        sa.Column("provenance", sa.JSON(), nullable=False),
        sa.Column("connection_id", sa.String(36), nullable=True),
        sa.Column("template_id", sa.String(64), nullable=True),
        sa.Column("validation", sa.JSON(), nullable=False),
        sa.Column("state", sa.String(24), nullable=False),
        sa.Column("agent_id", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_agent_drafts_owner_created", "agent_drafts", ["owner_id", "created_at"])
    op.create_index("ix_agent_drafts_expires_at", "agent_drafts", ["expires_at"])

    op.create_table(
        "draft_approvals",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("ref_hash", sa.String(64), nullable=False),
        sa.Column(
            "owner_id",
            sa.String(36),
            sa.ForeignKey("users.id", ondelete="CASCADE", name="fk_draft_approvals_owner_id_users"),
            nullable=False,
        ),
        sa.Column(
            "draft_id",
            sa.String(64),
            sa.ForeignKey(
                "agent_drafts.id",
                ondelete="CASCADE",
                name="fk_draft_approvals_draft_id_agent_drafts",
            ),
            nullable=False,
        ),
        sa.Column("spec_hash", sa.String(80), nullable=False),
        sa.Column("operation", sa.String(32), nullable=False),
        sa.Column("policy_version", sa.String(32), nullable=False),
        sa.Column("approved_via", sa.String(16), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("consumed_at", sa.DateTime(), nullable=True),
        sa.UniqueConstraint("ref_hash", name="uq_draft_approvals_ref_hash"),
    )
    op.create_index("ix_draft_approvals_draft_id", "draft_approvals", ["draft_id"])
    op.create_index("ix_draft_approvals_expires_at", "draft_approvals", ["expires_at"])
    op.create_index(
        "ix_draft_approvals_owner_created", "draft_approvals", ["owner_id", "created_at"]
    )

    op.create_table(
        "idempotency_records",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "owner_id",
            sa.String(36),
            sa.ForeignKey(
                "users.id", ondelete="CASCADE", name="fk_idempotency_records_owner_id_users"
            ),
            nullable=False,
        ),
        sa.Column("operation", sa.String(32), nullable=False),
        sa.Column("key", sa.String(128), nullable=False),
        sa.Column("request_hash", sa.String(80), nullable=False),
        sa.Column("response", sa.JSON(), nullable=False),
        sa.Column("resource_id", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("owner_id", "operation", "key", name="owner_operation_key"),
    )
    op.create_index("ix_idempotency_records_expires_at", "idempotency_records", ["expires_at"])


def downgrade() -> None:
    op.drop_table("idempotency_records")
    op.drop_table("draft_approvals")
    op.drop_table("agent_drafts")
