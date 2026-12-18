"""Universal MCP gateway (v0.3.0) — an adapter over the platform services.

MCP tools call the same application services as the REST API (``app.services``),
with an explicit authenticated :class:`~app.mcp.principal.Principal`. Identity is
never read from tool arguments.

Layout:

* ``principal``, ``errors``, ``schemas``, ``tools``, ``guard``, ``mount`` — no MCP SDK
  import; the backend imports these freely.
* ``server`` (the SDK ``Server`` and tool listing) and ``transport`` (Streamable HTTP)
  import the official MCP Python SDK, an optional dependency
  (``pip install 'agent-generator-backend[mcp]'``). They are imported only when
  ``AG_MCP_ENABLED=true`` and the deployment is eligible.

Milestone M1 serves ``/mcp`` only for the local single-user deployment
(``AG_AUTH_MODE=local``) and only to loopback clients. See
``docs/roadmap/v0.3.0/adr/``.
"""
