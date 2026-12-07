from datetime import date as CalendarDate, datetime, time
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, model_validator

from .academic_models import Code, Id
from .settings_models import Name, SettingsModel

RoomStatus = Literal["operational", "inactive", "archived"]
Activity = Literal["lecture", "laboratory", "seminar", "assessment", "event"]
Description = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]


class Version(SettingsModel):
    version: int = Field(ge=1)


class Building(SettingsModel):
    code: Code
    name: Name
    description: Description = ""


class BuildingUpdate(Building, Version):
    pass


class Floor(SettingsModel):
    code: Code
    name: Name
    level: int = Field(ge=-20, le=200)


class FloorUpdate(Floor, Version):
    pass


class Room(SettingsModel):
    number: Code
    name: Name
    floorId: Id
    roomType: Name
    capacity: int = Field(ge=1, le=50000)
    accessibility: Description = ""
    description: Description = ""
    status: Literal["operational", "inactive"] = "operational"


class RoomUpdate(Room, Version):
    pass


class Eligibility(Version):
    departmentId: Id | None = None
    allowedDepartments: list[Id] = Field(default_factory=list, max_length=100)
    activities: list[Activity] = Field(default_factory=list, max_length=5)

    @model_validator(mode="after")
    def valid_scope(self):
        if self.departmentId is not None and self.allowedDepartments:
            raise ValueError("Dedicated rooms already restrict access to the allocated department.")
        if len(set(self.allowedDepartments)) != len(self.allowedDepartments) or len(set(self.activities)) != len(self.activities):
            raise ValueError("Department and activity choices must be unique.")
        return self


class EquipmentItem(SettingsModel):
    name: Name
    quantity: int = Field(ge=1, le=10000)


class Equipment(Version):
    items: list[EquipmentItem] = Field(max_length=50)

    @model_validator(mode="after")
    def unique_names(self):
        if len({item.name.casefold() for item in self.items}) != len(self.items):
            raise ValueError("Use one entry per equipment type.")
        return self


class Window(SettingsModel):
    weekday: int | None = Field(default=None, ge=0, le=6)
    date: CalendarDate | None = None
    kind: Literal["available", "unavailable"]
    start: time
    end: time

    @model_validator(mode="after")
    def valid_window(self):
        if (self.weekday is None) == (self.date is None):
            raise ValueError("Select a weekday or a specific date.")
        if any(value.tzinfo is not None or value.second or value.microsecond for value in (self.start, self.end)) or self.start >= self.end:
            raise ValueError("Use increasing local times at minute precision.")
        return self


class Availability(Version):
    windows: list[Window] = Field(max_length=100)

    @model_validator(mode="after")
    def disjoint(self):
        groups = {}
        for window in self.windows:
            groups.setdefault((window.weekday, window.date), []).append(window)
        for group in groups.values():
            ordered = sorted(group, key=lambda window: window.start)
            if any(left.end > right.start for left, right in zip(ordered, ordered[1:])):
                raise ValueError("Windows for the same weekday or date cannot overlap.")
        return self


class LocalPeriod(SettingsModel):
    start: datetime
    end: datetime

    @model_validator(mode="after")
    def increasing_local_times(self):
        if any(value.tzinfo is not None or value.second or value.microsecond for value in (self.start, self.end)):
            raise ValueError("Use institution-local dates and times at minute precision.")
        if self.start >= self.end:
            raise ValueError("The end must follow the start.")
        return self


class Maintenance(LocalPeriod, Version):
    kind: Literal["maintenance", "closure"]
    name: Name


class Suitability(LocalPeriod):
    departmentId: Id | None = None
    activity: Activity
    minimumCapacity: int = Field(ge=1, le=50000)
    equipment: list[EquipmentItem] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def single_day(self):
        if self.start.date() != self.end.date():
            raise ValueError("Check one calendar day at a time.")
        if len({item.name.casefold() for item in self.equipment}) != len(self.equipment):
            raise ValueError("Use one entry per equipment type.")
        return self


class TypeOptions(SettingsModel):
    version: int = Field(ge=0)
    types: list[Name] = Field(min_length=1, max_length=50)

    @model_validator(mode="after")
    def unique_names(self):
        if len({item.casefold() for item in self.types}) != len(self.types):
            raise ValueError("Room types must be unique.")
        return self


class ArchiveTarget(Version):
    id: Id


class ResourceBulk(SettingsModel):
    rooms: list[ArchiveTarget] = Field(min_length=1, max_length=50)
