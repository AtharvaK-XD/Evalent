"""Practice between interviews, prepared stories, the SQL sandbox, reading a public GitHub project,
and keeping or deleting your data."""

import asyncio
import re
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request

from app import sql_sandbox
from app.auth import CurrentUser, get_current_user
from app.schemas import GapsIn, ProjectFetchIn, SqlIn, StoryIn
from app.services.practice import PracticeService, _public

router = APIRouter(tags=["practice"])

_GITHUB = re.compile(r"^https://github\.com/([A-Za-z0-9-]{1,39})/([A-Za-z0-9._-]{1,100}?)(?:\.git)?/?$")
MAX_PROJECT_TEXT = 20000

Role = Query(default="general", min_length=2, max_length=80)


def get_practice(request: Request) -> PracticeService:
    return request.app.state.practice


@router.get("/questions/library")
async def library(
    role: str = Role,
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> list[dict]:
    """Questions for a role that can be practised one at a time (never the rubric)."""
    return [_public(q) for q in await practice.library(role)]


@router.get("/practice/daily")
async def daily(
    role: str = Role,
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> dict:
    return await practice.daily(user.id, role)


@router.get("/practice/overview")
async def overview(
    role: str = Role,
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> dict:
    return await practice.overview(user.id, role)


@router.get("/practice/attempts/{slug}")
async def attempts(
    slug: str,
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> dict:
    if not re.fullmatch(r"[a-z0-9-]{2,80}", slug):
        raise HTTPException(404, "Question not found")
    return await practice.attempts(user.id, slug)


@router.get("/practice/review")
async def review(
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> dict:
    """Questions answered badly, due again after 1, 3 and 7 days until answered well."""
    return await practice.review(user.id)


@router.get("/practice/weekly")
async def weekly(
    tz: int = Query(default=0, ge=-840, le=840),
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> dict:
    """This week against last week, filler words by day, one thing to work on, and a diary.

    tz is the browser's offset from UTC in minutes, so days start at the person's midnight.
    """
    return await practice.weekly(user.id, tz)


@router.get("/stories")
async def stories(
    role: str = Role,
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> list[dict]:
    """Your prepared stories, with their themes and the questions each answers best."""
    return await practice.stories(user.id, role)


@router.post("/stories", status_code=201)
async def add_story(
    body: StoryIn,
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> dict:
    if len(await practice.repo.list_stories(user.id)) >= 50:
        raise HTTPException(409, "You can keep up to 50 stories. Delete one first.")
    story = await practice.add_story(user.id, body.title, body.text)
    return {"id": story.id, "tags": story.tags}


@router.delete("/stories/{story_id}")
async def delete_story(
    story_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> dict:
    if not await practice.delete_story(user.id, str(story_id)):
        raise HTTPException(404, "Story not found")
    return {"deleted": True}


@router.get("/me/export")
async def export_my_data(
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> dict:
    """Every interview, transcript, report and story of the signed-in person, to keep as a file."""
    return await practice.export(user.id)


@router.get("/me/spending")
async def my_spending(user: CurrentUser = Depends(get_current_user), request: Request = None) -> dict:
    """What your interviews have cost in model calls (zero in the demo)."""
    return await request.app.state.service.spending(user.id)


@router.post("/resumes/gaps")
async def resume_gaps(
    body: GapsIn,
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> list[dict]:
    """Which requirements in the job description the resume shows, and which it does not."""
    return await practice.gaps(body.resume, body.job_description)


@router.delete("/me/data")
async def delete_my_data(
    user: CurrentUser = Depends(get_current_user),
    practice: PracticeService = Depends(get_practice),
) -> dict:
    """Delete every interview, answer, report and written question of the signed-in person."""
    return {"deleted_interviews": await practice.delete_everything(user.id)}


@router.get("/sql/schema")
async def sql_schema(user: CurrentUser = Depends(get_current_user)) -> dict:
    return {"schema": sql_sandbox.schema()}


@router.post("/sql/run")
async def sql_run(body: SqlIn, user: CurrentUser = Depends(get_current_user)) -> dict:
    """Run one read-only query on a fresh copy of the sample database."""
    result = await asyncio.to_thread(sql_sandbox.run, body.query)
    return {
        "columns": result.columns,
        "rows": result.rows,
        "truncated": result.truncated,
        "error": result.error,
    }


@router.post("/projects/fetch")
async def fetch_project(
    body: ProjectFetchIn, request: Request, user: CurrentUser = Depends(get_current_user)
) -> dict:
    """The README and file list of a public GitHub repository, for a project deep dive.

    Only github.com repository links are accepted, and only GitHub's API is contacted.
    """
    match = _GITHUB.match(body.url.strip())
    if not match:
        raise HTTPException(422, "Use a link like https://github.com/you/your-project")
    owner, repo = match.groups()
    http: httpx.AsyncClient = request.app.state.http
    base = f"https://api.github.com/repos/{owner}/{repo}"
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "evalent-local"}
    try:
        info = await http.get(base, headers=headers, timeout=10.0)
        if info.status_code == 404:
            raise HTTPException(404, "That repository was not found, or it is private.")
        info.raise_for_status()
        branch = info.json().get("default_branch", "HEAD")
        readme, tree = await asyncio.gather(
            http.get(
                f"{base}/readme", headers={**headers, "Accept": "application/vnd.github.raw"}, timeout=10.0
            ),
            http.get(f"{base}/git/trees/{branch}", params={"recursive": "1"}, headers=headers, timeout=10.0),
        )
    except httpx.HTTPError as error:
        raise HTTPException(502, "GitHub could not be reached. Paste the README instead.") from error
    description = info.json().get("description") or ""
    paths = []
    if tree.status_code == 200:
        paths = [i["path"] for i in tree.json().get("tree", []) if i.get("type") == "blob"][:250]
    text = f"Repository: {owner}/{repo}\n"
    if description:
        text += f"Description: {description}\n"
    if paths:
        text += "Files:\n" + "\n".join(f"- {p}" for p in paths) + "\n"
    if readme.status_code == 200:
        text += "\nREADME:\n" + readme.text
    return {"text": text[:MAX_PROJECT_TEXT]}
