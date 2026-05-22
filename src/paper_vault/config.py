from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(slots=True)
class Settings:
    data_dir: Path


def get_settings() -> Settings:
    data_dir = Path(os.getenv("PAPER_VAULT_DATA_DIR", "data"))
    return Settings(data_dir=data_dir)
