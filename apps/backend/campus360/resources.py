import csv
import io
import json
import sqlite3
from datetime import datetime, time
from hashlib import sha256
from time import time as timestamp
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from .campus_settings import read_settings
from .departments import HEAD_SCOPE
from .rbac import AuthorizationError, audit, effective_permissions
from .resource_models import Room
from .students import safe_csv

PAGE = 20
DEFAULT_TYPES = ["Classroom", "Laboratory", "Seminar hall", "Auditorium"]
HEADERS = ("number", "name", "floorId", "roomType", "capacity", "status")
KINDS = {"buildings": "resource_buildings", "floors": "resource_floors", "rooms": "resource_rooms"}


def migrate_resources(db):
    statements = (
        """CREATE TABLE IF NOT EXISTS resource_buildings (
            id INTEGER PRIMARY KEY, institution_id INTEGER NOT NULL REFERENCES institutions(id),
            code TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL COLLATE NOCASE, description TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
            UNIQUE(id,institution_id), UNIQUE(institution_id,code)
        )""",
        """CREATE TABLE IF NOT EXISTS resource_floors (
            id INTEGER PRIMARY KEY, institution_id INTEGER NOT NULL, building_id INTEGER NOT NULL,
            code TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL COLLATE NOCASE, level INTEGER NOT NULL,
            version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
            FOREIGN KEY(building_id,institution_id) REFERENCES resource_buildings(id,institution_id),
            UNIQUE(id,building_id,institution_id), UNIQUE(building_id,code), UNIQUE(building_id,level)
        )""",
        """CREATE TABLE IF NOT EXISTS resource_rooms (
            id INTEGER PRIMARY KEY, institution_id INTEGER NOT NULL, building_id INTEGER NOT NULL, floor_id INTEGER NOT NULL,
            number TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL COLLATE NOCASE, room_type TEXT NOT NULL COLLATE NOCASE,
            capacity INTEGER NOT NULL CHECK(capacity BETWEEN 1 AND 50000), accessibility TEXT NOT NULL, description TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('operational','inactive','archived')),
            department_id INTEGER, activities TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(activities)),
            equipment TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(equipment)),
            rules TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(rules)),
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
            FOREIGN KEY(floor_id,building_id,institution_id) REFERENCES resource_floors(id,building_id,institution_id),
            FOREIGN KEY(department_id,institution_id) REFERENCES departments(id,institution_id),
            UNIQUE(id,institution_id), UNIQUE(building_id,number)
        )""",
        """CREATE TABLE IF NOT EXISTS resource_room_departments (
            room_id INTEGER NOT NULL, institution_id INTEGER NOT NULL, department_id INTEGER NOT NULL,
            PRIMARY KEY(room_id,department_id),
            FOREIGN KEY(room_id,institution_id) REFERENCES resource_rooms(id,institution_id),
            FOREIGN KEY(department_id,institution_id) REFERENCES departments(id,institution_id)
        )""",
        """CREATE TABLE IF NOT EXISTS resource_maintenance (
            id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL, institution_id INTEGER NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('maintenance','closure')), name TEXT NOT NULL,
            starts_on TEXT NOT NULL, ends_on TEXT NOT NULL CHECK(ends_on > starts_on), cancelled_at INTEGER,
            FOREIGN KEY(room_id,institution_id) REFERENCES resource_rooms(id,institution_id)
        )""",
        """CREATE TABLE IF NOT EXISTS resource_options (
            institution_id INTEGER PRIMARY KEY REFERENCES institutions(id), version INTEGER NOT NULL CHECK(version>0),
            types TEXT NOT NULL CHECK(json_valid(types))
        )""",
        """CREATE TABLE IF NOT EXISTS resource_import_receipts (
            institution_id INTEGER NOT NULL REFERENCES institutions(id), digest TEXT NOT NULL,
            row_count INTEGER NOT NULL, PRIMARY KEY(institution_id,digest)
        )""",
        "CREATE INDEX IF NOT EXISTS resource_rooms_directory ON resource_rooms(institution_id,status,name)",
        "CREATE INDEX IF NOT EXISTS resource_rooms_floor ON resource_rooms(floor_id,building_id)",
        "CREATE INDEX IF NOT EXISTS resource_rooms_owner ON resource_rooms(institution_id,department_id)",
        "CREATE INDEX IF NOT EXISTS resource_maintenance_period ON resource_maintenance(room_id,starts_on,ends_on) WHERE cancelled_at IS NULL",
        "CREATE INDEX IF NOT EXISTS resource_maintenance_history ON resource_maintenance(room_id,id DESC)",
    )
    for statement in statements:
        db.execute(statement)


ROOM_JOIN = """FROM resource_rooms r JOIN resource_buildings b ON b.id=r.building_id
               JOIN resource_floors f ON f.id=r.floor_id LEFT JOIN departments owner ON owner.id=r.department_id"""
ROOM_FIELDS = """r.id,r.number,r.name,r.room_type AS roomType,r.status,r.capacity,r.version,
                 b.id AS buildingId,b.name AS building,f.id AS floorId,f.name AS floor,
                 r.department_id AS departmentId,owner.name AS department"""


def room_scope(db, actor, institution):
    if "resources:read" in effective_permissions(db, actor, institution):
        return "r.institution_id=?", (institution,)
    return f"""r.institution_id=? AND EXISTS (
        SELECT 1 FROM departments d WHERE d.institution_id=r.institution_id AND {HEAD_SCOPE} AND (
            r.department_id=d.id OR (r.department_id IS NULL AND (
                NOT EXISTS (SELECT 1 FROM resource_room_departments a WHERE a.room_id=r.id)
                OR EXISTS (SELECT 1 FROM resource_room_departments a WHERE a.room_id=r.id AND a.department_id=d.id)
            ))
        )
    )""", (institution, actor)


class Resources:
    def __init__(self, store):
        self.store = store

    @staticmethod
    def require(db, actor, institution, *permissions):
        if not set(permissions).issubset(effective_permissions(db, actor, institution)):
            raise AuthorizationError("Resource management permission required.")

    @staticmethod
    def record(db, institution, kind, key, version=None):
        row = db.execute(f"SELECT * FROM {KINDS[kind]} WHERE institution_id=? AND id=?", (institution,key)).fetchone()
        if row is None:
            raise AuthorizationError("Resource not found.",404)
        if version is not None and (row["version"] != version or (kind == "rooms" and row["status"] == "archived")):
            raise AuthorizationError("This resource changed or is archived. Reload before editing.",409)
        return row

    @staticmethod
    def touch(db, room):
        db.execute("UPDATE resource_rooms SET version=version+1,updated_at=? WHERE id=?",(int(timestamp()),room))

    @staticmethod
    def types(db, institution):
        row = db.execute("SELECT version,types FROM resource_options WHERE institution_id=?",(institution,)).fetchone()
        return {"version":row["version"],"types":json.loads(row["types"])} if row else {"version":0,"types":DEFAULT_TYPES}

    def options(self, actor, institution, update=None):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE" if update else "BEGIN")
            self.require(db,actor,institution,"resources:read")
            current = self.types(db,institution)
            if not update:
                return current
            self.require(db,actor,institution,"resources:configure")
            if update.version != current["version"]:
                raise AuthorizationError("Room types changed. Reload before saving.",409)
            db.execute("""
                INSERT INTO resource_options VALUES(?,?,?) ON CONFLICT(institution_id)
                DO UPDATE SET version=excluded.version,types=excluded.types
            """,(institution,update.version+1,json.dumps(update.types)))
            audit(db,actor,institution,"resources.types_updated","types",{"before":current["types"],"after":update.types})
            return self.types(db,institution)

    def facilities(self, actor, institution, kind, query, page, building=None):
        with self.store.connect() as db:
            db.execute("BEGIN")
            if kind in {"buildings","floors"}:
                self.require(db,actor,institution,"resources:read")
                table = KINDS[kind]
                fields = "r.id,r.code,r.name,r.version,r.description" if kind == "buildings" else """
                    r.id,r.code,r.name,r.version,r.level,r.building_id AS buildingId,
                    (SELECT name FROM resource_buildings b WHERE b.id=r.building_id) AS building
                """
            else:
                table = "departments"
                fields = "r.id,r.code,r.name"
            where = "r.institution_id=? AND (instr(lower(r.name),lower(?)) OR instr(lower(r.code),lower(?)))"
            params = (institution,query,query)
            if kind == "floors" and building is not None:
                where += " AND r.building_id=?"
                params += (building,)
            if kind == "departments":
                where += " AND r.status='active'"
                if "resources:read" not in effective_permissions(db,actor,institution):
                    where += " AND EXISTS (SELECT 1 FROM departments d WHERE d.id=r.id AND " + HEAD_SCOPE + ")"
                    params += (actor,)
            items = [dict(row) for row in db.execute(f"""
                SELECT {fields} FROM {table} r WHERE {where} ORDER BY r.name,r.id LIMIT ? OFFSET ?
            """,(*params,PAGE,(page-1)*PAGE))]
            total = db.execute(f"SELECT COUNT(*) FROM {table} r WHERE {where}",params).fetchone()[0]
            return {"institutionId":institution,"total":total,"items":items}

    def save_facility(self, actor, institution, kind, data, key=None, building=None):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db,actor,institution,"resources:read","resources:manage_facilities")
            previous = self.record(db,institution,kind,key,data.version) if key else None
            table = KINDS[kind]
            fields = ("code","name","description") if kind == "buildings" else ("code","name","level")
            values = tuple(getattr(data,field) for field in fields)
            if kind == "floors" and not previous:
                self.record(db,institution,"buildings",building)
                fields, values = (*fields,"building_id"), (*values,building)
            try:
                if previous:
                    assignments = ",".join(f"{field}=?" for field in fields)
                    db.execute(f"UPDATE {table} SET {assignments},version=version+1 WHERE id=?",(*values,key))
                else:
                    columns = ",".join(("institution_id",*fields))
                    placeholders = ",".join("?" for _ in range(len(fields)+1))
                    key = db.execute(f"INSERT INTO {table}({columns}) VALUES({placeholders})",(institution,*values)).lastrowid
            except sqlite3.IntegrityError as error:
                raise AuthorizationError("This facility code or floor level is already used in its scope.",409) from error
            audit(db,actor,institution,f"resources.{kind}_{'updated' if previous else 'created'}",str(key),
                  {"fields": [field for field in fields if not previous or previous[field] != getattr(data,field)]})
            return {"id":key}

    def overview(self, actor, institution):
        with self.store.connect() as db:
            db.execute("BEGIN")
            scope, args = room_scope(db,actor,institution)
            settings, _, _ = read_settings(db,institution)
            now = datetime.now(ZoneInfo(settings.regional.timezone)).replace(tzinfo=None).isoformat(timespec="minutes")
            stats = dict(db.execute(f"""
                SELECT COUNT(*) AS rooms,COUNT(*) FILTER(WHERE r.status='operational') AS operational,
                    COUNT(*) FILTER(WHERE r.status='inactive') AS inactive,
                    COUNT(*) FILTER(WHERE r.status='archived') AS archived,
                    COALESCE(SUM(r.capacity) FILTER(WHERE r.status='operational'),0) AS seats,
                    COUNT(DISTINCT r.building_id) FILTER(WHERE r.status!='archived') AS buildings,
                    COUNT(*) FILTER(WHERE r.status='operational' AND EXISTS (
                        SELECT 1 FROM resource_maintenance m WHERE m.room_id=r.id AND m.cancelled_at IS NULL
                          AND m.starts_on<=? AND m.ends_on>?
                    )) AS temporarilyClosed
                {ROOM_JOIN} WHERE {scope}
            """,(now,now,*args)).fetchone())
            distribution = [dict(row) for row in db.execute(f"""
                SELECT r.room_type AS label,COUNT(*) AS count {ROOM_JOIN} WHERE {scope} AND r.status!='archived'
                GROUP BY r.room_type ORDER BY count DESC,label
            """,args)]
            return {"institutionId":institution,"stats":stats,"distribution":distribution,"timezone":settings.regional.timezone}

    def directory(self, actor, institution, q, filters, sort, direction, page):
        with self.store.connect() as db:
            db.execute("BEGIN")
            where, args = room_scope(db,actor,institution)
            if q:
                where += " AND (instr(lower(r.name),lower(?)) OR instr(lower(r.number),lower(?)) OR instr(lower(b.name),lower(?)))"
                args += (q,q,q)
            for key,column in (("status","r.status"),("type","r.room_type"),("building","b.id"),("department","r.department_id")):
                if filters.get(key):
                    where += f" AND {column}=?"
                    args += (filters[key],)
            if filters.get("capacity"):
                where += " AND r.capacity>=?"
                args += (filters["capacity"],)
            if filters.get("equipment"):
                where += """ AND EXISTS (SELECT 1 FROM json_each(r.equipment) e
                             WHERE lower(json_extract(e.value,'$.name'))=lower(?))"""
                args += (filters["equipment"],)
            if filters.get("allocation"):
                where += " AND r.department_id IS " + ("NULL" if filters["allocation"] == "shared" else "NOT NULL")
            column = {"name":"r.name","number":"r.number","capacity":"r.capacity","building":"b.name"}[sort]
            order = "DESC" if direction == "desc" else "ASC"
            rows = [dict(row) for row in db.execute(f"""
                SELECT {ROOM_FIELDS} {ROOM_JOIN} WHERE {where} ORDER BY {column} {order},r.id LIMIT ? OFFSET ?
            """,(*args,PAGE,(page-1)*PAGE))]
            return {"institutionId":institution,"items":rows,
                    "total":db.execute(f"SELECT COUNT(*) {ROOM_JOIN} WHERE {where}",args).fetchone()[0]}

    def room(self, db, actor, institution, key):
        scope,args = room_scope(db,actor,institution)
        row = db.execute(f"""
            SELECT {ROOM_FIELDS},r.description,r.accessibility,r.activities,r.equipment,r.rules,
                r.created_at AS createdAt,r.updated_at AS updatedAt
            {ROOM_JOIN} WHERE {scope} AND r.id=?
        """,(*args,key)).fetchone()
        if row is None:
            raise AuthorizationError("Room not found.",404)
        return row

    def detail(self, actor, institution, key, page):
        with self.store.connect() as db:
            db.execute("BEGIN")
            record = dict(self.room(db,actor,institution,key))
            for field in ("activities","equipment","rules"):
                record[field] = json.loads(record[field])
            record["allowedDepartments"] = [dict(row) for row in db.execute("""
                SELECT d.id,d.name FROM resource_room_departments a JOIN departments d ON d.id=a.department_id
                WHERE a.room_id=? ORDER BY d.name,d.id
            """,(key,))]
            maintenance = [dict(row) for row in db.execute("""
                SELECT id,kind,name,starts_on AS start,ends_on AS end,cancelled_at AS cancelledAt
                FROM resource_maintenance WHERE room_id=? ORDER BY starts_on DESC,id DESC LIMIT ? OFFSET ?
            """,(key,PAGE,(page-1)*PAGE))]
            count = db.execute("SELECT COUNT(*) FROM resource_maintenance WHERE room_id=?",(key,)).fetchone()[0]
            settings, _, _ = read_settings(db,institution)
            return {"institutionId":institution,"room":record,"maintenance":maintenance,"maintenanceTotal":count,
                    "timezone":settings.regional.timezone}

    def write_room(self, db, actor, institution, data, key=None):
        previous = self.record(db,institution,"rooms",key,data.version) if key else None
        floor = self.record(db,institution,"floors",data.floorId)
        if data.roomType not in self.types(db,institution)["types"] and (not previous or previous["room_type"] != data.roomType):
            raise AuthorizationError("Choose a configured room type.",422)
        fields = ("building_id","floor_id","number","name","room_type","capacity","accessibility","description","status","updated_at")
        now = int(timestamp())
        values = (floor["building_id"],floor["id"],data.number,data.name,data.roomType,data.capacity,
                  data.accessibility,data.description,data.status,now)
        try:
            if previous:
                assignments = ",".join(f"{field}=?" for field in fields)
                db.execute(f"UPDATE resource_rooms SET {assignments},version=version+1 WHERE id=?",(*values,key))
            else:
                columns = ",".join(("institution_id",*fields,"created_at"))
                placeholders = ",".join("?" for _ in range(len(fields)+2))
                key = db.execute(f"INSERT INTO resource_rooms({columns}) VALUES({placeholders})",(institution,*values,now)).lastrowid
        except sqlite3.IntegrityError as error:
            raise AuthorizationError("This room number is already assigned in the building.",409) from error
        audit(db,actor,institution,"resources.room_updated" if previous else "resources.room_created",str(key),
              {"floorId":floor["id"],"status":data.status,"capacity":data.capacity})
        return key

    def save_room(self, actor, institution, data, key=None):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db,actor,institution,"resources:read","resources:manage_rooms")
            return {"id":self.write_room(db,actor,institution,data,key)}

    def change(self, actor, institution, key, action, data):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db,actor,institution,"resources:read",f"resources:manage_{action}")
            row = self.record(db,institution,"rooms",key,data.version)
            if action == "eligibility":
                departments = [data.departmentId] if data.departmentId else data.allowedDepartments
                for department in departments:
                    if not db.execute("SELECT 1 FROM departments WHERE id=? AND institution_id=? AND status='active'",
                                      (department,institution)).fetchone():
                        raise AuthorizationError("Select active departments from this institution.",422)
                before = [item[0] for item in db.execute("SELECT department_id FROM resource_room_departments WHERE room_id=?",(key,))]
                db.execute("UPDATE resource_rooms SET department_id=?,activities=? WHERE id=?",
                           (data.departmentId,json.dumps(data.activities),key))
                db.execute("DELETE FROM resource_room_departments WHERE room_id=?",(key,))
                db.executemany("INSERT INTO resource_room_departments VALUES(?,?,?)",
                               [(key,institution,department) for department in data.allowedDepartments])
                details = {"previousOwner":row["department_id"],"owner":data.departmentId,
                           "previousAllowed":before,"allowed":data.allowedDepartments,"activities":data.activities}
            else:
                column = "equipment" if action == "equipment" else "rules"
                entries = data.items if action == "equipment" else data.windows
                payload = [item.model_dump(mode="json") for item in entries]
                db.execute(f"UPDATE resource_rooms SET {column}=? WHERE id=?",(json.dumps(payload),key))
                details = {"before":json.loads(row[column]),"after":payload}
            self.touch(db,key)
            audit(db,actor,institution,f"resources.{action}_updated",str(key),details)

    @staticmethod
    def blocked(db, key, start, end):
        return db.execute("""
            SELECT 1 FROM resource_maintenance WHERE room_id=? AND cancelled_at IS NULL
            AND starts_on<? AND ends_on>? LIMIT 1
        """,(key,end,start)).fetchone()

    def maintenance(self, actor, institution, key, data, cancel=None):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db,actor,institution,"resources:read","resources:manage_maintenance")
            self.record(db,institution,"rooms",key,data.version)
            if cancel is None:
                start,end = (value.isoformat(timespec="minutes") for value in (data.start,data.end))
                if self.blocked(db,key,start,end):
                    raise AuthorizationError("The room already has a maintenance period or closure during this time.",409)
                marker = db.execute("""
                    INSERT INTO resource_maintenance(room_id,institution_id,kind,name,starts_on,ends_on)
                    VALUES(?,?,?,?,?,?)
                """,(key,institution,data.kind,data.name,start,end)).lastrowid
                action = "created"
            else:
                marker = db.execute("""
                    UPDATE resource_maintenance SET cancelled_at=? WHERE id=? AND room_id=? AND institution_id=?
                    AND cancelled_at IS NULL RETURNING id
                """,(int(timestamp()),cancel,key,institution)).fetchone()
                if not marker:
                    raise AuthorizationError("Open maintenance record not found.",404)
                marker,action = marker[0],"cancelled"
            self.touch(db,key)
            audit(db,actor,institution,f"resources.maintenance_{action}",str(key),{"periodId":marker})
            return {"id":marker}

    def suitability(self, actor, institution, key, request):
        with self.store.connect() as db:
            db.execute("BEGIN")
            row = self.room(db,actor,institution,key)
            permissions = effective_permissions(db,actor,institution)
            department = request.departmentId
            if department is not None and not db.execute(
                "SELECT 1 FROM departments WHERE id=? AND institution_id=? AND status='active'",(department,institution)
            ).fetchone():
                raise AuthorizationError("Department is unavailable.",422)
            if "resources:read" not in permissions and (department is None or not db.execute(
                "SELECT 1 FROM departments d WHERE d.id=? AND d.institution_id=? AND " + HEAD_SCOPE,
                (department,institution,actor)
            ).fetchone()):
                raise AuthorizationError("Select a department you lead.",403)
            allowed = [item[0] for item in db.execute("SELECT department_id FROM resource_room_departments WHERE room_id=?",(key,))]
            equipment = {item["name"].casefold():item["quantity"] for item in json.loads(row["equipment"])}
            activities = json.loads(row["activities"])
            reasons = []
            if row["status"] != "operational":
                reasons.append("The room is not operational.")
            if row["capacity"] < request.minimumCapacity:
                reasons.append("The room has insufficient seating.")
            if (row["departmentId"] is not None and department != row["departmentId"]) or (allowed and department not in allowed):
                reasons.append("The department is ineligible.")
            if activities and request.activity not in activities:
                reasons.append("The activity is ineligible.")
            if any(equipment.get(item.name.casefold(),0)<item.quantity for item in request.equipment):
                reasons.append("The room lacks the required equipment.")
            start,end = (value.isoformat(timespec="minutes") for value in (request.start,request.end))
            if self.blocked(db,key,start,end):
                reasons.append("The room has scheduled maintenance or a closure.")
            if not within_availability(json.loads(row["rules"]),request.start,request.end):
                reasons.append("The requested period is outside the room’s availability.")
            return {"eligible":not reasons,"reasons":reasons}

    def archive(self, actor, institution, targets):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db,actor,institution,"resources:read","resources:archive")
            settings, _, _ = read_settings(db,institution)
            now = datetime.now(ZoneInfo(settings.regional.timezone)).replace(tzinfo=None).isoformat(timespec="minutes")
            for target in targets:
                row = self.record(db,institution,"rooms",target.id,target.version)
                if row["status"] != "inactive":
                    raise AuthorizationError("Deactivate rooms before archiving.",409)
                if db.execute("""SELECT 1 FROM resource_maintenance WHERE room_id=? AND cancelled_at IS NULL
                                 AND ends_on>? LIMIT 1""",(target.id,now)).fetchone():
                    raise AuthorizationError("Cancel current or upcoming maintenance before archiving.",409)
                db.execute("UPDATE resource_rooms SET status='archived' WHERE id=?",(target.id,))
                self.touch(db,target.id)
                audit(db,actor,institution,"resources.room_archived",str(target.id))
            return {"archived":len(targets)}

    def import_csv(self, actor, institution, content, preview):
        reader = csv.DictReader(io.StringIO(content.lstrip("\ufeff")),strict=True)
        try:
            if reader.fieldnames != list(HEADERS):
                raise AuthorizationError("Use the supplied room CSV template.",422)
            rows = []
            for entry in reader:
                rows.append(entry)
                if len(rows)>100:
                    raise AuthorizationError("Import at most 100 rooms per file.",422)
        except csv.Error as error:
            raise AuthorizationError("The CSV is malformed.",422) from error
        if not rows:
            raise AuthorizationError("The CSV contains no rooms.",422)
        fingerprint = sha256(content.encode()).hexdigest()
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db,actor,institution,"resources:read","resources:manage_rooms","resources:import")
            previous = db.execute("SELECT row_count FROM resource_import_receipts WHERE institution_id=? AND digest=?",
                                  (institution,fingerprint)).fetchone()
            if previous:
                return {"rows":previous[0],"imported":previous[0],"alreadyImported":True,"errors":[]}
            db.execute("SAVEPOINT resources_batch")
            errors = []
            for index,entry in enumerate(rows,2):
                db.execute("SAVEPOINT resources_row")
                try:
                    if None in entry or any(value is None for value in entry.values()):
                        raise AuthorizationError("Incorrect number of columns.",422)
                    self.write_room(db,actor,institution,Room.model_validate(entry))
                except (AuthorizationError,ValidationError) as error:
                    db.execute("ROLLBACK TO resources_row")
                    if isinstance(error,ValidationError):
                        issue = error.errors()[0]
                        message = ".".join(str(field) for field in issue["loc"]) + ": " + issue["msg"]
                    else:
                        message = str(error)
                    errors.append({"row":index,"message":message})
                db.execute("RELEASE resources_row")
            if preview or errors:
                db.execute("ROLLBACK TO resources_batch")
            else:
                db.execute("INSERT INTO resource_import_receipts VALUES(?,?,?)",(institution,fingerprint,len(rows)))
                audit(db,actor,institution,"resources.rooms_imported","directory",{"count":len(rows)})
            db.execute("RELEASE resources_batch")
            return {"rows":len(rows),"imported":0 if preview or errors else len(rows),"alreadyImported":False,"errors":errors}

    def export(self, actor, institution):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db,actor,institution,"resources:read","resources:export")
            rows = db.execute(f"SELECT {ROOM_FIELDS} {ROOM_JOIN} WHERE r.institution_id=? ORDER BY r.id LIMIT 10001",
                              (institution,)).fetchall()
            if len(rows)>10000:
                raise AuthorizationError("The room directory exceeds the export limit.",422)
            stream = io.StringIO()
            writer = csv.writer(stream)
            fields = ("number","name","building","floor","roomType","capacity","status")
            writer.writerow(fields)
            writer.writerows([safe_csv(row[field]) for field in fields] for row in rows)
            audit(db,actor,institution,"resources.rooms_exported","directory",{"count":len(rows)})
            return stream.getvalue()


def within_availability(rules, start, end):
    weekly = [rule for rule in rules if rule["weekday"] == start.weekday()]
    exceptions = [rule for rule in rules if rule["date"] == start.date().isoformat()]
    from_time,to_time = start.time(),end.time()
    parsed = [(time.fromisoformat(rule["start"]),time.fromisoformat(rule["end"]),rule["kind"])
              for rule in (*weekly,*exceptions)]
    points = sorted({from_time,to_time,*[point for left,right,_ in parsed for point in (left,right) if from_time<point<to_time]})
    weekly_times,exception_times = parsed[:len(weekly)],parsed[len(weekly):]
    default = not any(rule[2] == "available" for rule in weekly_times)
    for point in points[:-1]:
        active = next((kind for left,right,kind in exception_times if left<=point<right),None)
        if active is None:
            active = next((kind for left,right,kind in weekly_times if left<=point<right),None)
        if not (default if active is None else active == "available"):
            return False
    return True
