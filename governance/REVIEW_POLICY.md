# Review and release policy

## Risk tiers
- Low: formatting, navigation and metadata; automated tests plus human PR review.
- Medium: literature summaries, research proposals and educational content; primary-source verification and expert review.
- High: diagnostic interpretation, clinical recommendations or patient-related material; approved secure environment, formal evaluation and qualified professional oversight. No autonomous clinical release.

## Release gates
- Evidence records pass schema/provenance validation.
- Every substantive medical claim has an explicit source identifier and review status.
- A valid identifier format is NOT evidence that the paper exists or supports a claim.
- CI failures block advancement; reviewer rejection leaves the PR unmerged.
- No automatic merging or deployment of medical changes.

## Metrics
Track first-pass review rejection, post-release revert rate, evidence-to-decision time, and on-time termination of experiments that miss predeclared thresholds. Record denominators and severity, not just percentages.

## Experiment discipline
Record owner, goal, success threshold, stop date and rollback plan before starting. Default to stopping unvalidated experiments.

## Privacy
Public repository and GitHub-hosted CI are not approved locations for patient-identifiable information or protected research data. Obtain institutional approval for any clinical integration.
