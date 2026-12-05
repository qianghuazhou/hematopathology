# Evidence record format

Use JSON records with keys: `id`, `title`, `year`, `doi` and/or `pmid`, `source_url`, `verification_status`, and `claims`.

`verification_status` is one of `unverified`, `metadata_checked`, `full_text_reviewed`. These are declarations supplied by a reviewer, NOT statuses independently established by the offline validator.

Each claim has `text`, `source_id` (matching the record's `id`), and `reviewed` (boolean). An unreviewed claim may be stored but must not be published as verified.

Run: `python -m unittest discover -s evaluation/tests -v`
Check records: `python -m agents.evidence_validator evidence/example.json`
