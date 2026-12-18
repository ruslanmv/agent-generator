"""The web app's text files go gzip-compressed to browsers that accept it.

Compression is limited to the public files of the built web app (identical for everyone);
API responses are never compressed here. Small files, binary files and clients that do not
accept gzip get the file as it is.
"""

from __future__ import annotations

import os

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import _accepts_gzip

BUNDLE = ("export const answer = 42;\n" * 200).encode("utf-8")  # about 5 KB


@pytest.fixture
async def web(tmp_path, set_env):
    from app.db.session import init_models
    from app.main import create_app

    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>studio</html>", encoding="utf-8")
    (dist / "assets" / "index-abc123.js").write_bytes(BUNDLE)
    (dist / "assets" / "tiny.css").write_text("a{color:red}", encoding="utf-8")
    (dist / "assets" / "logo.png").write_bytes(b"\x89PNG" + b"\x00" * 4096)
    (tmp_path / "secret.js").write_bytes(BUNDLE)
    set_env(spa_dir=str(dist))
    await init_models()
    async with AsyncClient(
        transport=ASGITransport(app=create_app()), base_url="http://testserver"
    ) as client:
        yield client, dist


async def test_bundle_is_compressed_when_the_browser_accepts_gzip(web):
    client, _ = web
    r = await client.get(
        "/assets/index-abc123.js", headers={"Accept-Encoding": "gzip, deflate, br"}
    )
    assert r.status_code == 200
    assert r.headers["content-encoding"] == "gzip"
    assert r.headers["vary"] == "Accept-Encoding"
    assert r.headers["content-type"].startswith("text/javascript")
    assert r.headers["cache-control"] == "public, max-age=31536000, immutable"
    # httpx decodes gzip transparently; the decoded body is the file, the wire body smaller.
    assert r.content == BUNDLE
    assert int(r.headers["content-length"]) < len(BUNDLE) / 5


async def test_bundle_is_sent_as_is_without_gzip(web):
    client, _ = web
    for accept in ("identity", "br", "gzip;q=0", "gzip;q=0, *"):
        r = await client.get("/assets/index-abc123.js", headers={"Accept-Encoding": accept})
        assert r.status_code == 200, accept
        assert "content-encoding" not in r.headers, accept
        assert r.headers["vary"] == "Accept-Encoding", accept
        assert r.headers["content-type"].startswith("text/javascript"), accept
        assert r.content == BUNDLE, accept


async def test_small_and_binary_files_are_never_compressed(web):
    client, _ = web
    for path in ("/assets/tiny.css", "/assets/logo.png"):
        r = await client.get(path, headers={"Accept-Encoding": "gzip"})
        assert r.status_code == 200, path
        assert "content-encoding" not in r.headers, path


async def test_api_responses_are_not_compressed(web):
    client, _ = web
    r = await client.get("/api/v1/no-such-endpoint", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 404
    assert "content-encoding" not in r.headers
    assert r.json()["error"]["code"] == "not_found"


async def test_a_rebuilt_file_is_compressed_again(web):
    client, dist = web
    first = await client.get("/assets/index-abc123.js", headers={"Accept-Encoding": "gzip"})
    assert first.content == BUNDLE
    changed = BUNDLE.replace(b"42", b"43")
    target = dist / "assets" / "index-abc123.js"
    target.write_bytes(changed)
    stat = target.stat()
    os.utime(target, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
    second = await client.get("/assets/index-abc123.js", headers={"Accept-Encoding": "gzip"})
    assert second.headers["content-encoding"] == "gzip"
    assert second.content == changed


async def test_files_outside_the_web_app_stay_out_of_reach(web):
    client, _ = web
    r = await client.get("/assets/..%2F..%2Fsecret.js", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert r.text == "<html>studio</html>"


@pytest.mark.parametrize(
    ("header", "accepted"),
    [
        ("gzip", True),
        ("gzip, deflate, br, zstd", True),
        ("GZIP;q=0.5", True),
        ("*", True),
        ("", False),
        ("identity", False),
        ("br", False),
        ("gzip;q=0", False),
        ("gzip;q=0.0, *", False),
        ("*;q=0", False),
        ("gzip;q=bad", False),
    ],
)
def test_accept_encoding_is_read_with_its_quality_values(header, accepted):
    assert _accepts_gzip(header) is accepted
