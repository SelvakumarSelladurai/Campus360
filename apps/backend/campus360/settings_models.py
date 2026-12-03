from datetime import date, time
from typing import Annotated, Literal
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

ShortText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=160)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
Domain = Annotated[str, StringConstraints(
    strip_whitespace=True, to_lower=True, max_length=253,
    pattern=r"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$",
)]
BasicRole = Literal["student", "faculty", "staff", "parent", "principal", "hod"]


class SettingsModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class General(SettingsModel):
    name: Name
    code: Annotated[str, StringConstraints(strip_whitespace=True, to_upper=True, pattern=r"^[A-Za-z0-9][A-Za-z0-9-]{1,19}$")] | None = None
    institutionType: Literal["", "university", "college", "school", "other"] = ""
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""
    establishedYear: int | None = Field(default=None, ge=1000)
    email: Annotated[str, StringConstraints(
        strip_whitespace=True, max_length=254, pattern=r"^(?:[^\s@]+@[^\s@]+\.[^\s@]+)?$",
    )] = ""
    phone: Annotated[str, StringConstraints(strip_whitespace=True, max_length=35, pattern=r"^[0-9+() .-]*$")] = ""
    website: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""
    address: ShortText = ""
    city: ShortText = ""
    region: ShortText = ""
    postalCode: ShortText = ""
    country: ShortText = ""
    status: Literal["active", "inactive"] = "active"

    @field_validator("establishedYear")
    @classmethod
    def past_year(cls, value):
        if value is not None and value > date.today().year:
            raise ValueError("Established year cannot be in the future.")
        return value

    @field_validator("website")
    @classmethod
    def public_website(cls, value):
        if value:
            url = urlsplit(value)
            if url.scheme not in ("http", "https") or not url.hostname or url.username or url.password:
                raise ValueError("Enter a valid HTTP or HTTPS website without credentials.")
        return value


class Branding(SettingsModel):
    accent: Annotated[str, StringConstraints(pattern=r"^#[a-fA-F0-9]{6}$")] = "#514acb"

    @field_validator("accent")
    @classmethod
    def readable_accent(cls, value):
        channels = [int(value[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
        luminance = sum(c * weight for c, weight in zip(linear, (0.2126, 0.7152, 0.0722)))
        if 1.05 / (luminance + 0.05) < 4.5:
            raise ValueError("Choose a darker accent for readable text on white.")
        return value.lower()


class Regional(SettingsModel):
    timezone: Annotated[str, StringConstraints(min_length=1, max_length=64)] = "UTC"
    dateFormat: Literal["iso", "day-first", "month-first"] = "iso"
    timeFormat: Literal["12h", "24h"] = "24h"
    workingDays: list[Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"]] = Field(default_factory=list, max_length=7)
    opensAt: time | None = None
    closesAt: time | None = None

    @model_validator(mode="after")
    def schedule(self):
        try:
            ZoneInfo(self.timezone)
        except (ValueError, ZoneInfoNotFoundError) as cause:
            raise ValueError("Use a valid IANA timezone such as Asia/Kolkata.") from cause
        if len(set(self.workingDays)) != len(self.workingDays):
            raise ValueError("Working days must be unique.")
        if (self.opensAt is None) != (self.closesAt is None):
            raise ValueError("Provide both operating times or leave them blank.")
        if self.opensAt and self.closesAt:
            if any(t.tzinfo is not None or t.second or t.microsecond for t in (self.opensAt, self.closesAt)):
                raise ValueError("Use local hour and minute values for operating times.")
            if self.opensAt >= self.closesAt:
                raise ValueError("Closing time must follow opening time.")
        return self


class Period(SettingsModel):
    name: Name
    start: date
    end: date

    @model_validator(mode="after")
    def ordered_dates(self):
        if self.start > self.end:
            raise ValueError("End date must be on or after start date.")
        return self


def disjoint(periods):
    ordered = sorted(periods, key=lambda period: period.start)
    if any(left.end >= right.start for left, right in zip(ordered, ordered[1:])):
        raise ValueError("Academic periods cannot overlap.")


class AcademicYear(Period):
    current: bool = False
    terms: list[Period] = Field(default_factory=list, max_length=12)

    @model_validator(mode="after")
    def check_terms(self):
        disjoint(self.terms)
        if any(term.start < self.start or term.end > self.end for term in self.terms):
            raise ValueError("Terms must fall within their academic year.")
        return self


class Holiday(SettingsModel):
    name: Name
    date: date


class Academic(SettingsModel):
    years: list[AcademicYear] = Field(default_factory=list, max_length=30)
    holidays: list[Holiday] = Field(default_factory=list, max_length=120)

    @model_validator(mode="after")
    def check_calendar(self):
        disjoint(self.years)
        if sum(year.current for year in self.years) > 1:
            raise ValueError("Only one academic year can be current.")
        if len({holiday.date for holiday in self.holidays}) != len(self.holidays):
            raise ValueError("Holiday dates must be unique.")
        return self


class MembershipPolicy(SettingsModel):
    accessRequestsEnabled: bool = True
    invitationHours: int = Field(default=24, ge=1, le=168)
    defaultRole: BasicRole = "student"
    emailDomains: list[Domain] = Field(default_factory=list, max_length=30)

    @field_validator("emailDomains")
    @classmethod
    def unique_domains(cls, values):
        if len(values) != len(set(values)):
            raise ValueError("Email domains must be unique.")
        return values


class InstitutionSettings(SettingsModel):
    general: General
    branding: Branding = Field(default_factory=Branding)
    regional: Regional = Field(default_factory=Regional)
    academic: Academic = Field(default_factory=Academic)
    membership: MembershipPolicy = Field(default_factory=MembershipPolicy)


class SettingsUpdate(SettingsModel):
    version: int = Field(ge=0)
    settings: InstitutionSettings


class WorkspacePresentation(SettingsModel):
    accent: str
    hasLogo: bool
    version: int
    timezone: str
    dateFormat: Literal["iso", "day-first", "month-first"]
    timeFormat: Literal["12h", "24h"]
    defaultRole: BasicRole
