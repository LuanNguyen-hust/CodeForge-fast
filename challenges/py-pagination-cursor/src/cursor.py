from __future__ import annotations

import base64
import binascii
import json


class InvalidCursorError(ValueError):
    """Raised when a pagination cursor is malformed or corrupted."""


def encode_cursor(created_at: int) -> str:
    """Encode a pagination position as an opaque URL-safe cursor token."""
    payload = json.dumps({"ts": created_at}, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(payload).decode("ascii")


def decode_cursor(token: str) -> int:
    """Decode a pagination cursor token into a timestamp boundary."""
    if not isinstance(token, str) or not token:
        raise InvalidCursorError("Cursor must be a non-empty string")

    try:
        raw = base64.urlsafe_b64decode(token.encode("ascii"))
        if base64.urlsafe_b64encode(raw).decode("ascii") != token:
            raise InvalidCursorError("Cursor contains invalid base64 characters")
        data = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeError, binascii.Error) as exc:
        raise InvalidCursorError("Malformed pagination cursor") from exc

    if not isinstance(data, dict):
        raise InvalidCursorError("Cursor payload must be a JSON object")

    ts = data.get("ts")
    if isinstance(ts, bool) or not isinstance(ts, int):
        raise InvalidCursorError("Cursor payload must contain an integer timestamp")

    return ts
