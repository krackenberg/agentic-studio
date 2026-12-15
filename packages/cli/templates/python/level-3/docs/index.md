# Project overview

Describe the project's purpose, source directories and domain rules here.

## Local checks

With Node 22 and CPython 3.12 available, run these commands from the project root.

```sh
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-dev.txt
npm run check:level -- --level {{level}}
```
