# Secondary pooled experiment

784 original records; 33 exact duplicate predictor/GGT/label copies removed before splitting. 751 remaining: 450 train, 150 validation, 151 test. Joint country/label stratification, random seed 42. Deduplication does not establish unique patient identity.

Fixed ExtraTrees GGT regression (100 trees, min_samples_leaf=5, log1p target) and logistic classifier (C=0.1). Five-fold cross-fitted training GGT, fold-local median imputation/scaling, and SMOTENC preserving categorical sex/diabetes. Unbalanced comparator uses identical partitions. Threshold maximizes validation balanced accuracy. No refitting or model selection on test. Training GGT metrics are cross-fitted; classification training metrics are in-sample for the classifier.

SMOTENC AUROC train 0.818, validation 0.828, test 0.799. This modest gap does not establish severe overfitting; it cannot exclude it either. Country shift remains plausible. This exploratory run inherits prior knowledge from discovery-wide model selection and is not pristine confirmatory testing.

Full metrics: server/pooled-experiment.json. Original geographically held-out results and deployed model remain unchanged. Offline execution source retained at /tmp/hepatosense-pooled/run.py and depends on archived Python tooling; npm serving does not require Python.
