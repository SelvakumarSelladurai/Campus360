import argparse
import os
from getpass import getpass
from pathlib import Path

from .store import AuthStore, passwords


def main():
    parser = argparse.ArgumentParser(description="Create a user in the local development database.")
    parser.add_argument("email")
    parser.add_argument("--name", default="Campus360 Demo")
    parser.add_argument("--institution", default="Campus360 Demo Institution")
    parser.add_argument("--role", choices=("student", "administrator"), default="student")
    args = parser.parse_args()
    if os.getenv("CAMPUS360_LOCAL_HTTP") != "1":
        parser.error("Set CAMPUS360_LOCAL_HTTP=1 to seed a development user.")
    email = args.email.strip().lower()
    if "@" not in email or len(email) > 254:
        parser.error("Enter a valid email address.")
    password = getpass("Development password: ")
    if not 8 <= len(password) <= 1024:
        parser.error("Enter a development password between 8 and 1024 characters.")

    store = AuthStore(Path(os.getenv("CAMPUS360_DATABASE", "data/campus360.sqlite3")))
    store.initialize()
    hashed = passwords.hash(password)
    with store.connect() as db:
        user = db.execute(
            "INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING",
            (email, args.name, hashed),
        )
        if user.rowcount == 0:
            parser.error("This email already exists in the development database.")
        db.execute("INSERT OR IGNORE INTO institutions (name) VALUES (?)", (args.institution,))
        db.execute("""
            INSERT INTO memberships (user_id, institution_id, role)
            SELECT ?, id, ? FROM institutions WHERE name = ?
        """, (user.lastrowid, args.role, args.institution))
    print("Development user created.")


if __name__ == "__main__":
    main()
