"""Generic validation and canonicalization for typed conversation cards."""

from __future__ import annotations

import json
import logging
import stat
from collections.abc import Callable, Mapping
from hashlib import sha256
from pathlib import Path
from typing import Any

from service.chat.constants import PRODUCT_EVENT_DISPLAY_CARD
from service.chat.persistence.events import ProductEventStore
from service.platform.bridge import DisplayCardContent
from service.platform.files import file_access_code

DISPLAY_CARD_ENCODING = "utf-8"
DISPLAY_CARD_ID_PREFIX = "card"
DISPLAY_CARD_IDEMPOTENCY_PREFIX = "display-card"
DISPLAY_CARD_IDENTITY_SEPARATOR = "\0"
DISPLAY_CARD_PATH_UNAVAILABLE = "display_card_path_unavailable"
DISPLAY_CARD_TURN_BYTES = "display_card_turn_bytes_exceeded"
DISPLAY_CARD_LIMIT_ERRORS = frozenset((DISPLAY_CARD_TURN_BYTES,))
DISPLAY_CARD_CONTINUE_ACTION = (
    "End this turn and ask the user to send a new message in the same conversation to continue. "
    "Resume the original run and retry only its pending publication; do not repeat completed "
    "downloads or saves, retry in this exhausted turn, or infer new authorization."
)
LOGGER = logging.getLogger(__name__)


class DisplayCardError(ValueError):
    """Stable validation failure returned by the display-card bridge."""


CardValidator = Callable[[Mapping[str, Any]], dict[str, Any]]
CardSlot = Callable[[Mapping[str, Any]], str]


class CardRegistry:
    """Product composition registry for domain-owned card validators."""

    def __init__(self) -> None:
        self._validators: dict[str, CardValidator] = {}
        self._direct: set[str] = set()
        self._slots: dict[str, CardSlot] = {}

    def register(
        self,
        card_type: str,
        validator: CardValidator,
        *,
        direct: bool = True,
        slot: CardSlot | None = None,
    ) -> None:
        if not card_type or card_type in self._validators:
            raise ValueError("display_card_type_registration_invalid")
        if slot is not None and direct:
            raise ValueError("display_card_slot_requires_product_owner")
        self._validators[card_type] = validator
        if slot is not None:
            self._slots[card_type] = slot
        if direct:
            self._direct.add(card_type)

    def allows_direct(self, card_type: str) -> bool:
        return card_type in self._direct

    def publication_error(self, card_type: str, content: DisplayCardContent) -> dict[str, Any]:
        if card_type in self._validators:
            return {
                "ok": False,
                "error": "display_card_requires_domain_publication",
                "next_action": "Use the publication operation owned by this card's domain.",
            }
        choices = sorted(self._direct)
        error = {
            "ok": False,
            "error": "display_card_type_unknown",
            "valid_types": choices,
            "next_action": "Retry publication using an exact type from valid_types.",
        }
        if content.data is not None:
            matches = []
            for candidate in choices:
                try:
                    self.validate(candidate, content.data)
                except DisplayCardError:
                    continue
                matches.append(candidate)
            if len(matches) == 1:
                error["suggested_type"] = matches[0]
        return error

    def slot(self, card_type: str, value: Mapping[str, Any]) -> str | None:
        selector = self._slots.get(card_type)
        return selector(value) if selector is not None else None

    def validate(self, card_type: str, value: Mapping[str, Any]) -> dict[str, Any]:
        validator = self._validators.get(card_type)
        if validator is None:
            raise DisplayCardError("display_card_type_unknown")
        try:
            return validator(value)
        except DisplayCardError:
            raise
        except (TypeError, ValueError) as error:
            raise DisplayCardError("display_card_content_invalid") from error


def normalize_card(
    workdir: Path,
    registry: CardRegistry,
    card_type: str,
    content: DisplayCardContent,
) -> tuple[dict[str, Any], str, int]:
    """Return one validated immutable payload, digest, and encoded size."""

    value: Any = content.data
    if content.path:
        try:
            candidate = Path(content.path)
            if candidate.is_absolute():
                raise DisplayCardError("display_card_path_invalid")
            root = workdir.resolve()
            source = (root / candidate).resolve()
            if not source.is_relative_to(root):
                raise DisplayCardError("display_card_path_invalid")
            if not stat.S_ISREG(source.stat().st_mode):
                raise DisplayCardError("display_card_path_invalid")
        except DisplayCardError:
            raise
        except ValueError as error:
            raise DisplayCardError("display_card_path_invalid") from error
        except OSError as error:
            LOGGER.warning(
                "display_card_file_access_failed path=%s code=%s errno=%s winerror=%s",
                content.path,
                file_access_code(error),
                error.errno,
                getattr(error, "winerror", None),
            )
            raise DisplayCardError(DISPLAY_CARD_PATH_UNAVAILABLE) from error
        try:
            with source.open("rb") as stream:
                encoded_source = stream.read()
            value = json.loads(encoded_source.decode(DISPLAY_CARD_ENCODING))
        except OSError as error:
            LOGGER.warning(
                "display_card_file_access_failed path=%s code=%s errno=%s winerror=%s",
                content.path,
                file_access_code(error),
                error.errno,
                getattr(error, "winerror", None),
            )
            raise DisplayCardError(DISPLAY_CARD_PATH_UNAVAILABLE) from error
        except (UnicodeError, json.JSONDecodeError) as error:
            raise DisplayCardError("display_card_content_invalid") from error
    if not isinstance(value, Mapping):
        raise DisplayCardError("display_card_content_invalid")
    normalized = registry.validate(card_type, value)
    encoded = json.dumps(normalized, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    encoded_size = len(encoded.encode(DISPLAY_CARD_ENCODING))
    return normalized, sha256(encoded.encode(DISPLAY_CARD_ENCODING)).hexdigest(), encoded_size


def card_identity(session_id: str, turn_id: str, card_type: str, content_digest: str) -> str:
    """Return a stable card id scoped to one session turn and payload."""

    source = DISPLAY_CARD_IDENTITY_SEPARATOR.join((session_id, turn_id, card_type, content_digest))
    digest = sha256(source.encode(DISPLAY_CARD_ENCODING)).hexdigest()
    return f"{DISPLAY_CARD_ID_PREFIX}-{digest}"


def session_cards(
    events: ProductEventStore, session_id: str, card_type: str
) -> list[dict[str, Any]]:
    """Read durable typed cards, including sessions beyond one replay page."""
    result: list[dict[str, Any]] = []
    cursor = 0
    while records := events.replay(session_id, after_seq=cursor):
        result.extend(
            record.payload
            for record in records
            if record.kind == PRODUCT_EVENT_DISPLAY_CARD and record.payload.get("type") == card_type
        )
        cursor = records[-1].product_seq
    return result
