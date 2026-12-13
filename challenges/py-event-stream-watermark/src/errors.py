from __future__ import annotations


class SinkUnavailableError(Exception):
    """Raised when the downstream sink transiently fails to accept a window aggregate."""
