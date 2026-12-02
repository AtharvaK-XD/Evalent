"""The scoring accuracy test: how closely the model's scores match a person's.

data/eval/answers.jsonl holds sample answers of varied quality. A person gives each one a score
from 0 to 10 (on the admin page or in the file); the model then scores the same answers one at a
time, the way it scores a real interview, and the two are compared with mean absolute error,
Pearson and Spearman correlation, and how often they land within one point.
"""

import json
import math
import statistics
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

from app.config import BACKEND_ROOT
from app.domain import Interview, InterviewState, InterviewType, Level, Message, Question, Sender
from app.llm.base import LLM, LLMError
from app.llm.prompts import report as report_prompts

EVAL_DIR = BACKEND_ROOT / "data" / "eval"
ANSWERS = EVAL_DIR / "answers.jsonl"
# Real answers people marked as unfairly scored and chose to add. Kept out of git: they are
# someone's own words.
FLAGGED = EVAL_DIR / "flagged.jsonl"
RESULTS = EVAL_DIR / "results.json"


def load(path: Path = ANSWERS) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def load_all() -> list[dict]:
    """The sample answers and any flagged real ones."""
    return load(ANSWERS) + load(FLAGGED)


def save_all_labels(labels: dict[str, int | None]) -> list[dict]:
    for path in (ANSWERS, FLAGGED):
        if path.exists():
            save_labels(labels, path)
    return load_all()


def add_flagged(item: dict, path: Path | None = None) -> bool:
    """Add one flagged answer to the test, unlabelled. False if it is already there."""
    path = path or FLAGGED
    if any(existing["id"] == item["id"] for existing in load(path)):
        return False
    with path.open("a", encoding="utf-8", newline="\n") as out:
        out.write(json.dumps({**item, "human_score": None}, ensure_ascii=False) + "\n")
    return True


def save_labels(labels: dict[str, int | None], path: Path = ANSWERS) -> list[dict]:
    """Set your scores for the answers in one file. The file is left alone if none of them change."""
    items = load(path)
    changed = False
    for item in items:
        if item["id"] in labels:
            score = labels[item["id"]]
            score = None if score is None else max(0, min(10, int(score)))
            changed = changed or item.get("human_score") != score
            item["human_score"] = score
    if changed:
        text = "".join(json.dumps(i, ensure_ascii=False) + "\n" for i in items)
        path.write_text(text, encoding="utf-8", newline="\n")
    return items


def _ranks(values: list[float]) -> list[float]:
    """Ranks with ties sharing their average rank."""
    order = sorted(range(len(values)), key=lambda i: values[i])
    ranks = [0.0] * len(values)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and values[order[j + 1]] == values[order[i]]:
            j += 1
        for k in range(i, j + 1):
            ranks[order[k]] = (i + j) / 2 + 1
        i = j + 1
    return ranks


def pearson(a: list[float], b: list[float]) -> float | None:
    if len(a) < 3 or statistics.pstdev(a) == 0 or statistics.pstdev(b) == 0:
        return None
    ma, mb = statistics.fmean(a), statistics.fmean(b)
    cov = sum((x - ma) * (y - mb) for x, y in zip(a, b, strict=True))
    return cov / math.sqrt(sum((x - ma) ** 2 for x in a) * sum((y - mb) ** 2 for y in b))


def metrics(human: list[float], model: list[float]) -> dict:
    n = len(human)
    if n == 0:
        return {"n": 0}
    spearman = pearson(_ranks(human), _ranks(model))
    r = pearson(human, model)
    return {
        "n": n,
        "mae": round(statistics.fmean(abs(h - m) for h, m in zip(human, model, strict=True)), 2),
        "pearson": None if r is None else round(r, 3),
        "spearman": None if spearman is None else round(spearman, 3),
        "within_one": round(sum(abs(h - m) <= 1 for h, m in zip(human, model, strict=True)) / n, 2),
        "mean_human": round(statistics.fmean(human), 2),
        "mean_model": round(statistics.fmean(model), 2),
    }


async def score_answer(llm: LLM, question: Question, answer: str) -> int:
    """The model's score for one answer, through the same prompt that scores real interviews."""
    interview = Interview(
        user_id="00000000-0000-4000-8000-0000000000e0",
        role="software engineer",
        level=Level.MID,
        type=InterviewType.TECHNICAL,
        duration=15,
        state=InterviewState(total_questions=1, question_index=0),
    )
    message = Message(interview_id=interview.id, sender=Sender.CANDIDATE, content=answer, question_index=0)
    request = report_prompts.report_request(interview, [question], [message])
    # Not tied to a stored interview, so the call log keeps no interview or user id.
    request = replace(request, interview_id=None, user_id=None, purpose="eval")
    draft = await llm.write_report(request)
    scores = [q.score for q in draft.questions if q.number == 1]
    return max(0, min(10, scores[0])) if scores else 0


async def run(llm: LLM, bank: list[Question], model_name: str, path: Path | None = None) -> dict:
    """Score every labelled answer, compare with the labels, and keep the result.

    With no path, the sample answers and the flagged ones are used.
    """
    by_slug = {q.slug: q for q in bank}
    rows = []
    for item in load(path) if path else load_all():
        if item.get("human_score") is None or item["question_slug"] not in by_slug:
            continue
        try:
            model = await score_answer(llm, by_slug[item["question_slug"]], item["answer"])
        except LLMError:
            continue
        rows.append({"id": item["id"], "human": item["human_score"], "model": model})
    result = {
        "model": model_name,
        "at": datetime.now(UTC).isoformat(),
        "metrics": metrics([r["human"] for r in rows], [r["model"] for r in rows]),
        "rows": rows,
    }
    (path or ANSWERS).with_name(RESULTS.name).write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def last_result(path: Path = RESULTS) -> dict | None:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
