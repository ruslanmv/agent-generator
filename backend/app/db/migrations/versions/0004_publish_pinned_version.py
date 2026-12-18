"""Pin the version a published API endpoint serves.

Adds ``projects.published_version_id``. Publishing records the version it pins; calls with
the publish key run exactly that version until the owner publishes again. Rows published
before this revision keep a NULL pin and are reported as following the current version.

Revision ID: 0003_publish_pin
Revises: 0003_account_data
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0003_publish_pin"
down_revision = "0003_account_data"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("projects") as batch:
        batch.add_column(sa.Column("published_version_id", sa.String(36), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("projects") as batch:
        batch.drop_column("published_version_id")
