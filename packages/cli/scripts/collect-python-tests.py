"""Return citation text from collected pytest functions in the selected project files."""

import json
import sys
from contextlib import redirect_stdout
from pathlib import Path

import pytest


class Collector:
    def __init__(self, paths):
        self.paths = {Path(path).resolve(): path for path in paths}
        self.records = []

    def pytest_collection_finish(self, session):
        for item in session.items:
            path = self.paths.get(item.path.resolve())
            if path is None or not isinstance(item, pytest.Function):
                continue
            case = getattr(item, "callspec", None)
            self.records.append((path, item.obj.__doc__ or ""))
            if case is not None:
                self.records.append((path, case.id))


if __name__ == "__main__":
    paths = json.load(sys.stdin)
    collector = Collector(paths)
    sys.path.insert(0, str(Path.cwd()))
    with redirect_stdout(sys.stderr):
        status = pytest.main(["--collect-only", "-q", "--", *paths], plugins=[collector])
    if status not in (pytest.ExitCode.OK, pytest.ExitCode.NO_TESTS_COLLECTED):
        sys.exit(status)
    json.dump(collector.records, sys.stdout)
