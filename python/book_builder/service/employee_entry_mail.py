"""The owner-approved company relay is the only way to deliver account help."""

from uuid import uuid4

from . import private_mail_protection as protection
from .account_profile_mail import OutboxUnavailable
from .account_profile_store import summary
from .employee_entry_store import match
from .private_mail_transport import Letter


def queue(db, route, key, expiry, code):
    delivery = uuid4()
    binding = route.instance_id.bytes + delivery.bytes + route.binding
    if not route.current():
        raise OutboxUnavailable
    try:
        sealed = protection.seal(code, binding) if code is not None else None
    except Exception:
        raise OutboxUnavailable from None
    if code is not None and not sealed:
        raise OutboxUnavailable
    db.execute(
        "INSERT INTO companion_service.entry_letters(delivery_id,request_id,route,notification,sealed,expires_at) "
        "VALUES (%s,%s,%s,%s,%s,%s)",
        (delivery, key, route.binding, code is None, sealed, expiry),
    )


def _notice(db, route, delivery, ticket):
    # Recovery mail is a notification only. Never send the password or a sign-in link.
    if ticket["kind"] != "recover" or ticket["status"] != "done":
        return None
    profile = summary(db, ticket["sid"])
    if (
        not profile
        or profile["access_revision"] != ticket["access_revision"]
        or profile["revision"] != ticket["profile_revision"]
        or not route.accepts(profile["contact"])
    ):
        return None
    return Letter(
        delivery,
        profile["contact"],
        "Your Companion password changed",
        "Your password was reset and previous sessions have ended. "
        "If this was unexpected, contact your administrator immediately.",
    )


def letter(db, route, job, code):
    delivery = job["delivery_id"]
    ticket = db.execute(
        "SELECT c.* FROM companion_service.entry_cases c "
        "JOIN companion_service.entry_letters l USING(request_id) "
        "WHERE l.delivery_id=%s AND l.route=%s AND l.state='attempting' "
        "AND l.attempts=%s AND l.expires_at>clock_timestamp()",
        (delivery, route.binding, job["attempts"]),
    ).fetchone()
    if not ticket:
        return None
    if job["notification"]:
        return _notice(db, route, delivery, ticket)
    person = match(db, ticket, code, route) if code else None
    if not person or not route.accepts(person["email"]):
        return None
    if ticket["kind"] == "join":
        subject = "Confirm your request to join Companion"
        step = "Confirm your work email within 15 minutes. A manager must review your request before you can sign in."
    elif ticket["kind"] == "activate":
        subject = "Your invitation to Companion"
        step = (
            "Choose Use invitation and set your password. Your invitation lasts up to 24 hours. "
            f"Your username is {person['username']}."
        )
    else:
        subject = "Reset your Companion password"
        step = "Choose Forgot password in Companion and enter this code within 15 minutes."
    return Letter(
        delivery,
        person["email"],
        subject,
        f"{step}\n{code}\nNever share this code. If you did not expect it, contact your administrator.",
    )
