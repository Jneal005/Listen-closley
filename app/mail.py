"""Sends the sign-in codes, through any mail account that offers SMTP (Gmail by default)."""
from __future__ import annotations

import asyncio
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formataddr

from .config import Settings


def deliver(s: Settings, to: str, subject: str, text: str) -> None:
    mail = EmailMessage()
    mail["From"], mail["To"], mail["Subject"] = formataddr((s.app_name, s.mail_address)), to, subject
    mail.set_content(text)
    safe = ssl.create_default_context()
    if s.mail_port == 465:
        server = smtplib.SMTP_SSL(s.mail_host, s.mail_port, timeout=15, context=safe)
    else:
        server = smtplib.SMTP(s.mail_host, s.mail_port, timeout=15)
    with server:
        if s.mail_port != 465:
            server.starttls(context=safe)
        server.login(s.mail_user or s.mail_address, s.mail_password)
        server.send_message(mail)


async def send(s: Settings, to: str, subject: str, text: str) -> None:
    await asyncio.to_thread(deliver, s, to, subject, text)
