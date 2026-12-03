from datetime import date
from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from .academic_models import Code, Id
from .settings_models import Name, SettingsModel

StudentStatus = Literal["active", "inactive", "leave", "withdrawn", "completed", "graduated", "archived"]
StudentAction = Literal["promote", "transfer", "leave", "resume", "deactivate", "withdraw", "complete", "graduate", "archive"]
Email = Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=254,
                                        pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")]
Phone = Annotated[str, StringConstraints(strip_whitespace=True, max_length=35, pattern=r"^[0-9+() .-]*$")]


class Guardian(SettingsModel):
    name: Name
    relationship: Name
    email: Email | None = None
    phone: Phone = ""
    emergency: bool = False
    contactAllowed: bool = False


class StudentProfile(SettingsModel):
    name: Name
    email: Email
    phone: Phone = ""
    address: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] = ""
    guardians: list[Guardian] = Field(default_factory=list, max_length=5)


class StudentPlacement(SettingsModel):
    sectionId: Id
    semester: int = Field(ge=1, le=24)
    termStart: date
    effectiveOn: date
    rollNumber: Code


class StudentAdmission(SettingsModel):
    profile: StudentProfile
    registrationNumber: Code
    admissionNumber: Code | None = None
    placement: StudentPlacement


class StudentEdit(SettingsModel):
    version: int = Field(ge=1)
    profile: StudentProfile


class StudentChange(SettingsModel):
    version: int = Field(ge=1)
    action: StudentAction
    effectiveOn: date
    placement: StudentPlacement | None = None


class StudentLink(SettingsModel):
    version: int = Field(ge=1)


class StudentCsv(SettingsModel):
    csv: str = Field(min_length=1, max_length=128_000)

class BulkTarget(SettingsModel):
    id: Id
    version: int = Field(ge=1)


class StudentBulkArchive(SettingsModel):
    effectiveOn: date
    students: list[BulkTarget] = Field(min_length=1, max_length=50)
