"""Built-in card types that the conversation bridge can publish directly."""

from types import MappingProxyType

from service.assistant.service.nextsteps import NEXT_STEPS_CARD, validate_next_steps_card
from service.scheduling.model import CARD_TYPE as SCHEDULE_CARD
from service.scheduling.model import validate_card as validate_schedule_card

DIRECT_CARD_VALIDATORS = MappingProxyType(
    {NEXT_STEPS_CARD: validate_next_steps_card, SCHEDULE_CARD: validate_schedule_card}
)
