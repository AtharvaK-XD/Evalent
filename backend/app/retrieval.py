"""Choosing questions that fit the candidate, and finding gaps between a resume and a job.

Text is turned into vectors by an Embedder: Gemini's embedding model when GEMINI_API_KEY is set,
Voyage AI's with VOYAGE_API_KEY, and otherwise a local hashed bag-of-words embedder that needs no
network. Questions are ranked by
cosine similarity to the candidate's resume and job description, then spread out with maximal
marginal relevance (MMR) so the interview does not ask five questions about the same thing.
"""

import hashlib
import logging
import math
import re
from collections.abc import Sequence
from typing import Protocol

import httpx

from app.domain import Question

logger = logging.getLogger(__name__)

DIMENSIONS = 1024
# MMR: 1.0 ranks purely by relevance, lower values favour variety.
MMR_LAMBDA = 0.7
_WORD = re.compile(r"[a-z][a-z0-9+#.]*")
_STOP = set(
    "a an the and or of to in on for with at by from as is are was were be been being it its this that these "
    "those you your we our they their he she his her i me my not no but if then than so such can could "
    "would should will shall may might must do does did done have has had having into over under about "
    "across within using use used etc also more most other some any each every all both how what when "
    "where who why which work working experience strong good great ability years year plus".split()
)

Vector = list[float]


class Embedder(Protocol):
    name: str
    # How similar a resume line must be to a job requirement to count as showing it.
    match_threshold: float

    async def embed(self, texts: Sequence[str], kind: str) -> list[Vector]:
        """One unit-length vector per text. kind is "query" or "document"."""


def _stem(word: str) -> str:
    for suffix in ("ing", "ed", "es", "s"):
        if len(word) > len(suffix) + 3 and word.endswith(suffix):
            return word[: -len(suffix)]
    return word


def terms(text: str) -> list[str]:
    words = [w.rstrip(".") for w in _WORD.findall(text.lower())]
    return [_stem(w) for w in words if w and w not in _STOP and len(w) > 1]


def _normalise(vector: Vector) -> Vector:
    length = math.sqrt(sum(v * v for v in vector)) or 1.0
    return [v / length for v in vector]


class LocalEmbedder:
    """Hashed words and word pairs. Rough, but free, instant and private."""

    name = "local"
    match_threshold = 0.3

    async def embed(self, texts: Sequence[str], kind: str) -> list[Vector]:
        return [self.vector(text) for text in texts]

    @staticmethod
    def vector(text: str) -> Vector:
        vector = [0.0] * DIMENSIONS
        words = terms(text)
        features = words + [f"{a} {b}" for a, b in zip(words, words[1:], strict=False)]
        for feature in features:
            digest = hashlib.blake2b(feature.encode(), digest_size=8).digest()
            index = int.from_bytes(digest[:4], "little") % DIMENSIONS
            sign = 1.0 if digest[4] & 1 else -1.0
            vector[index] += sign * (1.0 if " " not in feature else 0.5)
        return _normalise(vector)


class VoyageEmbedder:
    """Voyage AI embeddings over its HTTP API. Falls back to LocalEmbedder if a call fails."""

    name = "voyage"
    match_threshold = 0.45
    URL = "https://api.voyageai.com/v1/embeddings"

    def __init__(self, api_key: str, http: httpx.AsyncClient, model: str = "voyage-3.5-lite") -> None:
        self.api_key, self.http, self.model = api_key, http, model
        self.fallback = LocalEmbedder()

    async def embed(self, texts: Sequence[str], kind: str) -> list[Vector]:
        if not texts:
            return []
        try:
            vectors: list[Vector] = []
            for start in range(0, len(texts), 128):
                response = await self.http.post(
                    self.URL,
                    headers={"Authorization": f"Bearer {self.api_key}"},
                    json={"input": list(texts[start : start + 128]), "model": self.model, "input_type": kind},
                    timeout=20.0,
                )
                response.raise_for_status()
                data = sorted(response.json()["data"], key=lambda d: d["index"])
                vectors += [_normalise(d["embedding"]) for d in data]
            return vectors
        except (httpx.HTTPError, KeyError, ValueError) as error:
            logger.warning("Voyage embeddings failed, using local ones: %s", error)
            return await self.fallback.embed(texts, kind)


class GeminiEmbedder:
    """Gemini embeddings over its REST API, cut to 1024 numbers to fit the database columns.

    Falls back to LocalEmbedder if a call fails, so an interview never stops for it.
    """

    name = "gemini"
    # Gemini's vectors sit closer together than Voyage's; unrelated lines score around 0.5.
    match_threshold = 0.65
    BATCH = 100

    def __init__(self, api_key: str, http: httpx.AsyncClient, model: str = "gemini-embedding-001") -> None:
        self.api_key, self.http, self.model = api_key, http, model
        self.fallback = LocalEmbedder()

    async def embed(self, texts: Sequence[str], kind: str) -> list[Vector]:
        if not texts:
            return []
        task = "RETRIEVAL_QUERY" if kind == "query" else "RETRIEVAL_DOCUMENT"
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.model}:batchEmbedContents"
        try:
            vectors: list[Vector] = []
            for start in range(0, len(texts), self.BATCH):
                requests = [
                    {
                        "model": f"models/{self.model}",
                        "content": {"parts": [{"text": text[:8000] or " "}]},
                        "taskType": task,
                        "outputDimensionality": DIMENSIONS,
                    }
                    for text in texts[start : start + self.BATCH]
                ]
                response = await self.http.post(
                    url, headers={"x-goog-api-key": self.api_key}, json={"requests": requests}, timeout=30.0
                )
                response.raise_for_status()
                # Shortened Gemini vectors are not unit length, so normalise them.
                vectors += [_normalise(e["values"]) for e in response.json()["embeddings"]]
            if len(vectors) != len(texts):
                raise ValueError("Gemini returned the wrong number of embeddings")
            return vectors
        except (httpx.HTTPError, KeyError, ValueError) as error:
            logger.warning("Gemini embeddings failed, using local ones: %s", error)
            return await self.fallback.embed(texts, kind)


def cosine(a: Vector, b: Vector) -> float:
    return sum(x * y for x, y in zip(a, b, strict=False))


def question_text(question: Question) -> str:
    return f"{question.topic}. {question.text} {' '.join(question.rubric_points)}"


class QuestionIndex:
    """Question vectors, made once per embedder and kept."""

    def __init__(self, embedder: Embedder) -> None:
        self.embedder = embedder
        self._vectors: dict[str, Vector] = {}

    async def vectors(self, questions: list[Question]) -> dict[str, Vector]:
        missing = [q for q in questions if q.slug not in self._vectors]
        if missing:
            made = await self.embedder.embed([question_text(q) for q in missing], "document")
            self._vectors.update({q.slug: v for q, v in zip(missing, made, strict=True)})
        return {q.slug: self._vectors[q.slug] for q in questions}

    async def ranker(self, questions: list[Question], profile: str):
        """A function that orders any pool of these questions best first for this profile."""
        query = (await self.embedder.embed([profile[:8000]], "query"))[0]
        vectors = await self.vectors(questions)
        relevance = {slug: cosine(query, v) for slug, v in vectors.items()}

        def rank(pool: list[Question]) -> list[Question]:
            return mmr(pool, relevance, vectors)

        return rank, relevance


def mmr(pool: list[Question], relevance: dict[str, float], vectors: dict[str, Vector]) -> list[Question]:
    """Relevant first, but each pick is penalised for being like the ones already picked."""
    left = list(pool)
    chosen: list[Question] = []
    while left:

        def score(q: Question) -> float:
            similar = max((cosine(vectors[q.slug], vectors[c.slug]) for c in chosen), default=0.0)
            return MMR_LAMBDA * relevance.get(q.slug, 0.0) - (1 - MMR_LAMBDA) * similar

        best = max(left, key=score)
        chosen.append(best)
        left.remove(best)
    return chosen


def requirements(job_description: str) -> list[str]:
    """The job description split into requirement lines (bullets or sentences)."""
    parts = re.split(r"[\n\r]+|(?<=[.;!?])\s+|\s+[•·▪●-]\s+", job_description)
    lines = []
    for part in parts:
        if part.strip().endswith(":"):
            continue  # a heading such as "Requirements:"
        line = part.strip(" \t-*•·▪●:").strip()
        if terms(line) and len(line.split()) >= 2 and len(line) <= 300:
            lines.append(line)
    return list(dict.fromkeys(lines))[:30]


async def gaps(embedder: Embedder, resume: str, job_description: str) -> list[dict]:
    """For each requirement in the job description: is it shown in the resume, and where.

    A requirement counts as shown when enough of its key words appear in the resume, or when
    a resume line is close enough to it in meaning.
    """
    wanted = requirements(job_description)
    lines = [line.strip() for line in re.split(r"[\n\r]+|(?<=[.;])\s+", resume) if len(terms(line)) >= 2]
    if not wanted:
        return []
    resume_terms = set(terms(resume))
    req_vectors = await embedder.embed(wanted, "query")
    line_vectors = await embedder.embed(lines, "document") if lines else []
    threshold = getattr(embedder, "match_threshold", 0.3)
    out = []
    for requirement, vector in zip(wanted, req_vectors, strict=True):
        keys = set(terms(requirement))
        overlap = len(keys & resume_terms) / max(1, len(keys))
        best, evidence = 0.0, ""
        for line, line_vector in zip(lines, line_vectors, strict=True):
            similarity = cosine(vector, line_vector)
            if similarity > best:
                best, evidence = similarity, line
        shown = overlap >= 0.5 or best >= threshold
        # The words as written in the job description, not their stems.
        missing = []
        for word in _WORD.findall(requirement.lower()):
            word = word.rstrip(".")
            if (
                word not in _STOP
                and len(word) > 1
                and _stem(word) not in resume_terms
                and word not in missing
            ):
                missing.append(word)
        missing = missing[:4]
        out.append(
            {
                "requirement": requirement,
                "shown": shown,
                "evidence": evidence[:200] if shown else "",
                "missing_words": [] if shown else missing,
            }
        )
    return out
