"""Test Lab: saved test cases and dry runs.

Additive: a ``test_cases`` table and a ``runs.dry_run`` flag (default false, so every
existing run keeps its meaning).

Revision ID: 0003_test_lab
Revises: 0003_publish_pin
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0003_test_lab"
down_revision = "0003_publish_pin"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("runs") as batch:
        batch.add_column(
            sa.Column("dry_run", sa.Boolean(), server_default=sa.false(), nullable=False)
        )

    op.create_table(
        "test_cases",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "agent_id",
            sa.String(36),
            sa.ForeignKey(
                "projects.id", ondelete="CASCADE", name="fk_test_cases_agent_id_projects"
            ),
            nullable=False,
        ),
        sa.Column(
            "owner_id",
            sa.String(36),
            sa.ForeignKey("users.id", ondelete="CASCADE", name="fk_test_cases_owner_id_users"),
            nullable=False,
        ),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("input", sa.Text(), nullable=False),
        sa.Column("assertions", sa.JSON(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("source", sa.String(16), server_default="manual", nullable=False),
        sa.Column("last_run_id", sa.String(36), nullable=True),
        sa.Column("last_result", sa.JSON(), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_test_cases_agent_id", "test_cases", ["agent_id"])


def downgrade() -> None:
    op.drop_index("ix_test_cases_agent_id", table_name="test_cases")
    op.drop_table("test_cases")
    with op.batch_alter_table("runs") as batch:
        batch.drop_column("dry_run")
