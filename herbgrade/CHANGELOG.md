# HerbGrade Prototype Change Summary

This document records the current prototype changes for the `feature/nutrition-prototype-2` branch. HerbGrade is being framed as a B2B research collaboration aid: a product company can describe a product or evidence gap, and the prototype helps organize relevant herbs, research signals, candidate measurements, and potential batch specifications for discussion with a university or research centre.

## Product framing

- Repositioned HerbGrade as an exploratory lot-by-lot marker and research workflow for Thai herb products. Candidate compounds, scores, thresholds, and supply estimates are explicitly described as needing validation.
- Updated the navigation note and README language so the prototype does not imply that it certifies products, proves health effects, or has validated grading specifications.

## Pilot shortlist

- Renamed **Potency Index** to **Pilot shortlist** and changed the page language to explain that the ranking is for planning a possible grading pilot, not a measure of potency, efficacy, or quality.
- Added plain-language descriptions of the four inputs:
  - **Study signals:** recorded assay indicators in the source dataset, not study quality or proof in people.
  - **Food use:** linked dishes in the prototype dataset, not consumer demand.
  - **Candidate compound:** a proposed analyte to investigate, not a validated quality marker.
  - **Supply data:** used only when actual data is available.
- The evidence component is `(positive antibacterial strains + 2 when antiviral data is recorded + 1 when an anti-inflammatory assay is recorded) / 7`.
- The food-use component scales linked dish counts on a logarithmic scale against the most frequently linked plant. The interface can include or exclude inferred dish links.
- The candidate-compound component is 1 when a candidate is named and 0 otherwise. Supply is unknown for all plants in the current data, so missing supply is excluded and the remaining active weights are renormalized.
- The overall score is a weighted mean of available components, converted to a rounded 0–100 score. Users can adjust the relative weights. Ties are ordered by study signals and then plant name.
- Added a contribution bar and legend: dark green = study signals, light green = food use, amber = candidate compound, grey = supply data. Bar segments show contributions to the planning score, not potency.

## Batch grading

- Renamed the page to **Batch grading** and clarified that a user enters a laboratory result for one product lot to see which illustrative band it falls into.
- Added a plain-language explanation of a marker compound: a named chemical that a lab can measure to compare batches. It may not be the main active ingredient, and measuring it alone does not prove a health benefit.
- Replaced placeholder claims about a scanned jar, lab verification, origin, and certificate with explicit demo states such as “Not entered” and “Not connected in prototype.”
- Added visible example cutoffs and made the currently selected band easier to identify. Bands use lower-inclusive, upper-exclusive intervals (for example, `20 to <50 mg/kg`); the configured thresholds remain placeholders and are not validated specifications.
- The demo grade only describes the entered concentration band. It does not establish potency, clinical effect, product quality, laboratory accreditation, or certification.

## Herb research evidence and references

- Added research-reference categories to the plant data build: phytochemistry, traditional use and pharmacology, anti-inflammatory assays, antibacterial tests, and antiviral tests.
- Added an evidence Spider map to plant detail pages where at least two categories have citations. Each axis counts distinct citations recorded for that topic on a shared 0–5 display scale; values above 5 are capped visually. The page states that the map reflects citation coverage in the dataset, not evidence strength, safety, or effectiveness.
- Added category-by-category citation lists below the map and retained a complete source-citation list for each plant.
- Added verified DOI links for three *Cymbopogon citratus* (lemongrass) references: Oladeji et al. (2019), Subramaniam, Yew & Sivasamugham (2020), and Rosmalena et al. (2019). Other author–year references are visibly marked “Paper link not verified yet” until matched to the correct paper. A citation string alone is not treated as a verified paper link.
- The source dataset contains author–year citations without full titles or DOI values for most entries. The remaining reference set therefore needs a record-by-record bibliographic check before links can be added safely.

## Botanical-name typography

- Updated botanical-name rendering in the Herb Explorer and batch example so genus and species epithets are italic, infraspecific rank names and epithets (such as `var. aggregatum`) are italic, and nomenclatural author citations remain in roman type. The hybrid sign `×` is also roman.
- The renderer preserves the authority strings from the source data. Their spelling and standard author abbreviations have not yet been audited one by one against IPNI or another nomenclatural authority; typography changes should not be mistaken for a completed taxonomic-name validation.

## Data and implementation

- Extended `scripts/build_data.py` to retain reference categories in generated plant records, so the Spider map and grouped citation lists can be rebuilt from the source dataset.
- Updated generated `app/data/plants.json` with reference groups for the current 70 plants.
- The interface remains a prototype. It does not yet provide a live company-to-researcher matching service, validated analytical methods, supply-chain verification, clinical evidence grading, or product certification.

## Verification performed

- Checked JavaScript module syntax for the updated plant-name formatter and affected views.
- Checked the generated plant JSON parses and includes reference groups for all 70 plants.
- Cross-checked the three linked lemongrass papers against their DOI/publisher or PubMed records. The full reference list has not yet been bibliographically verified.
- The automated test suite was not run for this update.
