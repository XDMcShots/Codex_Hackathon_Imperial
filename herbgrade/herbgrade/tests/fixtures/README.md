# Test fixtures

These files imitate the JSON/XML returned by Europe PMC, PubMed, OpenAlex and ClinicalTrials.gov
so the research pipeline can be tested offline. **Every paper and trial in them is invented**:
titles start with "FIXTURE", PMIDs are in the 9000000x range and DOIs use the 10.0000 prefix.
They are not real research and must never be shown as such.

`openalex_institutions.json`, `openalex_companies.json` and `trials_ongoing.json` feed the *Who is researching this* panel. Their counts and trials are invented; real organisation names appear only so the name matching in `config/research_orgs.json` can be tested. Results built from fixtures carry `"fixture": true` and the app shows a test-data banner.
