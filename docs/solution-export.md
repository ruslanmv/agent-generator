# Review an offline support export

This Python-only import path accepts one reviewed LM-025 support bundle.
Keep the operator's immutable owner, tenant, agent version, model, base
commit, archive and manifest digests and reader mapping outside user input.
Verify the upstream review and detached signature before supplying Review.
Only a version owned by the caller is eligible.

Two solution tool IDs bind explicitly to local catalog templates.

| Solution reference | Runtime template | Boundary |
| --- | --- | --- |
| pdf_reader | knowledge_search | Owner-provided tenant index with page locators |
| sql_query | query_table | Isolated local CSV with a read-only aggregate |

These mappings require explicit approval. They do not connect to a remote
database, install the catalog artifacts or fetch arbitrary PDFs. Both tools
must remain local and read-only in TOOL_CATALOG. The model endpoint must
also be isolated by the runner. An exported project cannot enforce provider
egress on its own.

Use preview to obtain a ProjectSpec. Compare its spec_hash with a separate
review of that exact version before calling export_project. A mismatch
requires a new version and review. The return value contains the ordinary
project files and a separate handoff scope including the approved base,
lock references, acceptance IDs and allowed implementation files. The
import_receipt function supplies the Builder consumer report. Publishing,
provider credentials and changing version pointers are outside this path.

Run `bash scripts/dev/test.sh engine`. The paired CI job uses pinned
Definitions, Designer and Builder checkouts and runs the same policy and
ticket checks against the platform and the generated runtime with a
scripted loopback model. These results test execution and permissions
only. Remove the optional import to roll back. Existing versions stay intact.
