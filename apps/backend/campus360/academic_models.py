from datetime import date
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, model_validator

from .settings_models import Academic, Name, Period, SettingsModel

Code = Annotated[str, StringConstraints(strip_whitespace=True, to_upper=True, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,29}$")]
Id = Annotated[int, Field(gt=0, le=9_007_199_254_740_991)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]
Status = Literal["active", "inactive", "archived"]


class AcademicRecord(SettingsModel):
    code: Code
    name: Name
    status: Status = "active"


class Degree(AcademicRecord):
    level: Literal["certificate", "diploma", "undergraduate", "postgraduate", "doctoral"]


class Program(AcademicRecord):
    degreeId: Id
    departmentId: Id
    durationMonths: int = Field(ge=1, le=144)
    semesterCount: int = Field(ge=1, le=24)
    semesterNames: list[Name] = Field(default_factory=list, max_length=24)
    description: Description = ""

    @model_validator(mode="after")
    def semester_structure(self):
        if not self.semesterNames:
            self.semesterNames = [f"Semester {number}" for number in range(1, self.semesterCount + 1)]
        if len(self.semesterNames) != self.semesterCount:
            raise ValueError("Provide a name for every semester or use the default names.")
        return self


class Subject(AcademicRecord):
    departmentId: Id
    category: Literal["theory", "practical", "laboratory", "elective"]
    credits: int = Field(ge=0, le=60)
    lectureHours: int = Field(default=0, ge=0, le=500)
    tutorialHours: int = Field(default=0, ge=0, le=500)
    practicalHours: int = Field(default=0, ge=0, le=500)
    description: Description = ""


class Regulation(AcademicRecord):
    yearStart: date
    description: Description = ""


class Allocation(SettingsModel):
    semester: int = Field(ge=1, le=24)
    subjectId: Id
    category: Literal["core", "elective"]


class Curriculum(AcademicRecord):
    programId: Id
    regulationId: Id
    revision: int = Field(ge=1, le=9999)
    requiredCredits: int = Field(ge=1, le=1000)
    allocations: list[Allocation] = Field(default_factory=list, max_length=400)
    status: Literal["draft", "published", "archived"] = "draft"


class Batch(AcademicRecord):
    programId: Id
    curriculumId: Id
    yearStart: date
    graduationYear: int = Field(ge=1900, le=2300)


class Section(AcademicRecord):
    batchId: Id
    capacity: int = Field(ge=1, le=10000)


class Event(AcademicRecord, Period):
    category: Literal["academic", "examination"]


class AcademicMutation(SettingsModel):
    version: int = Field(default=0, ge=0)
    record: dict


class PeriodsUpdate(SettingsModel):
    version: int = Field(ge=0)
    academic: Academic


MODELS = {
    "degrees": Degree, "programs": Program, "subjects": Subject, "regulations": Regulation,
    "curricula": Curriculum, "batches": Batch, "sections": Section, "events": Event,
}
