"""langfuse-gateway:// resolves to a ChatAnthropic pointed at the Langfuse AI Gateway.

No network: the live check is `python -m miadi.llm ping` (package miadi).
"""

import pytest

pytest.importorskip("miadi.llm")
pytest.importorskip("langchain_anthropic")

from storytelling.llm_providers import get_llm_from_uri  # noqa: E402


@pytest.fixture(autouse=True)
def gateway_env(monkeypatch):
    monkeypatch.setenv("LANGFUSE_GATEWAY_HOST", "https://gateway.example.test")
    monkeypatch.setenv("LANGFUSE_GATEWAY_KEY", "sk-lf-gw-test")


def test_plain_model_id():
    llm = get_llm_from_uri("langfuse-gateway://claude-haiku-5-5")
    assert llm.model == "anthropic:claude-haiku-5-5"
    assert llm.anthropic_api_url == "https://gateway.example.test/anthropic"
    assert llm.default_headers == {
        "langfuse-trace-name": "storytelling",
        "langfuse-tags": "storytelling",
    }


def test_connection_prefixed_model_id_and_trace_params():
    llm = get_llm_from_uri(
        "langfuse-gateway://anthropic:claude-haiku-5-5"
        "?max_tokens=2048&session_id=story-42&trace_name=chapter&tags=ceremony,draft"
    )
    assert llm.model == "anthropic:claude-haiku-5-5"
    assert llm.max_tokens == 2048
    assert llm.default_headers == {
        "langfuse-trace-name": "chapter",
        "langfuse-session-id": "story-42",
        "langfuse-tags": "storytelling,ceremony,draft",
    }


def test_unknown_parameter_is_refused():
    with pytest.raises(ValueError, match="num_ctx"):
        get_llm_from_uri("langfuse-gateway://claude-haiku-5-5?num_ctx=8192")


def test_missing_gateway_env_names_the_variable(monkeypatch):
    monkeypatch.delenv("LANGFUSE_GATEWAY_KEY")
    with pytest.raises(Exception, match="LANGFUSE_GATEWAY_KEY"):
        get_llm_from_uri("langfuse-gateway://claude-haiku-5-5")
