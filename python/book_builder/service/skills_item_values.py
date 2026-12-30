"""A reviewed change to one current training requirement. No grade fields or file bytes."""

from pydantic import model_validator

from .api_contract import Revision
from .controlled_values import Code
from .lean_values import LeanBody, LeanId, LeanLabel
from .policy_values import Model
from .sop_values import SopDigest, SopLink


class SkillsManual(Model):
    code: Code
    revision: Revision
    sha256: SopDigest


class SkillsItemLink(Model):
    skill_id: LeanId
    skill: LeanLabel
    previous_procedure_id: LeanId | None = None
    previous_manual: SkillsManual | None = None
    procedure: SopLink | None = None
    manual: SkillsManual | None = None

    @model_validator(mode="after")
    def one_destination(self):
        if self.previous_manual and self.previous_procedure_id:
            raise ValueError("Choose one original training item")
        if bool(self.procedure) == bool(self.manual):
            raise ValueError("Choose one approved procedure or managed document")
        if self.manual and self.manual == self.previous_manual:
            raise ValueError("Choose a different document or revision")
        return self


class SkillsItemCourse(Model):
    course_id: LeanId
    title: LeanLabel
    revision: Revision


class SkillsItemPreview(Model):
    link: SkillsItemLink
    targets: int
    assessed: int
    open_assignments: int
    courses: tuple[SkillsItemCourse, ...]
    preview: SopDigest


class SkillsItemSave(LeanBody):
    link: SkillsItemLink
    preview: SopDigest
