import os
from urllib.parse import parse_qs, urlparse

# Prioritize GEMINI_API_KEY if both are set, and suppress warning.
# This must be done before importing langchain_google_genai if it implicitly checks env vars.
if os.getenv("GEMINI_API_KEY") and os.getenv("GOOGLE_API_KEY"):
    # Temporarily remove GOOGLE_API_KEY to ensure GEMINI_API_KEY is used and silence the warning
    del os.environ["GOOGLE_API_KEY"]

from langchain_core.language_models.chat_models import BaseChatModel

# Core providers (always available)
from langchain_ollama import ChatOllama

from .openrouter_patch import PatchedOpenRouterLLM

# Optional providers with graceful degradation
try:
    from langchain_google_genai import ChatGoogleGenerativeAI

    GOOGLE_AVAILABLE = True
except ImportError:
    GOOGLE_AVAILABLE = False
    ChatGoogleGenerativeAI = None


def _langfuse_gateway_llm(parsed_uri) -> BaseChatModel:
    """Claude through the Langfuse AI Gateway (Anthropic Messages route).

    URI: langfuse-gateway://<model-id>[?max_tokens=N&temperature=T&session_id=S
         &trace_name=N&tags=a,b&environment=E]

    <model-id> is a Claude model ID (claude-haiku-5-5, sent as
    anthropic:claude-haiku-5-5) or a gateway ID with its connection. Needs LANGFUSE_GATEWAY_HOST and
    LANGFUSE_GATEWAY_KEY. Each call becomes a trace in the Langfuse project of
    the gateway key, named "storytelling" and tagged "storytelling" unless the
    URI says otherwise. The provider itself is miadi.llm (package miadi).
    """
    try:
        from miadi.llm import TraceContext, chat_model
    except ImportError as err:
        raise ImportError(
            "The langfuse-gateway provider needs the miadi package. "
            "Install with: pip install 'storytelling[gateway]'"
        ) from err

    model = (parsed_uri.netloc + parsed_uri.path).strip("/")
    if not model:
        raise ValueError(
            "A langfuse-gateway URI names a model, e.g. langfuse-gateway://claude-haiku-5-5"
        )
    params = {k: v[0] for k, v in parse_qs(parsed_uri.query).items()}
    tags = params.pop("tags", "")
    trace = TraceContext(
        trace_name=params.pop("trace_name", "storytelling"),
        session_id=params.pop("session_id", None),
        environment=params.pop("environment", None),
        tags="storytelling," + tags,
    )
    model_kwargs = {}
    if "temperature" in params:
        model_kwargs["temperature"] = float(params.pop("temperature"))
    if "max_tokens" in params:
        model_kwargs["max_tokens"] = int(params.pop("max_tokens"))
    if params:
        raise ValueError(
            "Unsupported langfuse-gateway parameter(s): " + ", ".join(sorted(params))
        )
    return chat_model(model, trace=trace, **model_kwargs)


def get_llm_from_uri(uri: str) -> BaseChatModel:
    """
    Parses a provider URI string and returns a configured LangChain chat model instance.
    Also handles direct model names for Google Gemini models.

    Args:
        uri: The provider URI string (e.g., "ollama://llama3.1@localhost:11434?temperature=0.7")
             or direct model name (e.g., "gemini-2.5-flash"),
             or "langfuse-gateway://claude-haiku-5-5" for Claude through the
             Langfuse AI Gateway.

    Returns:
        An instance of a LangChain chat model.
    """
    # Remove direct model name handling - always use URI schemes

    # Handle URI-based models
    parsed_uri = urlparse(uri)
    scheme = parsed_uri.scheme

    # Gateway model IDs may carry a connection prefix ("anthropic:claude-...")
    # that urlparse reads as host:port, so this scheme is resolved before .port.
    if scheme == "langfuse-gateway":
        return _langfuse_gateway_llm(parsed_uri)

    # For Google URIs like google://gemini-2.5-flash, the model name is in hostname
    if scheme == "google":
        model_identifier = parsed_uri.hostname or parsed_uri.path.strip("/")
    else:
        model_identifier = parsed_uri.username or parsed_uri.path.strip("/")

    host = parsed_uri.hostname
    port = parsed_uri.port
    params = {k: v[0] for k, v in parse_qs(parsed_uri.query).items()}

    if scheme == "ollama":
        base_url = (
            f"http://{host}:{port}" if host and port else "http://localhost:11434"
        )
        if "temperature" in params:
            params["temperature"] = float(params["temperature"])
        if "num_ctx" in params:
            params["num_ctx"] = int(params["num_ctx"])

        return ChatOllama(
            model=model_identifier,
            base_url=base_url,
            timeout=60,  # Reduced from 300 to 60 seconds
            verbose=True,
            **params,
        )

    elif scheme == "google":
        if not GOOGLE_AVAILABLE:
            raise ImportError(
                "Google Generative AI not available. "
                "Install with: pip install storytelling[google]"
            )

        # Handle temperature parameter separately for Google
        google_params = {}
        if "temperature" in params:
            google_params["temperature"] = float(params["temperature"])

        return ChatGoogleGenerativeAI(model=model_identifier, **google_params)

    elif scheme == "openrouter":
        if "temperature" in params:
            params["temperature"] = float(params["temperature"])

        return PatchedOpenRouterLLM(model_name=model_identifier, **params)

    elif scheme == "myflowise":
        raise NotImplementedError(
            "The 'myflowise' provider scheme is not yet implemented."
        )

    else:
        raise ValueError(f"Unsupported LLM provider scheme: {scheme}")


if __name__ == "__main__":
    # Example usage
    try:
        ollama_uri = "ollama://llama3.1:8b-instruct-q8_0@localhost:11434?temperature=0.7&num_ctx=8192"
        ollama_llm = get_llm_from_uri(ollama_uri)
        print(f"Successfully loaded Ollama model: {ollama_llm.model}")
    except Exception as e:
        print(f"An error occurred: {e}")
