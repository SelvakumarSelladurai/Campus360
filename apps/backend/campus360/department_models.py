from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

PositiveId = Annotated[int, Field(strict=True, gt=0, le=9_007_199_254_740_991)]


class DepartmentProfile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
    code: Annotated[str, StringConstraints(
        strip_whitespace=True, to_upper=True, pattern=r"^[A-Za-z0-9][A-Za-z0-9-]{0,19}$",
    )]
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""
    email: Annotated[str, StringConstraints(
        strip_whitespace=True, max_length=254, pattern=r"^(?:[^\s@]+@[^\s@]+\.[^\s@]+)?$",
    )] = ""
    phone: Annotated[str, StringConstraints(strip_whitespace=True, max_length=35, pattern=r"^[0-9+(). -]*$")] = ""
    establishedOn: date | None = None

    @field_validator("establishedOn")
    @classmethod
    def not_in_future(cls, value):
        if value is not None and value > date.today():
            raise ValueError("Establishment date cannot be in the future.")
        return value


class DepartmentUpdate(DepartmentProfile):
    version: PositiveId


class DepartmentVersion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: PositiveId


class DepartmentStatus(DepartmentVersion):
    status: Literal["active", "inactive", "archived"]


class DepartmentMember(DepartmentVersion):
    memberId: PositiveId


class DepartmentHead(DepartmentVersion):
    assignmentId: PositiveId | None
