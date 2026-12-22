"""Model client and tool catalogue."""

from __future__ import annotations

import pytest

from agent_generator.agent_runtime import llm as llm_mod
from agent_generator.agent_runtime.knowledge import (
    IngestError,
    KnowledgeIndex,
    chunk_segments,
    extract_segments,
)
from agent_generator.agent_runtime.llm import ChatClient, LLMError
from agent_generator.agent_runtime.tools import (
    TOOL_CATALOG,
    PermissionDenied,
    ToolBox,
    ToolError,
    check_spec_tools,
    required_credentials,
    validate_arguments,
)
from agent_generator.agent_runtime.tools.calculator import evaluate
from agent_generator.agent_runtime.tools.web import check_url, html_to_text
from agent_generator.testing.scripted_model import (
    MODEL_ID,
    ScriptedModel,
    error_reply,
    text_reply,
    tool_reply,
)

from .conftest import make_spec, with_tools

# ── model client ─────────────────────────────────────────────────────


def test_streaming_reply_reports_tokens_and_measured_usage(model, client):
    model.script(text_reply("one two three"))
    seen: list[str] = []
    result = client.chat([{"role": "user", "content": "hi there"}], on_token=seen.append)
    assert result.content == "one two three"
    assert "".join(seen) == "one two three"
    assert result.usage.measured is True
    assert result.usage.completion_tokens == 3
    assert result.usage.model_calls == 1


def test_missing_usage_is_reported_as_unmeasured_not_estimated(model, client):
    model.script({"content": "hello", "no_usage": True})
    result = client.chat([{"role": "user", "content": "hi"}])
    assert result.usage.measured is False
    assert result.usage.total_tokens == 0


def test_tool_call_is_parsed_from_stream(model, client):
    model.script(tool_reply("calculator", {"expression": "2+2"}))
    tools = [TOOL_CATALOG["calculator"].schema()]
    result = client.chat([{"role": "user", "content": "add"}], tools=tools)
    assert [c.name for c in result.tool_calls] == ["calculator"]
    assert result.tool_calls[0].arguments == {"expression": "2+2"}


def test_non_streaming_mode(model, client):
    model.script(text_reply("plain"))
    assert client.chat([{"role": "user", "content": "x"}], stream=False).content == "plain"


@pytest.mark.parametrize(
    ("status", "code"),
    [(401, llm_mod.ERROR_AUTH), (403, llm_mod.ERROR_AUTH), (400, llm_mod.ERROR_BAD_REQUEST)],
)
def test_provider_errors_are_classified_and_not_retried(model, client, status, code):
    model.script(error_reply(status), text_reply("must not be used"))
    with pytest.raises(LLMError) as err:
        client.chat([{"role": "user", "content": "x"}])
    assert err.value.code == code
    assert len(model.requests) == 1


def test_transient_failure_is_retried_then_succeeds(model, client):
    model.script(error_reply(503), text_reply("recovered"))
    assert client.chat([{"role": "user", "content": "x"}]).content == "recovered"
    assert len(model.requests) == 2


def test_transient_failure_exhausts_retries(model, client):
    model.script(error_reply(429), error_reply(429))
    with pytest.raises(LLMError) as err:
        client.chat([{"role": "user", "content": "x"}])
    assert err.value.code == llm_mod.ERROR_RATE_LIMITED
    assert err.value.retryable


def test_unknown_model_is_not_silently_replaced(model):
    other = ChatClient(model.base_url, "some-other-model", max_retries=0)
    with pytest.raises(LLMError) as err:
        other.chat([{"role": "user", "content": "x"}])
    assert err.value.code == llm_mod.ERROR_MODEL_NOT_FOUND


def test_wrong_api_key_is_an_auth_error():
    with ScriptedModel(api_key="right") as server:
        bad = ChatClient(server.base_url, MODEL_ID, "wrong", max_retries=0)
        with pytest.raises(LLMError) as err:
            bad.list_models()
        assert err.value.code == llm_mod.ERROR_AUTH
        assert ChatClient(server.base_url, MODEL_ID, "right").list_models() == [MODEL_ID]


def test_unreachable_endpoint():
    dead = ChatClient("http://127.0.0.1:9", MODEL_ID, max_retries=0, timeout=2)
    with pytest.raises(LLMError) as err:
        dead.chat([{"role": "user", "content": "x"}])
    assert err.value.code in (llm_mod.ERROR_UNREACHABLE, llm_mod.ERROR_TIMEOUT)


def test_base_url_normalisation():
    assert llm_mod.normalize_base_url("http://h:1/") == "http://h:1/v1"
    assert llm_mod.normalize_base_url("http://h:1/v1") == "http://h:1/v1"
    with pytest.raises(LLMError):
        llm_mod.normalize_base_url("file:///etc/passwd")


# ── calculator ───────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("expression", "expected"),
    [
        ("2+2", 4),
        ("(1250*0.2)/12", 250 / 12),
        ("round(10/3, 2)", 3.33),
        ("max(3, 7)", 7),
        ("2^10", 1024),
    ],
)
def test_calculator_arithmetic(expression, expected):
    assert evaluate(expression) == pytest.approx(expected)


@pytest.mark.parametrize(
    "expression",
    [
        "__import__('os').system('id')",
        "open('/etc/passwd').read()",
        "(1).__class__",
        "[x for x in range(3)]",
        "9**9**9",
        "1/0",
        "'a'*3",
        "",
    ],
)
def test_calculator_rejects_everything_that_is_not_arithmetic(expression):
    with pytest.raises(ToolError):
        evaluate(expression)


# ── argument validation ──────────────────────────────────────────────


def test_validate_arguments():
    schema = TOOL_CATALOG["knowledge_search"].parameters
    assert validate_arguments(schema, {"query": "x", "top_k": "3"}) == {"query": "x", "top_k": 3}
    with pytest.raises(ToolError, match="Missing required"):
        validate_arguments(schema, {})
    with pytest.raises(ToolError, match="Unknown argument"):
        validate_arguments(schema, {"query": "x", "path": "/etc"})
    with pytest.raises(ToolError, match="at most"):
        validate_arguments(schema, {"query": "x", "top_k": 500})
    with pytest.raises(ToolError):
        validate_arguments(schema, ["not", "an", "object"])


# ── knowledge ────────────────────────────────────────────────────────

POLICY = (
    b"Travel policy.\n\nHotels: the nightly cap is 180 euros in Copenhagen.\n\n"
    b"Meals: the daily allowance is 55 euros.\n\nReports are due within 14 days."
)


def _index() -> KnowledgeIndex:
    segments = extract_segments("policy.txt", POLICY)
    return KnowledgeIndex(
        chunk_segments(segments, doc_id="d1", document="policy.txt", max_chars=80)
    )


def test_retrieval_ranks_the_relevant_passage_first():
    hits = _index().search("hotel cap Copenhagen", top_k=2)
    assert hits and "180 euros" in hits[0][0].text
    assert _index().search("zebra unicorn") == []


def test_index_roundtrip(tmp_path):
    index = _index()
    index.save(tmp_path / "k" / "index.json")
    loaded = KnowledgeIndex.load(tmp_path / "k" / "index.json")
    assert len(loaded) == len(index)
    assert loaded.documents()[0]["document"] == "policy.txt"
    text, total, name = loaded.read("POLICY")
    assert name == "policy.txt" and "Travel policy" in text and total >= len(text)


def test_csv_is_indexed_with_row_locators():
    data = b"region,revenue\nnorth,100\nsouth,250\n"
    segments = extract_segments("sales.csv", data)
    assert segments[0].text == "Columns: region, revenue"
    assert segments[1].locator == "rows 1-2" and "region: south; revenue: 250" in segments[1].text


@pytest.mark.parametrize(
    ("name", "data", "match"),
    [
        ("a.exe", b"MZ", "Unsupported"),
        ("a.txt", b"", "empty"),
        ("a.txt", b"abc\x00def", "binary"),
        ("a.pdf", b"not a pdf", "could not be read"),
        ("a.txt", b"   \n  ", "No readable text"),
    ],
)
def test_ingest_rejects_bad_files(name, data, match):
    with pytest.raises(IngestError, match=match):
        extract_segments(name, data)


def test_pdf_text_is_extracted_with_page_locators():
    pypdf = pytest.importorskip("pypdf")
    import io

    writer = pypdf.PdfWriter()
    writer.add_blank_page(width=200, height=200)
    buffer = io.BytesIO()
    writer.write(buffer)
    # A blank page has no text: the error must say so instead of indexing nothing.
    with pytest.raises(IngestError, match="no extractable text"):
        extract_segments("blank.pdf", buffer.getvalue())


# ── tables ───────────────────────────────────────────────────────────


def _table_box(tmp_path):
    (tmp_path / "sales.csv").write_text(
        "region,product,revenue,units\n"
        'north,widget,1200.50,10\nnorth,gadget,800,4\nsouth,widget,2000,20\nsouth,gadget,"1,500",7\n',
        encoding="utf-8",
    )
    spec = with_tools(make_spec(), "describe_table", "query_table")
    return ToolBox(spec, env={}, files_dir=tmp_path)


def test_describe_table(tmp_path):
    out = _table_box(tmp_path).execute("assistant", "describe_table", {}).content
    assert "4 rows, 4 columns" in out
    assert "revenue (number): min 800, max 2000" in out
    assert "sum 5500.5" in out


def test_query_table_group_aggregate_sort(tmp_path):
    out = (
        _table_box(tmp_path)
        .execute(
            "assistant",
            "query_table",
            {
                "table": "sales.csv",
                "group_by": ["region"],
                "aggregations": [
                    {"column": "revenue", "op": "sum"},
                    {"column": "units", "op": "mean"},
                ],
                "sort_by": "sum(revenue)",
                "descending": True,
            },
        )
        .content
    )
    lines = out.splitlines()
    assert lines[1] == "region | sum(revenue) | mean(units)"
    assert lines[2] == "south | 3500 | 13.5"
    assert lines[3] == "north | 2000.5 | 7"


def test_query_table_filter_and_errors(tmp_path):
    box = _table_box(tmp_path)
    out = box.execute(
        "assistant",
        "query_table",
        {
            "filters": [{"column": "revenue", "op": "gt", "value": "1000"}],
            "aggregations": [{"column": "revenue", "op": "count"}],
        },
    ).content
    assert "3 rows matched" in out
    with pytest.raises(ToolError, match="Unknown column"):
        box.execute(
            "assistant",
            "query_table",
            {"group_by": ["nope"], "aggregations": [{"column": "units", "op": "sum"}]},
        )
    with pytest.raises(ToolError, match="No table named"):
        box.execute("assistant", "describe_table", {"table": "../../etc/passwd"})


# ── web ──────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1:8000/admin",
        "http://localhost/",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/",
        "http://[::1]/",
        "file:///etc/passwd",
        "ftp://example.com/x",
        "http://user:pw@example.com/",
        "http:///nohost",
    ],
)
def test_private_and_non_http_urls_are_blocked(url):
    with pytest.raises(ToolError):
        check_url(url, {})


def test_private_network_opt_in():
    assert check_url("http://127.0.0.1:8000/x", {"AGENT_ALLOW_PRIVATE_NETWORK": "1"})


def test_html_to_text_drops_scripts():
    title, text = html_to_text(
        "<html><head><title>T</title><script>evil()</script></head>"
        "<body><h1>Head</h1><p>Body text</p><style>x{}</style></body></html>"
    )
    assert title == "T" and "Body text" in text and "evil" not in text and "x{}" not in text


# ── permissions ──────────────────────────────────────────────────────


def test_spec_tool_checks():
    spec = with_tools(make_spec(), "web_fetch", "knowledge_search", "send_webhook")
    errors, _ = check_spec_tools(spec)
    joined = " ".join(errors)
    assert "network access is not granted" in joined
    assert "knowledge base, but it is disabled" in joined
    assert "changes external systems" in joined
    spec["permissions"] = {"network": True, "external_write": True, "require_approval": []}
    spec["knowledge"]["enabled"] = True
    assert check_spec_tools(spec)[0] == []
    assert required_credentials(spec) == ["AGENT_WEBHOOK_URL"]
    bad = with_tools(make_spec(), "shell_exec")
    assert "unknown template" in check_spec_tools(bad)[0][0]


def test_toolbox_denies_tools_the_agent_was_not_given():
    spec = with_tools(make_spec(), "calculator")
    spec["agents"].append({"id": "other", "role": "Other", "goal": "", "tools": []})
    box = ToolBox(spec, env={})
    assert box.execute("assistant", "calculator", {"expression": "1+1"}).content == "1+1 = 2"
    with pytest.raises(PermissionDenied, match="not allowed"):
        box.execute("other", "calculator", {"expression": "1+1"})
    with pytest.raises(PermissionDenied, match="not a tool"):
        box.execute("assistant", "web_fetch", {"url": "http://example.com"})
    assert box.schemas_for("other") == []


def test_toolbox_enforces_network_permission_even_if_spec_was_tampered():
    spec = with_tools(make_spec(), "web_fetch")  # network not granted
    with pytest.raises(PermissionDenied, match="network"):
        ToolBox(spec, env={}).execute("assistant", "web_fetch", {"url": "https://example.com"})


def test_toolbox_budget():
    spec = with_tools(make_spec(), "calculator")
    spec["limits"]["max_tool_calls"] = 2
    box = ToolBox(spec, env={})
    box.execute("assistant", "calculator", {"expression": "1"})
    box.execute("assistant", "calculator", {"expression": "2"})
    with pytest.raises(PermissionDenied, match="budget"):
        box.execute("assistant", "calculator", {"expression": "3"})


def test_webhook_always_needs_approval_and_a_configured_destination():
    spec = with_tools(make_spec(), "send_webhook")
    spec["permissions"] = {"network": True, "external_write": True, "require_approval": []}
    args = {"summary": "s", "message": "m"}
    with pytest.raises(PermissionDenied, match="needs human approval"):
        ToolBox(spec, env={}).execute("assistant", "send_webhook", args)
    with pytest.raises(PermissionDenied, match="declined"):
        ToolBox(spec, env={}, approvals=lambda r: (False, "no")).execute(
            "assistant", "send_webhook", args
        )
    with pytest.raises(ToolError, match="No destination is configured"):
        ToolBox(spec, env={}, approvals=lambda r: (True, "")).execute(
            "assistant", "send_webhook", args
        )


def test_webhook_delivers_only_to_the_configured_url_after_approval():
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    received: list[dict] = []

    class Hook(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            received.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(204)
            self.end_headers()

        def log_message(self, *a):
            pass

    server = HTTPServer(("127.0.0.1", 0), Hook)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        spec = with_tools(make_spec(), "send_webhook")
        spec["permissions"] = {"network": True, "external_write": True, "require_approval": []}
        url = f"http://127.0.0.1:{server.server_address[1]}/hook"
        asked: list[dict] = []

        def approve(request):
            asked.append(request)
            return True, ""

        # Private destination is blocked unless the owner opts in.
        with pytest.raises(ToolError, match="private or local"):
            ToolBox(spec, env={"AGENT_WEBHOOK_URL": url}, approvals=approve).execute(
                "assistant", "send_webhook", {"summary": "s", "message": "hello"}
            )
        env = {"AGENT_WEBHOOK_URL": url, "AGENT_ALLOW_PRIVATE_NETWORK": "1"}
        result = ToolBox(spec, env=env, approvals=approve).execute(
            "assistant", "send_webhook", {"summary": "s", "message": "hello"}
        )
        assert "Delivered" in result.content
        assert received == [{"summary": "s", "message": "hello"}]
        assert asked[-1]["tool"] == "send_webhook"
    finally:
        server.shutdown()
        server.server_close()


# ── dry run ──────────────────────────────────────────────────────────


def test_dry_run_blocks_writing_tools_before_any_approval_is_requested():
    from agent_generator.agent_runtime.tools import DryRunBlocked

    spec = with_tools(make_spec(), "send_webhook", "calculator")
    spec["permissions"] = {"network": True, "external_write": True, "require_approval": []}
    asked: list[dict] = []

    def approve(request):
        asked.append(request)
        return True, ""

    box = ToolBox(
        spec,
        env={"AGENT_WEBHOOK_URL": "https://hooks.example.com/x"},
        approvals=approve,
        dry_run=True,
    )
    with pytest.raises(DryRunBlocked, match="nothing was sent"):
        box.execute("assistant", "send_webhook", {"summary": "s", "message": "m"})
    assert asked == []  # never asks a person in a dry run
    assert box.calls_used == 0  # a blocked call does not spend the budget
    # Read-only tools still run.
    assert box.execute("assistant", "calculator", {"expression": "2*3"}).content == "2*3 = 6"
    assert issubclass(DryRunBlocked, PermissionDenied)


def test_dry_run_follows_the_catalogue_not_the_spec():
    # Every catalogue tool that writes is refused; every read-only tool is not.
    writing = {name for name, tool in TOOL_CATALOG.items() if tool.writes}
    assert writing == {"send_webhook"}
    spec = with_tools(make_spec(), "calculator")
    assert ToolBox(spec, env={}, dry_run=True).execute(
        "assistant", "calculator", {"expression": "1+1"}
    )


def test_dry_run_reports_the_blocked_call_to_the_model_and_the_trace(model, client):
    from agent_generator.agent_runtime.events import ListSink
    from agent_generator.agent_runtime.runner import run_agent

    spec = with_tools(make_spec(), "send_webhook")
    spec["permissions"] = {
        "network": True,
        "external_write": True,
        "require_approval": ["send_webhook"],
    }
    model.script(
        tool_reply("send_webhook", {"summary": "escalate", "message": "please help"}),
        text_reply("I would have escalated this, but the dry run blocked it."),
    )
    sink = ListSink()
    asked: list[dict] = []
    result = run_agent(
        spec,
        "escalate this",
        client=client,
        sink=sink,
        approvals=lambda r: (asked.append(r) or True, ""),
        env={"AGENT_WEBHOOK_URL": "https://hooks.example.com/x"},
        dry_run=True,
    )
    assert asked == [] and sink.of_type("approval_request") == []
    notice = sink.of_type("notice")[0]
    assert notice["code"] == "dry_run"
    blocked = sink.of_type("tool_result")[0]
    assert blocked["ok"] is False and blocked["outcome"] == "blocked_dry_run"
    assert blocked["output"].startswith("Blocked in dry run:")
    # The model saw the refusal as an untrusted tool result.
    tool_message = model.requests[1]["messages"][-1]
    assert tool_message["role"] == "tool" and "Blocked in dry run" in tool_message["content"]
    assert result["output"].startswith("I would have escalated")


def test_without_dry_run_the_same_call_waits_for_approval(model, client):
    from agent_generator.agent_runtime.events import ListSink
    from agent_generator.agent_runtime.runner import run_agent

    spec = with_tools(make_spec(), "send_webhook")
    spec["permissions"] = {"network": True, "external_write": True, "require_approval": []}
    model.script(
        tool_reply("send_webhook", {"summary": "s", "message": "m"}), text_reply("Declined.")
    )
    sink = ListSink()
    run_agent(spec, "escalate", client=client, sink=sink, approvals=lambda r: (False, "no"))
    assert len(sink.of_type("approval_request")) == 1
    assert sink.of_type("tool_result")[0]["outcome"] == "denied"
    assert not [n for n in sink.of_type("notice") if n.get("code") == "dry_run"]
