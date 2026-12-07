import csv
import io
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from unittest.mock import patch

from pydantic import ValidationError

import test_students
from campus360.faculty import Faculty, HEADERS
from campus360.faculty_models import (
    AvailabilityUpdate, EmploymentOptions, FacultyBulk, FacultyMovement, FacultyOnboarding, TeachingAllocation, TeachingOffering,
)
from campus360.rbac import AuthorizationError, RoleStore
from campus360.students import Students


class FacultyTests(unittest.TestCase):
    def setUp(self):
        self.fixture = test_students.StudentTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.store = self.fixture.store
        self.faculty = Faculty(self.store)
        self.department = self.fixture.department
        self.term = self.fixture.start
        with self.store.connect() as db:
            self.subject = db.execute("SELECT id FROM academic_subjects WHERE code='CS1' AND institution_id=1").fetchone()[0]

    def data(self, number, department=None, email=None):
        return FacultyOnboarding(
            departmentId=department or self.department, joiningDate=self.term,
            profile={"name": f"Faculty {number}", "email": email or f"faculty{number}@example.test",
                     "designation": "Lecturer", "employmentType": "Full-time", "qualification": "Private qualification",
                     "workloadMinutes": 120},
        )

    def add(self, number, department=None, email=None):
        return self.faculty.onboard(1, 1, self.data(number, department, email))["id"]

    def offering(self, term=None, subject=None, section=None, semester=1):
        data = TeachingOffering(subjectId=subject or self.subject, sectionId=section or self.fixture.section,
                                semester=semester,termStart=term or self.term)
        return self.faculty.create_offering(1,1,data)["id"]

    def test_onboarding_configuration_uniqueness_scope_and_audit(self):
        one = self.add(1)
        self.assertEqual(self.faculty.detail(1,1,one)["faculty"]["employeeNumber"],"FAC-000001")
        with self.assertRaises(AuthorizationError):
            self.add(1)
        with self.assertRaises(AuthorizationError):
            self.faculty.detail(2,2,one)
        with self.assertRaises(AuthorizationError):
            self.faculty.onboard(3,1,self.data(3))
        values = EmploymentOptions(version=0,designations=["Professor"],employmentTypes=["Permanent"])
        self.faculty.employment_options(1,1,values)
        with self.assertRaises(AuthorizationError):
            self.add(2)
        with self.assertRaises(AuthorizationError):
            self.faculty.employment_options(1,1,values)
        with self.store.connect() as db:
            details = db.execute("SELECT details FROM audit_logs WHERE action='faculty.onboarded'").fetchone()[0]
            self.assertNotIn("qualification",details)
            self.assertNotIn("example.test",details)
            self.assertEqual(list(db.execute("PRAGMA foreign_key_check")),[])
        self.store.initialize()
        self.assertEqual(self.faculty.overview(1,1)["stats"]["active"],1)

    def test_transfers_and_versioned_archival_preserve_history(self):
        one = self.add(1)
        self.faculty.movement(1,1,one,FacultyMovement(version=1,departmentId=self.fixture.department_two,effectiveOn=self.term))
        with self.assertRaises(AuthorizationError):
            self.faculty.movement(1,1,one,FacultyMovement(version=1,status="inactive",effectiveOn=self.term))
        self.faculty.movement(1,1,one,FacultyMovement(version=2,status="inactive",effectiveOn=self.term))
        result = self.faculty.bulk(1,1,FacultyBulk(effectiveOn=self.term,faculty=[{"id":one,"version":3}]))
        self.assertEqual(result["archived"],1)
        detail = self.faculty.detail(1,1,one)
        self.assertEqual(detail["faculty"]["status"],"archived")
        self.assertEqual([item["department"] for item in detail["history"]],["EE","CS"])

    def test_teaching_workload_roster_and_account_revocation(self):
        first = self.add(3,email="test3@example.test")
        outsider = self.add(4,self.fixture.department_two)
        self.faculty.account(1,1,first,1,False)
        token = self.store.create_session(3,"fixture",None)
        self.assertIn("faculty:read_self",self.store.resolve_session(token)["permissions"])
        self.assertEqual(self.faculty.detail(3,1)["faculty"]["id"],first)
        with self.assertRaises(AuthorizationError):
            self.faculty.detail(3,1,outsider)
        with self.assertRaises(AuthorizationError):
            self.offering(semester=2)
        with self.assertRaises(AuthorizationError):
            self.offering(section=self.fixture.other_campus)
        offering = self.offering()
        with self.assertRaises(AuthorizationError):
            self.offering()
        with self.assertRaises(AuthorizationError):
            self.faculty.assign(1,1,offering,TeachingAllocation(facultyId=outsider,weeklyMinutes=60))
        assignment = self.faculty.assign(1,1,offering,TeachingAllocation(facultyId=first,weeklyMinutes=150))
        self.assertTrue(assignment["overloaded"])
        self.assertEqual(self.faculty.overview(1,1)["stats"]["overloaded"],1)
        self.assertEqual(self.faculty.detail(3,1)["workload"][0]["weeklyMinutes"],150)
        self.fixture.admit(7)
        self.fixture.admit(8,self.fixture.other_section)
        with patch.object(Students,"today",return_value=date.fromisoformat(self.term)):
            group = self.faculty.group(3,1,assignment["id"],1)
            self.assertEqual(group,{"items":[{"name":"Student 7","rollNumber":"R7"}],"total":1})
        with self.assertRaises(AuthorizationError):
            self.faculty.group(4,1,assignment["id"],1)
        with self.assertRaises(AuthorizationError):
            self.faculty.archive_offering(1,1,offering)
        self.faculty.end_assignment(1,1,assignment["id"])
        self.faculty.archive_offering(1,1,offering)
        self.assertEqual(self.faculty.detail(3,1)["assignmentTotal"],1)
        with self.assertRaises(AuthorizationError):
            self.faculty.group(3,1,assignment["id"],1)
        RoleStore(self.store).update_member(1,1,3,"faculty",True,"faculty",False)
        with self.assertRaises(AuthorizationError):
            self.faculty.detail(3,1)

    def test_departments_remain_the_source_of_hod_appointments(self):
        key = self.add(3,email="test3@example.test")
        self.faculty.account(1,1,key,1,False)
        departments = self.fixture.departments
        departments.assign(1,1,self.department,1,3)
        assignment = departments.detail(1,1,self.department)["assignments"][0]["id"]
        departments.head(1,1,self.department,2,assignment)
        self.assertTrue(self.faculty.detail(1,1,key)["faculty"]["isHead"])
        outsider = self.add(6,self.fixture.department_two)
        with self.assertRaises(AuthorizationError):
            self.faculty.detail(3,1,outsider)
        self.assertIsNone(self.faculty.detail(3,1,key)["faculty"]["profile"])
        with self.assertRaises(AuthorizationError):
            self.faculty.movement(1,1,key,FacultyMovement(version=2,departmentId=self.fixture.department_two,effectiveOn=self.term))
        with self.assertRaises(AuthorizationError):
            self.faculty.account(1,1,key,2,True)

    def test_atomic_csv_concurrency_and_availability(self):
        def content(*numbers):
            stream = io.StringIO()
            writer = csv.writer(stream)
            writer.writerow(HEADERS)
            for i in numbers:
                writer.writerow([f"=Faculty {i}",f"faculty{i}@example.test",self.department,self.term,"Lecturer","Full-time",120])
            return stream.getvalue()
        valid = content(2,3)
        self.assertFalse(self.faculty.import_csv(1,1,valid,True)["errors"])
        self.assertTrue(self.faculty.import_csv(1,1,content(2,2),False)["errors"])
        self.assertEqual(self.faculty.overview(1,1)["stats"]["total"],0)
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(lambda _: self.faculty.import_csv(1,1,valid,False),range(2)))
        self.assertEqual(sorted(row["alreadyImported"] for row in results),[False,True])
        exported = self.faculty.export(1,1)
        self.assertIn("'=Faculty",exported)
        self.assertNotIn("example.test",exported)
        window = {"weekday":0,"start":"08:00","end":"09:30"}
        with self.assertRaises(ValidationError):
            AvailabilityUpdate(version=1,windows=[window,window])
        self.faculty.availability(1,1,1,AvailabilityUpdate(version=1,windows=[window]))
        self.assertEqual(self.faculty.detail(1,1,1)["faculty"]["availability"][0]["weekday"],0)
