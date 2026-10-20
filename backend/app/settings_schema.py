from typing import Annotated, Any, Literal

from pydantic import ConfigDict, Field, field_validator

from app.auth import WireModel

TeamNumber = Annotated[int, Field(strict=True, ge=1, le=99999)]


class NotificationPreferences(WireModel):
    model_config = ConfigDict(extra="allow", strict=True)

    announcements: bool = True
    direct_messages: bool = True
    event_chat: Literal["off", "mentions", "all"] = "all"
    muted_channel_ids: list[str] = Field(default_factory=list, max_length=50)
    our_match_queue: bool = True
    watched_match_queue: bool = False
    match_lead_minutes: int = Field(default=10, ge=2, le=30)
    match_results: bool = True


class HelpPreferences(WireModel):
    model_config = ConfigDict(extra="allow", strict=True)

    underline: Literal["all", "first", "off"] | None = None
    open_with: Literal["long-press", "tap"] = "long-press"
    completed_guides: list[str] = Field(default_factory=list, max_length=100)

    @field_validator("underline", mode="before")
    @classmethod
    def non_null_underline(cls, value):
        if value is None:
            raise ValueError("Omit underline instead of setting it to null")
        return value


class PreferenceDocument(WireModel):
    model_config = ConfigDict(extra="allow", strict=True)

    v: Literal[1] = 1
    scouter_level: Literal["new", "experienced"] = "new"
    last_active_event_key: (
        Annotated[str, Field(pattern=r"^[0-9]{4}[a-z0-9]+$")] | None
    ) = None
    watched_teams: list[TeamNumber] = Field(default_factory=list, max_length=50)
    theme: Literal["system", "light", "dark"] = "system"
    home_layout: Any = None
    team_list_columns: (
        Annotated[list[str], Field(min_length=2, max_length=4)] | None
    ) = None
    notifications: NotificationPreferences = Field(
        default_factory=NotificationPreferences
    )
    snippets: (
        Annotated[list[Annotated[str, Field(max_length=60)]], Field(max_length=30)]
        | None
    ) = None
    celebrate: bool = True
    app_background: str = Field(default="none", max_length=80)
    dismissed_tips: list[str] = Field(default_factory=list, max_length=100)
    help: HelpPreferences | None = None
