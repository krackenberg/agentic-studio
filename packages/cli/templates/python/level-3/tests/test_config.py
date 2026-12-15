import json
from pathlib import Path


def test_factory_preset() -> None:
    """{{citation}}Check the configured Python preset."""
    config = json.loads(Path("factory.config.json").read_text(encoding="utf-8"))
    assert config["preset"] == "python"
