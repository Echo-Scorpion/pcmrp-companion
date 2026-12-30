"""One calendar contract for assigned checks and proposed procedure schedules."""

from datetime import date
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .policy_values import Model

TaskDate = Annotated[date, Field(ge=date(2000, 1, 1), le=date(2199, 12, 31))]
TaskZone = Literal[
    "America/Chicago",
    "America/New_York",
    "America/Denver",
    "America/Phoenix",
    "America/Los_Angeles",
    "America/Anchorage",
    "Pacific/Honolulu",
    "UTC",
]


class TaskSchedule(Model):
    first_on: TaskDate
    due_time: Annotated[str, Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")]
    zone: TaskZone = "America/Chicago"
    repeat: Literal["once", "daily", "weekdays", "weekly", "monthly"] = "once"
    every: Annotated[int, Field(ge=1, le=52)] = 1
    through: TaskDate | None = None
    remind_minutes: Annotated[int, Field(ge=0, le=1440)] = 30

    @model_validator(mode="after")
    def calendar(self):
        if self.repeat == "once":
            if self.through is not None or self.every != 1:
                raise ValueError("One-time work has one deadline")
        elif not self.through or not 0 <= (self.through - self.first_on).days <= 1827:
            raise ValueError("Choose an end date within five years of the first check")
        if self.repeat == "weekdays" and (self.first_on.weekday() >= 5 or self.every != 1):
            raise ValueError("Choose a weekday to begin Monday to Friday checks")
        return self
