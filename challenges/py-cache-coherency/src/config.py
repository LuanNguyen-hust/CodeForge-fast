from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class CacheConfig:
    ttl_seconds: float = 300.0
    max_entries: int = 256
    enable_singleflight: bool = True
