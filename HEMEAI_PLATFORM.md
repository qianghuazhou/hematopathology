# HemeAI Platform — Sprint 0

Status: experimental, review-only. This repository is public.

## Architecture
- Knowledge Agent: proposes sourced changes to educational content.
- Research Agent: screens research opportunities and drafts protocols.
- Diagnostic Agent: future sandbox-only prototype; no clinical sign-out.
- Shared Evidence Validator: validates structured references and provenance before expert review.

## Safety boundaries
Never commit PHI, identifiable patient material, private research datasets, credentials, or protected clinical documents. No clinical data may be sent to public CI or an external model without institutional authorization. De-identification alone is not blanket authorization.

## Workflow
1. Prepare a structured evidence record.
2. Run the deterministic validator and its unit tests.
3. Manually verify source identity, article content, claims, and applicability.
4. Propose changes via draft pull request; obtain expert review before merge.
5. Record errors, rejected work, and unresolved capability limits.

## Sprint 0 definition of done
- Independent branch; no existing medical pages changed.
- Evidence schema, validator, tests, governance, and failure log committed.
- Validator rejects malformed, unsourced, and unsupported claims.
- Validator does NOT claim live DOI/PMID verification.
- Draft PR remains unmerged.

## Next sprint
Add a separate trusted bibliographic lookup adapter with network error handling, caching, source cross-checks and evidence-to-claim review. Keep clinical decisions human-owned.
