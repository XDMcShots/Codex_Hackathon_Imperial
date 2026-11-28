"""HerbGrade research engine.

Finds published research on a herb (or any subject) and weighs it against a
plain-English hypothesis such as "manuka honey is good for the lungs".

Pipeline:  lexicon (parse the hypothesis) -> sources (search literature APIs)
           -> classify (study design, direction, route) -> verdict (weigh evidence)
           -> llm (optional AI reading and summary, if ANTHROPIC_API_KEY is set)

Standard library only.
"""
from .pipeline import run_research  # noqa: F401
