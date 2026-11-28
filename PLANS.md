# First Tamra prototype

Ship a checkout that a reviewer can run without an API key. Start with the supplied plant catalogue, preserve source attribution, and require expert review before a candidate study enters a claim grade.

| Job | Deliverable | Depends on |
| --- | --- | --- |
| 0 | Package, project instructions and offline CI | Existing checkout |
| 1 | Validated CSVs and sourced research candidates | Human plant export, primary papers |
| 2 | Tested grading, gaps, sample sizes and partner ranking | Row contracts |
| 3 | Query pipeline, study review and saved briefs | Data, rules and language layer |
| 4 | Bilingual parsing and protocol text | Row contracts |
| 5 | Streamlit reviewer flow | Pipeline |
| 6 | Extraction evaluation | Language layer and independent human labels |
| 7 | Release and acceptance checks | Integrated prototype |

Run the pandan question in a fresh offline checkout, review the source, rerun the report, and approve the resulting brief. Test unknown questions, repeat approvals and a restart as well. Human-labelled evaluation data is a separate release dependency for reporting accuracy.
