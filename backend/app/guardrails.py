"""Keeping personal details out of places they do not need to go.

Email addresses and phone numbers are removed from resumes, project notes and job descriptions
before they reach the model, and from every log line the server writes.
"""

import logging
import re

_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
# A phone number: optional +country code, then at least 8 digits with spaces, dots, dashes or brackets.
_PHONE = re.compile(r"(?<![\w.])(?:\+\d{1,3}[\s.-]?)?(?:\(?\d[\d\s().-]{6,}\d)(?!\w)")
# Number runs that are not phone numbers: year ranges (2019-2023) and dates (2026-01-15).
_NOT_PHONE = re.compile(r"\d{4}\s*[-–]\s*\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}")


def _phone(match: re.Match) -> str:
    digits = sum(ch.isdigit() for ch in match.group())
    # Real phone numbers have 8 to 15 digits.
    if 8 <= digits <= 15 and not _NOT_PHONE.fullmatch(match.group().strip()):
        return "[phone]"
    return match.group()


def scrub(text: str) -> str:
    """The text with email addresses and phone numbers replaced by [email] and [phone]."""
    return _PHONE.sub(_phone, _EMAIL.sub("[email]", text))


class ScrubFilter(logging.Filter):
    """Removes email addresses and phone numbers from every log record."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:
            return True
        cleaned = scrub(message)
        if cleaned != message:
            record.msg, record.args = cleaned, None
        return True


def install_log_scrubbing() -> None:
    root = logging.getLogger()
    if not any(isinstance(f, ScrubFilter) for f in root.filters):
        root.addFilter(ScrubFilter())
    for handler in root.handlers:
        if not any(isinstance(f, ScrubFilter) for f in handler.filters):
            handler.addFilter(ScrubFilter())
