"""Who is calling an MCP tool.

A :class:`Principal` is established by the transport *before* any tool runs, from
something the server verified — never from tool arguments:

* M1 (implemented): the local single-user deployment. The loopback guard has accepted
  the request, and the principal is the built-in local user.
* M2 (NOT IMPLEMENTED): an OAuth 2.1 access token validated for this resource
  (issuer, audience, expiry, scopes), mapped through an explicit account link
  (issuer + subject) to an internal user.
"""

from __future__ import annotations

from dataclasses import dataclass

#: Scopes the M1 tools require. ``agents:run`` and ``agents:publish`` are reserved
#: for milestones M3/M5 and granted to nobody yet.
SCOPE_READ = "agents:read"
SCOPE_PLAN = "agents:plan"
SCOPE_WRITE = "agents:write"
SCOPE_EXPORT = "agents:export"
M1_SCOPES = frozenset({SCOPE_READ, SCOPE_PLAN, SCOPE_WRITE, SCOPE_EXPORT})
RESERVED_SCOPES = frozenset({"agents:run", "agents:publish"})


@dataclass(frozen=True)
class Principal:
    #: Internal user id. Every service call is scoped to it.
    user_id: str
    #: The connected client. ``local`` in M1; the OAuth client id in M2.
    client_id: str
    scopes: frozenset[str]
    #: How the principal was established (``local-http``, ``in-process``).
    via: str

    def allows(self, scope: str | None) -> bool:
        return scope is None or scope in self.scopes


def local_principal(user_id: str) -> Principal:
    """The local deployment's single user, after the loopback guard accepted the call."""
    return Principal(user_id=user_id, client_id="local", scopes=M1_SCOPES, via="local-http")
