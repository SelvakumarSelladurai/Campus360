import asyncio
import csv
import io
import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from pydantic import ValidationError

from campus360.department_models import DepartmentProfile
from campus360.departments import Departments
from campus360.main import create_app
from campus360.rbac import AuthorizationError
from campus360.resource_models import (
    ArchiveTarget, Availability, Building, Eligibility, Equipment, Floor, Maintenance, Room,
    RoomUpdate, Suitability, TypeOptions, Version,
)
from campus360.resources import HEADERS, Resources
from campus360.store import AuthStore


class ResourceTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.store = AuthStore(Path(directory.name) / "resources.sqlite")
        self.store.initialize()
        self.resources = Resources(self.store)
        self.departments = Departments(self.store)
        with self.store.connect() as db:
            db.executemany("INSERT INTO institutions(id,name) VALUES (?,?)",[(1,"Campus A"),(2,"Campus B")])
            for user,institution,role in ((1,1,"administrator"),(2,2,"administrator"),(3,1,"faculty"),(4,1,"student")):
                db.execute("INSERT INTO users(id,name,email,password_hash) VALUES (?,?,?,'fixture')",
                           (user,f"User {user}",f"user{user}@example.test"))
                db.execute("INSERT INTO memberships(user_id,institution_id,role) VALUES (?,?,?)",(user,institution,role))
        self.department = self.departments.save(1,1,DepartmentProfile(code="CS",name="Computing"))
        self.other = self.departments.save(1,1,DepartmentProfile(code="EE",name="Electronics"))
        self.external = self.departments.save(2,2,DepartmentProfile(code="CS",name="Other computing"))
        self.building,self.floor = self.facility(1,"SCI")
        self.foreign_building,self.foreign_floor = self.facility(2,"SCI")

    def facility(self,institution,code):
        key = self.resources.save_facility(institution,institution,"buildings",Building(code=code,name=code))["id"]
        floor = self.resources.save_facility(institution,institution,"floors",Floor(code="G",name="Ground",level=0),building=key)["id"]
        return key,floor

    def room(self,number="101",floor=None,status="operational"):
        data = Room(number=number,name=f"Room {number}",floorId=floor or self.floor,roomType="Classroom",capacity=30,status=status)
        return self.resources.save_room(1,1,data)["id"]

    def detail(self,key,actor=1,institution=1):
        return self.resources.detail(actor,institution,key,1)

    def head(self):
        self.departments.assign(1,1,self.department,1,3)
        assignment = self.departments.detail(1,1,self.department)["assignments"][0]["id"]
        self.departments.head(1,1,self.department,2,assignment)

    def test_buildings_floors_and_room_identifiers(self):
        key = self.room("lab-a")
        self.assertEqual(self.detail(key)["room"]["number"],"LAB-A")
        with self.assertRaises(AuthorizationError):
            self.room("LAB-A")
        second_floor = self.resources.save_facility(1,1,"floors",Floor(code="F1",name="First",level=1),building=self.building)["id"]
        with self.assertRaises(AuthorizationError):
            self.room("LAB-A",second_floor)
        with self.assertRaises(AuthorizationError):
            self.resources.save_facility(1,1,"floors",Floor(code="FX",name="Duplicate",level=1),building=self.building)
        other_building,other_floor = self.facility(1,"ANNEX")
        self.room("LAB-A",other_floor)
        with self.assertRaises(AuthorizationError):
            self.room("FOREIGN",self.foreign_floor)
        with self.assertRaises(AuthorizationError):
            self.detail(key,2,2)
        with self.assertRaises(ValidationError):
            Room(number="101",name="Bad",floorId=self.floor,roomType="Classroom",capacity=0)
        self.resources.options(1,1,TypeOptions(version=0,types=["Classroom","Studio"]))
        self.resources.save_room(1,1,Room(number="S1",name="Studio",floorId=self.floor,roomType="Studio",capacity=5))
        data = self.resources.directory(1,1,"sci",{"capacity":20},"capacity","desc",1)
        self.assertEqual(data["total"],1)
        self.assertEqual(data["items"][0]["id"],key)
        with self.store.connect() as db:
            self.assertEqual(list(db.execute("PRAGMA foreign_key_check")),[])
        self.store.initialize()
        self.assertEqual(self.detail(key)["room"]["floorId"],self.floor)
        self.assertNotEqual(other_building,self.building)

    def test_department_scope_and_shared_rooms(self):
        dedicated,shared,restricted,general = (self.room(str(i)) for i in range(1,5))
        for key,owner,allowed in ((dedicated,self.department,[]),(shared,None,[self.department]),(restricted,None,[self.other])):
            self.resources.change(1,1,key,"eligibility",Eligibility(version=1,departmentId=owner,allowedDepartments=allowed))
        with self.assertRaises(AuthorizationError):
            self.resources.change(1,1,general,"eligibility",Eligibility(version=1,departmentId=self.external))
        self.head()
        result = self.resources.directory(3,1,"",{},"name","asc",1)
        self.assertEqual({row["id"] for row in result["items"]},{dedicated,shared,general})
        with self.assertRaises(AuthorizationError):
            self.detail(restricted,3)
        with self.assertRaises(AuthorizationError):
            self.detail(general,4)
        with self.assertRaises(AuthorizationError):
            self.resources.change(3,1,dedicated,"equipment",Equipment(version=2,items=[]))
        self.assertEqual(self.resources.facilities(3,1,"departments","",1)["total"],1)

    def test_availability_exceptions_maintenance_and_resource_checks(self):
        key = self.room()
        self.resources.change(1,1,key,"equipment",Equipment(version=1,items=[{"name":"Projector","quantity":2}]))
        self.resources.change(1,1,key,"eligibility",Eligibility(version=2,activities=["lecture"]))
        weekly = {"weekday":0,"kind":"available","start":"09:00","end":"17:00"}
        exception = {"date":"2030-01-07","kind":"unavailable","start":"10:00","end":"11:00"}
        with self.assertRaises(ValidationError):
            Availability(version=3,windows=[weekly,{**weekly,"start":"10:00"}])
        self.resources.change(1,1,key,"availability",Availability(version=3,windows=[weekly,exception]))
        def check(start,end,**fields):
            request = Suitability(**{"start":f"2030-01-07T{start}","end":f"2030-01-07T{end}",
                                     "activity":"lecture","minimumCapacity":20,**fields})
            return self.resources.suitability(1,1,key,request)
        self.assertTrue(check("09:00","10:00",equipment=[{"name":"projector","quantity":2}])["eligible"])
        self.assertFalse(check("09:30","10:30")["eligible"])
        self.assertFalse(check("08:00","09:00")["eligible"])
        self.assertFalse(check("11:00","11:30",activity="laboratory",minimumCapacity=31)["eligible"])
        closure = Maintenance(version=4,kind="closure",name="Inspection",start="2030-01-07T11:00",end="2030-01-07T12:00")
        marker = self.resources.maintenance(1,1,key,closure)["id"]
        self.assertFalse(check("11:00","11:30")["eligible"])
        with self.assertRaises(ValidationError):
            Maintenance(version=5,kind="maintenance",name="Bad",start="2030-01-07T12:00",end="2030-01-07T11:00")
        with self.assertRaises(AuthorizationError):
            self.resources.maintenance(1,1,key,closure.model_copy(update={"version":5}))
        self.resources.maintenance(1,1,key,Version(version=5),cancel=marker)
        self.assertTrue(check("11:00","11:30")["eligible"])
        self.assertIsNotNone(self.detail(key)["maintenance"][0]["cancelledAt"])

    def test_import_archive_and_audit_history(self):
        def content(*numbers):
            output = io.StringIO()
            writer = csv.writer(output)
            writer.writerow(HEADERS)
            for number in numbers:
                writer.writerow([number,"=Lab",self.floor,"Classroom",20,"inactive"])
            return output.getvalue()
        data = content("A1","B1")
        self.assertEqual(self.resources.import_csv(1,1,data,True)["errors"],[])
        self.assertEqual(self.resources.overview(1,1)["stats"]["rooms"],0)
        self.assertTrue(self.resources.import_csv(1,1,content("A1","A1"),False)["errors"])
        self.assertEqual(self.resources.overview(1,1)["stats"]["rooms"],0)
        with ThreadPoolExecutor(2) as pool:
            result = list(pool.map(lambda _: self.resources.import_csv(1,1,data,False),range(2)))
        self.assertEqual(sorted(row["alreadyImported"] for row in result),[False,True])
        self.assertIn("'=Lab",self.resources.export(1,1))
        first,second = self.resources.directory(1,1,"",{},"name","asc",1)["items"]
        pending = Maintenance(version=first["version"],kind="maintenance",name="Repair",start="2099-01-07T11:00",end="2099-01-07T12:00")
        marker = self.resources.maintenance(1,1,first["id"],pending)["id"]
        with self.assertRaises(AuthorizationError):
            self.resources.archive(1,1,[ArchiveTarget(id=second["id"],version=second["version"]),ArchiveTarget(id=first["id"],version=2)])
        self.assertEqual(self.detail(second["id"])["room"]["status"],"inactive")
        self.resources.maintenance(1,1,first["id"],Version(version=2),cancel=marker)
        result = self.resources.archive(1,1,[ArchiveTarget(id=first["id"],version=3),ArchiveTarget(id=second["id"],version=1)])
        self.assertEqual(result["archived"],2)
        self.assertEqual(self.detail(first["id"])["maintenanceTotal"],1)
        with self.assertRaises(AuthorizationError):
            self.resources.save_room(1,1,RoomUpdate(version=4,number="A1",name="Archived",floorId=self.floor,
                                                     roomType="Classroom",capacity=12),first["id"])
        with self.store.connect() as db:
            actions = {row[0] for row in db.execute("SELECT action FROM audit_logs WHERE action LIKE 'resources.%'")}
        self.assertTrue({"resources.rooms_imported","resources.room_archived","resources.maintenance_cancelled","resources.rooms_exported"}<=actions)

    def test_http_direct_access_and_origin_protection(self):
        key = self.room()
        app = create_app(self.store.path,secure_cookie=False)
        student = self.store.create_session(4,"fixture",None)
        admin = self.store.create_session(1,"fixture",None)

        async def request(method,endpoint,token,origin="http://localhost:5173",body=None):
            messages = []
            sent = False
            async def receive():
                nonlocal sent
                if sent:
                    await asyncio.Event().wait()
                sent = True
                return {"type":"http.request","body":json.dumps(body).encode(),"more_body":False}
            async def send(message):
                messages.append(message)
            scope = {"type":"http","asgi":{"version":"3.0","spec_version":"2.4"},"method":method,"scheme":"http",
                     "path":endpoint,"query_string":b"","headers":[(b"content-type",b"application/json"),
                        (b"cookie",f"campus360_session={token}".encode()),(b"origin",origin.encode())]}
            await app(scope,receive,send)
            return next(item["status"] for item in messages if item["type"]=="http.response.start")

        async def run():
            endpoint = f"/api/workspace/resources/rooms/{key}"
            self.assertEqual(await request("GET",endpoint,student),403)
            self.assertEqual(await request("GET",endpoint,admin),200)
            self.assertEqual(await request("PUT",endpoint+"/equipment",admin,"https://other.test",{"version":1,"items":[]}),403)
        asyncio.run(run())
