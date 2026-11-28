# Tamra demo data

`herbs.csv` and `compounds.csv` contain a subset of the supplied [Thai food plant export](../thai_food_plants_database.csv). The importer matches botanical names, assigns English display names and IDs, and copies the Thai name, medicinal part and ethnomedicinal uses. It retains author–year references as context for human review. The plant export supplies phytochemical names or classes without concentrations, units or URLs. Pandan’s three entries are classes.

From the repository root, run `python -m scripts.import_herbdb` to regenerate the two tables after installing dependencies. The importer writes the herb and compound tables.

## Published study candidates

The original plant export contains author–year citations. Tamra’s study rows come from the publications below and start with `approved=false`. The `n` column is the total study sample. Review the source, preparation and measured endpoint before approving any row for grading.

- **Booranasuksakul et al. (2023).** A randomized crossover study recruited 13 healthy Thai volunteers aged 20–23 at Burapha University. The pandan beverage contained dried leaf powder plus glucose and was compared with glucose alone. Blood glucose was higher with pandan at 90 minutes (Table 2, p = 0.01). No other measured time point showed a significant difference, and the numerically lower glucose area under the curve did not establish a benefit. The row codes postprandial blood glucose as `negative` for the proposed lowering effect. [Journal of the Nutrition Association of Thailand](https://he01.tci-thaijo.org/index.php/JNAT/article/view/249738)
- **Saenthaweesuk et al. (2016).** A Thai laboratory study used four groups of eight male mice. In obese mice given aqueous pandan leaf extract, blood glucose was lower at 60 and 120 minutes after an oral glucose challenge compared with obese vehicle controls (Figure 2E). The row codes the post-load outcome as `positive` and the population as `non_human`. [Asian Pacific Journal of Tropical Biomedicine](https://doi.org/10.1016/j.apjtb.2016.08.010)
- **Reshidan et al. (2019).** This cited study used 30 male rats in Malaysia. Fasting plasma glucose fell significantly from week 8 to week 16 in the six-rat pandan-treated metabolic syndrome group. Figure 4A reports a within-group change without a formal week-16 comparison against the six-rat tap-water group. The row codes fasting plasma glucose as `mixed` to record that limitation. [BMC Complementary and Alternative Medicine](https://doi.org/10.1186/s12906-019-2627-0)

An additional before-and-after study by Chiabchalard and Nooron (2015) gives different control glucose values in its abstract and main results. Those values imply opposite directions relative to the treatment mean, so it is outside the candidate set pending clarification. The cited Shukor et al. (2018) study measured xanthine oxidase and uric acid rather than blood glucose. [2015 paper](https://pmc.ncbi.nlm.nih.gov/articles/PMC4329610/), [2018 paper](https://doi.org/10.1111/ijfs.13728)

## Mock partner data and claim tiers

Partner names, capabilities, costs and timelines are fictional and carry the Mock label. The claim-tier table contains illustrative grades and wording.

Illustrative, not regulatory advice. Thai FDA review required.
