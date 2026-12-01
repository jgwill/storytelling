from unittest.mock import MagicMock

from langchain_core.messages import AIMessage
from langchain_core.documents import Document

from storytelling import graph
from storytelling.config import WillWriteConfig


def test_outline_reads_gateway_text_and_sends_retrieved_sources(monkeypatch):
    model = MagicMock()
    model.invoke.return_value = AIMessage(content=[
        {"type": "thinking", "thinking": "private reasoning"},
        {"type": "text", "text": "Chapter 1: The bell rings."},
    ])
    monkeypatch.setattr(graph, "get_llm_from_uri", lambda uri: model)
    retriever = MagicMock()
    retriever.invoke.return_value = [Document(page_content="The bell is pewter.")]
    result = graph.generate_initial_outline_node({
        "initial_prompt": "Reopen the ferry.",
        "story_elements": "The keeper returns.",
        "base_context": "One short chapter.",
        "logger": MagicMock(), "config": WillWriteConfig(),
        "retriever": retriever,
    })
    assert result["outline"] == "Chapter 1: The bell rings."
    message = model.invoke.call_args.args[0][0].content
    assert "One short chapter." in message
    assert "The bell is pewter." in message
