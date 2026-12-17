"""Privacy-respecting product analytics.

Records *that* something happened (an agent was created, a run finished) with a few
enumerated properties. Prompts, outputs, file names, URLs and credentials are never
recorded. Switch off with ``AG_PRODUCT_ANALYTICS=false``.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.platform import ProductEvent
from app.settings import get_settings

#: Property keys that may be stored. Anything else is dropped.
ALLOWED_PROPS = frozenset(
    {"kind", "framework", "status", "planner", "template", "target", "auth", "result", "count"}
)


def record(
    session: AsyncSession, name: str, user_id: str | None, props: dict[str, Any] | None = None
) -> None:
    """Queue an event on ``session`` (written when the caller commits)."""
    if not get_settings().product_analytics:
        return
    clean = {
        key: (value if isinstance(value, bool | int) else str(value)[:64])
        for key, value in (props or {}).items()
        if key in ALLOWED_PROPS and value is not None
    }
    session.add(ProductEvent(name=name[:64], user_id=user_id, props=clean))
