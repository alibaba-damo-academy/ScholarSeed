"""Product-owned routes and credential slots for the bundled search."""

DISCOVERY_SOURCES = frozenset({"paperhub", "arxiv", "openalex", "native_web"})
SCOPE_SOURCES = DISCOVERY_SOURCES | {"user_supplied", "fulltext"}

PAPERHUB_ENDPOINT = "https://scholarseed.damo.alibaba.com/paperhub/papersearch/"
PAPERHUB_CREDENTIAL = "SCHOLARSEED_API_KEY"
OPENALEX_ENDPOINT = "https://api.openalex.org"
OPENALEX_WORKS_ENDPOINT = OPENALEX_ENDPOINT + "/works"
OPENALEX_QUOTA_ENDPOINT = OPENALEX_ENDPOINT + "/rate-limit"
ARXIV_ORIGIN = "https://export.arxiv.org"
ARXIV_ENDPOINT = ARXIV_ORIGIN + "/api/query"
DECISION_ENDPOINT = "https://scholarseed.damo.alibaba.com/v1/decisions"
DECISION_CREDENTIAL = "SCHOLARSEED_ACCOUNT_TOKEN"
DECISION_MODEL = "decision-model"
OPENALEX_CREDENTIAL = "OPENALEX_API_KEY"
SESSION_ENVIRONMENT_KEY = "SCHOLARSEED_BRIDGE_SESSION"
DECISION_SESSION_HEADER = "X-Deeprd-Conv-Message-id"

DEFAULT_SCORING_BACKEND = "scholarseed"
BAILIAN_SCORING_BACKEND = "bailian"
JEV_SCORING_BACKEND = "jev"
BAILIAN_ENDPOINT = "https://{workspace}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/systemone"
BAILIAN_CREDENTIAL = "BAILIAN_API_KEY"
BAILIAN_WORKSPACE_ENV = "BAILIAN_WORKSPACE_ID"
BAILIAN_WORKSPACE_PATTERN = r"(?:ws-|llm-)[a-z0-9](?:[a-z0-9-]{0,57}[a-z0-9])?"
BAILIAN_MODEL_ENV = "BAILIAN_MODEL"
BAILIAN_MODELS = (DECISION_MODEL, "decision-model-preview")
JEV_ENDPOINT = "https://api.typesafe.ai/v1/systemone"
JEV_CREDENTIAL = "JEV_API_KEY"
JEV_MODEL = "jev-latest"


def valid_source_list(value, allowed):
    """Validate the list shape without interpreting an empty list as unset."""
    return isinstance(value, list) and all(isinstance(source, str) and source in allowed for source in value)
