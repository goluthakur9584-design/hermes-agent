"""Regression tests ensuring multi-message flush and /branch paths use a single SQLite write transaction."""

from datetime import datetime
import os
import threading
import types
from unittest.mock import MagicMock, patch

import pytest

from hermes_state import SessionDB


def _wrap_execute_write(db: SessionDB):
    """Wrap db._execute_write and return a counter list [count] and restore fn."""
    counter = [0]
    orig = db._execute_write

    def _wrapped(fn):
        counter[0] += 1
        return orig(fn)

    db._execute_write = _wrapped
    return counter, orig


def _make_50_messages():
    msgs = []
    for i in range(25):
        msgs.append({"role": "user", "content": f"Question {i} about sqlite batching"})
        msgs.append(
            {
                "role": "assistant",
                "content": f"Answer {i} with details",
                "finish_reason": "stop",
                "reasoning": f"Thought {i}",
            }
        )
    return msgs


def test_agent_flush_50_messages_uses_single_transaction(tmp_path):
    """Flushing 50 messages via AIAgent._flush_messages_to_session_db runs 1 _execute_write."""
    db = SessionDB(db_path=tmp_path / "agent_flush.db")
    try:
        with patch.dict(os.environ, {"OPENROUTER_API_KEY": "test-key"}):
            from run_agent import AIAgent

            agent = AIAgent(
                api_key="test-key",
                base_url="https://openrouter.ai/api/v1",
                model="test/model",
                quiet_mode=True,
                session_db=db,
                session_id="test-batch-agent",
                skip_context_files=True,
                skip_memory=True,
            )
        agent._ensure_db_session()

        messages = _make_50_messages()
        counter, orig = _wrap_execute_write(db)
        try:
            agent._flush_messages_to_session_db(messages, [])
        finally:
            db._execute_write = orig

        assert counter[0] == 1, f"Expected 1 _execute_write transaction, got {counter[0]}"
        assert len(db.get_messages(agent.session_id)) == 50
        assert db.get_session(agent.session_id)["message_count"] == 50
        assert agent._last_flushed_db_idx == 50
    finally:
        db.close()


def test_cli_branch_50_messages_uses_single_transaction(tmp_path):
    """CLI /branch copying 50 messages runs 1 _execute_write for the message batch."""
    from cli import HermesCLI

    db = SessionDB(db_path=tmp_path / "cli_branch.db")
    try:
        cli = MagicMock()
        cli._session_db = db
        cli.session_id = "20260403_120000_parent"
        cli.model = "test/model"
        cli.max_turns = 90
        cli.reasoning_config = None
        cli.session_start = datetime.now()
        cli._pending_title = None
        cli._resumed = False
        cli.agent = None
        cli.conversation_history = _make_50_messages()

        db.create_session(session_id=cli.session_id, source="cli", model=cli.model)
        db.set_session_title(cli.session_id, "Parent CLI Session")

        # Track _execute_write calls specifically during append_messages vs total.
        # _handle_branch_command does: end_session (1) + create_session (1) +
        # append_messages (1) + set_session_title (1) = 4 total writes (NOT 53).
        counter, orig = _wrap_execute_write(db)
        try:
            HermesCLI._handle_branch_command(cli, "/branch")
        finally:
            db._execute_write = orig

        assert counter[0] <= 5, f"Expected <= 5 total writes (1 for 50 messages), got {counter[0]}"
        copied = db.get_messages(cli.session_id)
        assert len(copied) == 50
        assert db.get_session(cli.session_id)["message_count"] == 50
    finally:
        db.close()


@pytest.mark.asyncio
async def test_gateway_branch_50_messages_uses_single_transaction(tmp_path):
    """Gateway /branch copying 50 messages runs 1 _execute_write for the message batch."""
    from gateway.config import Platform
    from gateway.platforms.base import MessageEvent
    from gateway.run import GatewayRunner
    from gateway.session import SessionEntry, SessionSource, build_session_key

    db = SessionDB(db_path=tmp_path / "gw_branch.db")
    try:
        source = SessionSource(
            platform=Platform.TELEGRAM,
            user_id="u1",
            chat_id="c1",
            user_name="tester",
            chat_type="dm",
        )
        session_key = build_session_key(source)
        parent_id = "20260403_120000_gwparent"
        db.create_session(session_id=parent_id, source="telegram", model="test/model")
        db.set_session_title(parent_id, "Parent GW Session")

        current_entry = SessionEntry(
            session_key=session_key,
            session_id=parent_id,
            created_at=datetime.now(),
            updated_at=datetime.now(),
            origin=source,
            platform=source.platform,
            chat_type=source.chat_type,
        )

        runner = object.__new__(GatewayRunner)
        runner.config = {"model": {"default": "test/model"}}
        runner.adapters = {}
        runner._background_tasks = set()
        runner._running_agents = {}
        runner._running_agents_ts = {}
        runner._busy_ack_ts = {}
        runner._pending_approvals = {}
        runner._update_prompt_pending = {}
        runner._pending_skills_reload_notes = {}
        runner._agent_cache_lock = None
        runner._session_db = db
        runner.session_store = MagicMock()
        runner.session_store.get_or_create_session.return_value = current_entry
        runner.session_store.load_transcript.return_value = _make_50_messages()
        runner.session_store.switch_session.side_effect = lambda _k, new_id: SessionEntry(
            session_key=session_key,
            session_id=new_id,
            created_at=datetime.now(),
            updated_at=datetime.now(),
            origin=source,
            platform=source.platform,
            chat_type=source.chat_type,
        )
        runner._evict_cached_agent = MagicMock()
        runner._clear_session_boundary_security_state = MagicMock()

        counter, orig = _wrap_execute_write(db)
        try:
            result = await runner._handle_branch_command(
                MessageEvent(text="/branch", source=source, message_id="m1")
            )
        finally:
            db._execute_write = orig

        assert "Branched to" in result
        # end_session + create_session + append_messages (1) + set_session_title <= 5 (NOT 53)
        assert counter[0] <= 5, f"Expected <= 5 total writes (1 for 50 messages), got {counter[0]}"

        new_session_id = runner.session_store.switch_session.call_args.args[1]
        copied = db.get_messages(new_session_id)
        assert len(copied) == 50
        assert db.get_session(new_session_id)["message_count"] == 50
    finally:
        db.close()


def test_tui_branch_50_messages_uses_single_transaction(tmp_path, monkeypatch):
    """TUI session.branch copying 50 messages runs 1 _execute_write for the message batch."""
    import tui_gateway.server as server

    db = SessionDB(db_path=tmp_path / "tui_branch.db")
    try:
        parent_sid = "parent50"
        parent_key = "20260403_120000_tuiparent"
        child_key = "20260403_120001_tuichild"
        db.create_session(session_id=parent_key, source="tui", model="test/model")
        db.set_session_title(parent_key, "Parent TUI Session")

        monkeypatch.setattr(server, "_get_db", lambda: db)
        monkeypatch.setattr(server, "_resolve_model", lambda: "test/model")
        monkeypatch.setattr(server, "_new_session_key", lambda: child_key)
        monkeypatch.setattr(
            server,
            "_make_agent",
            lambda _sid, key, session_id=None, session_db=None: types.SimpleNamespace(
                model="test/model", session_id=session_id or key
            ),
        )
        monkeypatch.setattr(server, "_init_session", lambda *_a, **_k: None)
        monkeypatch.setattr(server, "_set_session_context", lambda *_a, **_k: [])
        monkeypatch.setattr(server, "_clear_session_context", lambda *_a, **_k: None)
        monkeypatch.setattr(server, "_session_cwd", lambda _s: "/tmp/branch-cwd")
        monkeypatch.setitem(
            server._sessions,
            parent_sid,
            {
                "session_key": parent_key,
                "history": _make_50_messages(),
                "history_lock": threading.Lock(),
                "cols": 80,
            },
        )

        # create_session (1) + append_messages (1) + set_session_title (1) = 3 total writes (NOT 52)
        counter, orig = _wrap_execute_write(db)
        try:
            resp = server.handle_request(
                {"id": "b50", "method": "session.branch", "params": {"session_id": parent_sid}}
            )
        finally:
            db._execute_write = orig

        assert "error" not in resp, resp
        assert counter[0] == 3, f"Expected 3 total writes (create + 1 batch + title), got {counter[0]}"
        copied = db.get_messages(child_key)
        assert len(copied) == 50
        assert db.get_session(child_key)["message_count"] == 50
    finally:
        db.close()
