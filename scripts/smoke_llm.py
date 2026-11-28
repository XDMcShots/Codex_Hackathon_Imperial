"""Exercise the language functions. Pass --live to use the configured OpenAI account."""

import argparse

from tamra.data import load_data
from tamra.llm import draft_protocol, extract_study, parse_question


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true")
    args = parser.parse_args()
    offline = not args.live
    db = load_data()
    parsed = parse_question(
        "Can our pandan extract help control blood sugar?",
        db.herbs,
        {study.outcome for study in db.studies},
        offline=offline,
    )
    if parsed.herb_id is None or parsed.outcome != "postprandial blood glucose":
        raise ValueError("Pandan question did not resolve.")
    print(parsed.model_dump_json())
    print(
        extract_study(
            "LPS-stimulated human vascular endothelial cells. "
            "Significantly attenuated the level of IL-6 released",
            offline=offline,
        ).model_dump_json()
    )
    print(
        draft_protocol(
            "Review feasibility", "Not supplied", "Mock partner", offline=offline
        ).model_dump_json()
    )


if __name__ == "__main__":
    main()
