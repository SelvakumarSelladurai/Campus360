from datetime import date as CalendarDate, time
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, model_validator

from .academic_models import Id
from .settings_models import Name, SettingsModel
from .student_models import Email, Phone

FacultyStatus = Literal["active", "inactive", "archived"]
Notes = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]


class FacultyProfile(SettingsModel):
    name: Name
    email: Email
    phone: Phone = ""
    designation: Name
    employmentType: Name
    qualification: Notes = ""
    experienceMonths: int = Field(default=0, ge=0, le=960)
    workloadMinutes: int = Field(ge=60, le=3600)


class FacultyOnboarding(SettingsModel):
    profile: FacultyProfile
    departmentId: Id
    joiningDate: CalendarDate


class FacultyUpdate(SettingsModel):
    profile: FacultyProfile
    version: int = Field(ge=1)


class FacultyVersion(SettingsModel):
    version: int = Field(ge=1)


class FacultyMovement(FacultyVersion):
    departmentId: Id | None = None
    status: FacultyStatus | None = None
    effectiveOn: CalendarDate

    @model_validator(mode="after")
    def one_change(self):
        if (self.departmentId is None) == (self.status is None):
            raise ValueError("Choose a transfer or a status change.")
        return self


class AvailabilityWindow(SettingsModel):
    kind: Literal["available", "unavailable"] = "unavailable"
    weekday: int | None = Field(default=None, ge=0, le=6)
    date: CalendarDate | None = None
    start: time
    end: time

    @model_validator(mode="after")
    def valid_window(self):
        if (self.weekday is None) == (self.date is None):
            raise ValueError("Choose a recurring weekday or a specific date.")
        if any(clock.tzinfo is not None or clock.second or clock.microsecond for clock in (self.start, self.end)) or self.start >= self.end:
            raise ValueError("Use local times with the end after the start.")
        return self


class AvailabilityUpdate(FacultyVersion):
    windows: list[AvailabilityWindow] = Field(max_length=60)

    @model_validator(mode="after")
    def disjoint(self):
        for index, left in enumerate(self.windows):
            for right in self.windows[index + 1:]:
                if (left.weekday, left.date) == (right.weekday, right.date) and left.start < right.end and right.start < left.end:
                    raise ValueError("Availability windows in the same group cannot overlap.")
        return self


class TeachingOffering(SettingsModel):
    subjectId: Id
    sectionId: Id
    semester: int = Field(ge=1, le=24)
    termStart: CalendarDate


class TeachingAllocation(SettingsModel):
    facultyId: Id
    weeklyMinutes: int = Field(ge=15, le=2400, multiple_of=15)


class EmploymentOptions(SettingsModel):
    version: int = Field(ge=0)
    designations: list[Name] = Field(min_length=1, max_length=60)
    employmentTypes: list[Name] = Field(min_length=1, max_length=60)

    @model_validator(mode="after")
    def unique(self):
        for values in (self.designations, self.employmentTypes):
            if len({value.casefold() for value in values}) != len(values):
                raise ValueError("Employment options must be unique.")
        return self


class FacultyVersionWithId(FacultyVersion):
    id: Id



class FacultyBulk(SettingsModel):
    effectiveOn: CalendarDate
    faculty: list[FacultyVersionWithId] = Field(min_length=1, max_length=50)
