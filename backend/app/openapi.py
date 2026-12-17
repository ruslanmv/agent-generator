"""Print the API contract: ``python -m app.openapi > ../frontend/openapi.json``.

The web app's TypeScript types are generated from this document (``npm run gen:api``),
so the frontend and backend cannot drift apart silently.
"""

from __future__ import annotations

import json
import sys

from app.main import create_app


def main() -> None:
    document = json.dumps(create_app().openapi(), indent=2, ensure_ascii=False) + "\n"
    # Always UTF-8, whatever the console encoding (Windows defaults to a code page).
    sys.stdout.buffer.write(document.encode("utf-8"))


if __name__ == "__main__":
    main()
