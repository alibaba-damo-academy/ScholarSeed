"""Live account admission and the common model policy for memory producers."""

from __future__ import annotations

from dataclasses import replace

from fastapi import HTTPException, Request

from service.identity.utils import LOCAL_USER_ID, request_owner_id
from service.platform.inference import ReasoningPolicy

MEMORY_LOGIN_REQUIRED = "memory_login_required"
MEMORY_MODEL_KEY = "qwen3.8-max"
MEMORY_REASONING_EFFORT = "medium"


class MemoryAccess:
    def __init__(self, authenticated, owner_for_actor):
        self.authenticated = authenticated
        self.owner_for_actor = owner_for_actor
        self._actors: dict[str, str] = {}

    def bind(self, owner: str, actor: str) -> str:
        if (
            not actor
            or actor == LOCAL_USER_ID
            or self.owner_for_actor(actor) != owner
            or not self.authenticated(actor)
        ):
            raise PermissionError(MEMORY_LOGIN_REQUIRED)
        self._actors[owner] = actor
        return actor

    def actor(self, owner: str) -> str:
        return self.bind(owner, self._actors.get(owner, ""))

    def available(self, owner: str) -> bool:
        try:
            self.actor(owner)
            return True
        except PermissionError:
            return False

    async def require_request(self, request: Request) -> None:
        # Machine ownership is not proof of login, even when auth-mode is off.
        try:
            self.bind(request_owner_id(request), str(getattr(request.state, "user_id", "")))
        except PermissionError as error:
            raise HTTPException(401, MEMORY_LOGIN_REQUIRED) from error


class MemoryProvider:
    def __init__(self, provider, access: MemoryAccess):
        self.provider, self.access = provider, access

    def available(self):
        return self.provider.available()

    async def invoke(self, request, *, observer=None):
        self.access.bind(request.owner_id, request.user_id)
        result = await self.provider.invoke(
            replace(
                request,
                model_key=MEMORY_MODEL_KEY,
                reasoning_effort=MEMORY_REASONING_EFFORT,
                reasoning_policy=ReasoningPolicy.DEFAULT,
                thinking=None,
                exact_model=True,
            ),
            observer=observer,
        )
        # A result arriving after logout must not be published into memory.
        self.access.bind(request.owner_id, request.user_id)
        return result

    async def cancel(self, *, invocation_id, owner_id):
        return await self.provider.cancel(invocation_id=invocation_id, owner_id=owner_id)
