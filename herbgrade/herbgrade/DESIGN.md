# HerbGrade design plan (v0.4)

## Brief, as understood
- **Subject:** a working tool for a Thai herbal-product venture. It finds Thai plants worth turning into a graded product (the manuka model), checks the evidence and safety, and grades batches by a measured marker compound.
- **Audience:** founders, product developers and regulatory staff. They are fluent in Thai plant names and will read research summaries, but they are not pharmacologists.
- **Primary job:** decide which herb to develop next, and be able to defend that decision with sources.

## Where the look comes from
The subject's own world, not a generic "wellness" palette:
- **Mo hom indigo**, the indigo-dyed cotton of Phrae: the ink and the navigation.
- **Sangkhalok celadon**, the pale grey-green glaze of Sukhothai ceramics: the ground.
- **Turmeric (khamin)**, the most recognisable Thai medicinal colour: the one accent, kept for what's selected or graded.
- **The HPLC chromatogram**, the trace a lab uses to grade a herb. The evidence file is full of HPLC fingerprints and marker assays. This becomes the signature visual.

## Tokens
| Name | Hex | Role |
| --- | --- | --- |
| Celadon | `#E4EADF` | Page ground |
| Rice paper | `#F7F9F4` | Working surfaces (panels, tables) |
| Mo hom | `#1D2C55` | Ink, navigation rail, chromatogram line |
| Mo hom soft | `#4B5A7C` | Secondary text (7.1:1 on rice paper) |
| Turmeric | `#E3A21A` | The single accent: selected peak, grade seal, primary action fill (with Mo hom text) |
| Leaf | `#2E7558` | Evidence that supports |
| Lacquer | `#A9343A` | Evidence against, and harm |

**Type.** Both faces are from the Thai foundry Cadson Demak and cover Thai and Latin script, which matters because Thai names sit beside Latin ones throughout.
- **Bai Jamjuree** (600/700): headings and numbers. It's angular and technical, close to lab instrument lettering.
- **Anuphan** (400/500/600): body text. It's humanist and calm, and reads well in long evidence notes.
- Scale (px): 13, 15, 17, 20, 24, 32, 44, 56. Body 15/1.55. Line length is capped near 72 characters for prose.
- No all-caps labels, no tracked-out eyebrows, and no single accented word in headlines.

**Layout.** A narrow Mo hom rail on the left groups the screens by the actual workflow, which is a true sequence, so numbering it is honest: **1 Discover** (Opportunity, Atlas, Core herbs, Dishes), **2 Prove** (Evidence, Research, Potency), **3 Make** (Grade, Markets), then Data. Every label is bilingual, Thai under English. Content is left-aligned on Celadon. Working areas sit on Rice paper panels distinguished by tone, not by borders and shadows. Numbers are right-aligned with tabular figures.

```
┌──────┬───────────────────────────────────────────────┐
│ Herb │  Opportunity Finder                          │
│ Grade│  ค้นหาโอกาส                                   │
│      │  ╭╮    ╭─╮        ╭╮                         │  <- chromatogram: one peak per
│ 1 ...│ ─╯╰────╯ ╰──╮╭────╯╰───────                  │     health area, click to pick
│ 2 ...│  lungs gut liver skin ...                    │
│ 3 ...│  ┌──────────────────────────────────────┐    │
│      │  │ 1  Ginger  ~fingerprint~   76  [Res] │    │  <- every plant carries its own
│ Data │  │ 2  Licorice ~fingerprint~  66        │    │     research fingerprint
└──────┴──┴──────────────────────────────────────┴────┘
```

## Principles
1. **One bold thing: the research fingerprint.** Each plant's PHARM research across the 17 health areas is drawn as a chromatogram trace in the same fixed order everywhere, so plants can be compared at a glance. The chosen area's peak is Turmeric. Everything around it stays quiet.
2. **Evidence is never shown without its limits.** Every curated record shows its finding and its limitation together.
3. **Realism where it earns it.** The grading screen renders the actual product: an amber jar whose label prints the lab trace with the measured marker peak. Typing a lab result raises the peak.
4. **Motion only once, and on response.** The chromatogram draws in once when the Opportunity Finder loads. After that, motion only answers clicks. Reduced-motion settings turn it off.
5. **Quality floor:** works down to phone width, has visible keyboard focus, keeps 4.5:1 contrast, and uses real buttons and links.

## Review against the defaults (what changed and why)
- **The first instinct was to keep the forest-green sidebar on a warm off-white.** That's the stock "herbal wellness" look and sits close to the cream-and-serif default, so it was replaced with Mo hom indigo on Celadon, colours taken from Thai textile and ceramic traditions.
- **The first instinct for the Opportunity hero was a big number with a small label.** That's the default treatment, so it was replaced with an interactive chromatogram of all research by health area, which is also the area picker.
- **The current UI uses ALL-CAPS eyebrows, "A · B · C" meta strings, arrows on links, and identical rounded cards with soft shadows.** All of these are removed. Metadata becomes plain sentence-case lines. Panels differ by role: large radius for working panels, small radius for chips, and a shadow only under the physical jar.
- **Monospace data labels are not used.** Bai Jamjuree's tabular figures carry the numbers.
