import os
import smtplib
import ssl
from email.message import EmailMessage
from pathlib import Path
from secrets import token_hex


def invitation_sender(*, origin: str, database: Path, local: bool):
    smtp_host = os.getenv("CAMPUS360_SMTP_HOST")
    sender = os.getenv("CAMPUS360_SMTP_FROM")
    if smtp_host and not sender:
        raise ValueError("Set CAMPUS360_SMTP_FROM when enabling SMTP.")
    if not smtp_host and not local:
        return None

    def deliver(email: str, institution: str, token: str):
        message = EmailMessage()
        message["From"] = sender or "campus360@example.test"
        message["To"] = email
        message["Subject"] = "Your Campus360 invitation"
        message.set_content(
            f"Your request to join {institution} on Campus360 was approved.\n\n"
            f"Set your password using this one-time link, which expires in 24 hours:\n"
            f"{origin}/signup#invite={token}\n"
        )
        if smtp_host:
            with smtplib.SMTP(smtp_host, int(os.getenv("CAMPUS360_SMTP_PORT", "587")), timeout=8) as connection:
                connection.starttls(context=ssl.create_default_context())
                if username := os.getenv("CAMPUS360_SMTP_USERNAME"):
                    connection.login(username, os.environ["CAMPUS360_SMTP_PASSWORD"])
                connection.send_message(message)
        else:
            mailbox = database.parent / "mail"
            mailbox.mkdir(mode=0o700, parents=True, exist_ok=True)
            with os.fdopen(os.open(mailbox / f"{token_hex(16)}.eml", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as file:
                file.write(message.as_bytes())

    return deliver
