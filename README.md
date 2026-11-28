# Codex_Hackathon_Imperial
This is for the Codex Hackathon held at Imperial College London on the 28th of November 2026


- use data (blood tests etc)
- recommend diet based on deficiencies or thai traditional medicine
- check if foods don't interact well with meds or other foods
- connect with local groceries to build a grocery list
- provide diet plan with synergystic recipes

## Running Tamra

Tamra is the Thai herb evidence prototype on this branch. Use Python 3.11 and run the following from the repository root.

```sh
python3.11 -m venv .venv
. .venv/bin/activate
pip install -e ".[dev]"
TAMRA_OFFLINE=1 pytest -q
ruff check .
```

The [build specification](SPEC.md) and [implementation plan](PLANS.md) describe the prototype jobs.
