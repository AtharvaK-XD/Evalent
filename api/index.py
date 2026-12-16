"""Vercel's entry point: the FastAPI backend, served by the same site under /api.

The website calls /api/auth/signin, /api/interviews and so on; the backend sees /auth/signin,
/interviews. Settings come from the Vercel project's environment variables.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from fastapi import FastAPI  # noqa: E402

from app.main import create_app  # noqa: E402

backend = create_app()

app = FastAPI()
app.mount("/api", backend)
# In case the platform hands over the path without its /api prefix.
app.mount("/", backend)
