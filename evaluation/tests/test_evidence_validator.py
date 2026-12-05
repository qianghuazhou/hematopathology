import copy
import unittest

from agents.evidence_validator import validate_document, validate_record

BASE = {
    "id": "sample", "title": "Synthetic reference", "year": 2026,
    "doi": "10.1234/example", "source_url": "https://doi.org/10.1234/example",
    "verification_status": "unverified",
    "claims": [{"text": "Not a clinical claim", "source_id": "sample", "reviewed": False}],
}


class EvidenceValidatorTests(unittest.TestCase):
    def test_valid_synthetic_record(self):
        self.assertEqual(validate_record(BASE), [])

    def test_missing_identifier(self):
        record = copy.deepcopy(BASE)
        del record["doi"]
        self.assertTrue(validate_record(record))

    def test_malformed_doi(self):
        record = copy.deepcopy(BASE)
        record["doi"] = "not-a-doi"
        self.assertTrue(validate_record(record))

    def test_non_https_source(self):
        record = copy.deepcopy(BASE)
        record["source_url"] = "http://example.org"
        self.assertTrue(validate_record(record))

    def test_unsourced_claim(self):
        record = copy.deepcopy(BASE)
        record["claims"][0]["source_id"] = "another-paper"
        self.assertTrue(validate_record(record))

    def test_missing_review_flag(self):
        record = copy.deepcopy(BASE)
        del record["claims"][0]["reviewed"]
        self.assertTrue(validate_record(record))

    def test_duplicate_id(self):
        self.assertTrue(validate_document([BASE, copy.deepcopy(BASE)]))

    def test_wrong_top_level(self):
        self.assertTrue(validate_document(BASE))


if __name__ == "__main__":
    unittest.main()
