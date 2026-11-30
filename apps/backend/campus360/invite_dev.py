import argparse
import os
import re
from pathlib import Path

from .store import AuthStore

ROLES = ("administrator", "principal", "faculty", "student", "parent", "staff")


def main():
    parser = argparse.ArgumentParser(description="Issue or revoke a local development invitation.")
    commands = parser.add_subparsers(dest="command", required=True)
    issue = commands.add_parser("issue")
    issue.add_argument("email")
    issue.add_argument("--institution", default="Campus360 Demo Institution")
    issue.add_argument("--role", choices=ROLES, default="student")
    issue.add_argument("--hours", type=int, choices=range(1, 169), metavar="1-168", default=24)
    revoke = commands.add_parser("revoke")
    revoke.add_argument("id", type=int)
    args = parser.parse_args()

    if os.getenv("CAMPUS360_LOCAL_HTTP") != "1":
        parser.error("Set CAMPUS360_LOCAL_HTTP=1 to manage development invitations.")

    store = AuthStore(Path(os.getenv("CAMPUS360_DATABASE", "data/campus360.sqlite3")))
    store.initialize()
    if args.command == "revoke":
        if not store.revoke_invitation(args.id):
            parser.error("No unused invitation was found with that ID.")
        print("Invitation revoked.")
        return

    email = args.email.strip().lower()
    if len(email) > 254 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        parser.error("Enter a valid email address.")
    try:
        invitation_id, token = store.issue_invitation(email, args.institution, args.role, args.hours * 3600)
    except ValueError as error:
        parser.error(str(error))
    print(f"Invitation ID: {invitation_id}")
    print(f"http://localhost:5173/signup#invite={token}")


if __name__ == "__main__":
    main()
