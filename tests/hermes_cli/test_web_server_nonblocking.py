"""Regression tests verifying async HTTP routes in web_server.py do not block the event loop."""

from __future__ import annotations

import ast
import asyncio
import sqlite3
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Awaitable, TypeVar

from starlette.requests import Request

from hermes_cli import web_server
from hermes_state import SessionDB

_T = TypeVar("_T")

_HTTP_DECORATORS = {"get", "post", "put", "patch", "delete", "head", "options"}
_BLOCKING_CALL_NAMES = {
    "SessionDB",
    "_open_session_db_for_profile",
    "_session_latest_descendant",
    "_fs_git_branch",
    "_disable_unselected_skills",
}
_BLOCKING_CALL_ATTRS = {
    ("httpx", "Client"),
    ("subprocess", "run"),
    ("shutil", "rmtree"),
}


def _is_http_route(node: ast.AsyncFunctionDef) -> bool:
    for dec in node.decorator_list:
        if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute):
            if (
                isinstance(dec.func.value, ast.Name)
                and dec.func.value.id == "app"
                and dec.func.attr in _HTTP_DECORATORS
            ):
                return True
    return False


def _find_direct_blocking_calls(node: ast.AST, hits: list[tuple[int, str]]) -> None:
    """Walk an async route body without descending into nested sync worker helpers."""
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return
    if isinstance(node, ast.Call):
        func = node.func
        if isinstance(func, ast.Name) and func.id in _BLOCKING_CALL_NAMES:
            hits.append((node.lineno, func.id))
        elif isinstance(func, ast.Attribute):
            if (
                isinstance(func.value, ast.Name)
                and (func.value.id, func.attr) in _BLOCKING_CALL_ATTRS
            ):
                hits.append((node.lineno, f"{func.value.id}.{func.attr}"))
            elif func.attr == "rglob":
                hits.append((node.lineno, "*.rglob"))
    for child in ast.iter_child_nodes(node):
        _find_direct_blocking_calls(child, hits)


def test_no_async_http_routes_run_blocking_io_directly():
    """AST guard: 0 async HTTP routes invoke SessionDB, httpx.Client,
    subprocess.run, shutil.rmtree, or Path.rglob directly on the event loop."""
    server_path = Path(web_server.__file__).resolve()
    tree = ast.parse(server_path.read_text(encoding="utf-8"))

    offenders: list[tuple[str, int, list[tuple[int, str]]]] = []
    for node in tree.body:
        if isinstance(node, ast.AsyncFunctionDef) and _is_http_route(node):
            hits: list[tuple[int, str]] = []
            for stmt in node.body:
                _find_direct_blocking_calls(stmt, hits)
            if hits:
                offenders.append((node.name, node.lineno, hits))

    assert offenders == [], f"Blocking calls found directly in async routes: {offenders}"


async def _measure_heartbeat_stall_ms(
    coro: Awaitable[_T], *, interval_s: float = 0.005
) -> tuple[_T, float, int]:
    """Run ``coro`` alongside a 5 ms asyncio heartbeat and return (result, max_stall_ms, ticks)."""
    stalls: list[float] = []
    stop = False
    ready = asyncio.Event()

    async def _heartbeat() -> None:
        prev = time.perf_counter()
        ready.set()
        while not stop:
            await asyncio.sleep(interval_s)
            now = time.perf_counter()
            stall_ms = max(0.0, (now - prev - interval_s) * 1000.0)
            stalls.append(stall_ms)
            prev = now

    hb_task = asyncio.create_task(_heartbeat())
    await ready.wait()
    await asyncio.sleep(interval_s)
    try:
        result = await coro
    finally:
        stop = True
        await hb_task
    return result, (max(stalls) if stalls else 0.0), len(stalls)


def test_contended_session_db_write_does_not_stall_event_loop(tmp_path, monkeypatch):
    """A contended SQLite WAL write lock must not stall concurrent 5 ms asyncio heartbeats."""
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    db = SessionDB()
    db_path = db.db_path
    db.create_session("sess-contended", source="cli", model="test-model")
    db.close()

    lock_acquired = threading.Event()
    release_lock = threading.Event()

    def _hold_wal_write_lock() -> None:
        conn = sqlite3.connect(str(db_path), timeout=5.0, isolation_level=None)
        try:
            conn.execute("BEGIN IMMEDIATE")
            lock_acquired.set()
            release_lock.wait(timeout=2.0)
            conn.execute("ROLLBACK")
        finally:
            conn.close()

    async def _run() -> tuple[dict[str, Any], float, int, float]:
        locker = threading.Thread(target=_hold_wal_write_lock, daemon=True)
        locker.start()
        assert lock_acquired.wait(timeout=2.0)

        async def _release_after_delay() -> None:
            await asyncio.sleep(0.35)
            release_lock.set()

        releaser = asyncio.create_task(_release_after_delay())
        t0 = time.perf_counter()
        try:
            result, max_stall_ms, ticks = await _measure_heartbeat_stall_ms(
                web_server.rename_session_endpoint(
                    "sess-contended",
                    web_server.SessionRename(title="Updated Under Contention"),
                )
            )
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
        finally:
            release_lock.set()
            releaser.cancel()
            try:
                await releaser
            except asyncio.CancelledError:
                pass
            locker.join(timeout=2.0)
        return result, max_stall_ms, ticks, elapsed_ms

    result, max_stall_ms, ticks, elapsed_ms = asyncio.run(_run())
    assert result == {"ok": True, "title": "Updated Under Contention"}
    assert elapsed_ms >= 300.0, f"Expected write to wait on WAL lock, elapsed={elapsed_ms:.1f}ms"
    assert ticks >= 30, f"Expected heartbeats to keep ticking during lock wait, got {ticks}"
    assert max_stall_ms < 20.0, f"Event loop stalled for {max_stall_ms:.2f} ms during WAL lock"


def test_slow_provider_validate_probe_does_not_stall_event_loop(monkeypatch):
    """A slow POST /api/providers/validate probe must yield via httpx.AsyncClient."""
    recorded_timeouts: list[float | None] = []

    class _FakeResp:
        status_code = 200
        is_success = True

        def json(self):
            return {"data": [{"id": "slow-model"}]}

    class _SlowAsyncClient:
        def __init__(self, *args, timeout=None, **kwargs):
            recorded_timeouts.append(getattr(timeout, "connect", None))

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, *args, **kwargs):
            await asyncio.sleep(0.2)
            return _FakeResp()

    monkeypatch.setattr("httpx.AsyncClient", _SlowAsyncClient)

    fake_request = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/providers/validate",
            "app": web_server.app,
            "headers": [
                (
                    web_server._SESSION_HEADER_NAME.lower().encode("ascii"),
                    web_server._SESSION_TOKEN.encode("ascii"),
                )
            ],
            "query_string": b"",
        }
    )

    async def _run():
        res_key, stall_key, ticks_key = await _measure_heartbeat_stall_ms(
            web_server.validate_provider_credential(
                web_server.EnvVarUpdate(key="OPENAI_API_KEY", value="sk-slow"),
                fake_request,
            )
        )
        res_url, stall_url, ticks_url = await _measure_heartbeat_stall_ms(
            web_server.validate_provider_credential(
                web_server.EnvVarUpdate(
                    key="OPENAI_BASE_URL",
                    value="https://example.invalid/v1",
                    api_key="sk-slow",
                ),
                fake_request,
            )
        )
        return (res_key, stall_key, ticks_key), (res_url, stall_url, ticks_url)

    (res_key, stall_key, ticks_key), (res_url, stall_url, ticks_url) = asyncio.run(_run())

    assert res_key == {"ok": True, "reachable": True, "message": ""}
    assert res_url == {
        "ok": True,
        "reachable": True,
        "message": "",
        "models": ["slow-model"],
    }
    assert recorded_timeouts == [10.0, 8.0]
    assert ticks_key >= 15 and stall_key < 20.0, f"Key probe stalled {stall_key:.2f} ms"
    assert ticks_url >= 15 and stall_url < 20.0, f"Base URL probe stalled {stall_url:.2f} ms"


def test_concurrent_multi_profile_session_reads_do_not_stall_event_loop(tmp_path, monkeypatch):
    """5 concurrent multi-profile get_profiles_sessions reads must not stall heartbeats."""
    from hermes_cli import profiles as profiles_mod

    profile_infos = []
    for idx in range(4):
        pdir = tmp_path / f"profile_{idx}"
        pdir.mkdir()
        pdb = SessionDB(db_path=pdir / "state.db")
        try:
            for sidx in range(10):
                pdb.create_session(f"p{idx}-s{sidx}", source="cli", model="test-model")
        finally:
            pdb.close()
        profile_infos.append(SimpleNamespace(name=f"profile_{idx}", path=pdir))

    monkeypatch.setattr(profiles_mod, "list_profiles", lambda: profile_infos)

    async def _run():
        return await _measure_heartbeat_stall_ms(
            asyncio.gather(*[web_server.get_profiles_sessions(limit=20) for _ in range(5)])
        )

    results, max_stall_ms, _ticks = asyncio.run(_run())
    assert len(results) == 5
    for res in results:
        assert res["total"] == 40
        assert len(res["sessions"]) == 20
        assert res["errors"] == []
    assert max_stall_ms < 20.0, f"Multi-profile read burst stalled for {max_stall_ms:.2f} ms"
