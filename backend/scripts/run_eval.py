"""Scoring accuracy test from the command line.

    uv run python scripts/run_eval.py            # Claude, using ANTHROPIC_API_KEY from .env
    uv run python scripts/run_eval.py --demo     # the free demo scorer, to try the pipeline

Score the sample answers yourself first (admin page, or human_score in data/eval/answers.jsonl).
With Claude this makes one model call per labelled answer.
"""

import argparse
import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import anthropic  # noqa: E402

from app import evaluation  # noqa: E402
from app.config import Settings  # noqa: E402
from app.llm.anthropic_llm import AnthropicLLM  # noqa: E402
from app.llm.fake import FakeLLM  # noqa: E402
from app.questions import load_seed_questions  # noqa: E402


async def _no_log(_call) -> None:
    return None


async def main(demo: bool) -> None:
    labelled = sum(1 for i in evaluation.load() if i.get("human_score") is not None)
    if labelled == 0:
        sys.exit("No answers are scored yet. Score them on the admin page first.")
    if demo:
        llm, name = FakeLLM(), "demo scorer"
    else:
        settings = Settings()
        if not settings.anthropic_api_key:
            sys.exit("ANTHROPIC_API_KEY is not set in .env. Use --demo to try without it.")
        client = anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key, max_retries=0, timeout=60.0)
        llm, name = AnthropicLLM(client, settings, _no_log), settings.report_model
    result = await evaluation.run(llm, load_seed_questions(), name)
    print(json.dumps(result["metrics"], indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--demo", action="store_true", help="use the free demo scorer")
    asyncio.run(main(parser.parse_args().demo))
