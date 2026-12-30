"""Offline evidence-record validation; NOT live bibliographic or scientific verification."""
import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

DOI_RE = re.compile(r"^10\.\d{4,9}/\S+$", re.IGNORECASE)
PMID_RE = re.compile(r"^[1-9]\d{0,8}$")
STATUSES = {"unverified", "metadata_checked", "full_text_reviewed"}


def validate_record(record):
    errors = []
    if not isinstance(record, dict):
        return ["record must be a JSON object"]
    for field in ("id", "title"):
        if not isinstance(record.get(field), str) or not record[field].strip():
            errors.append(f"{field}: required nonempty string")
    year = record.get("year")
    if type(year) is not int or not 1900 <= year <= 2100:
        errors.append("year: integer between 1900 and 2100 required")
    doi, pmid = record.get("doi"), record.get("pmid")
    if not doi and not pmid:
        errors.append("at least one of doi or pmid required")
    if doi is not None and (not isinstance(doi, str) or not DOI_RE.fullmatch(doi)):
        errors.append("doi: invalid syntax")
    if pmid is not None and (not isinstance(pmid, str) or not PMID_RE.fullmatch(pmid)):
        errors.append("pmid: invalid syntax")
    url = record.get("source_url")
    if not isinstance(url, str):
        errors.append("source_url: HTTPS URL required")
    else:
        p = urlparse(url)
        if p.scheme != "https" or not p.netloc or p.username or p.password or any(c.isspace() for c in url):
            errors.append("source_url: HTTPS URL required")
    if record.get("verification_status") not in STATUSES:
        errors.append("verification_status: invalid value")
    claims = record.get("claims")
    if not isinstance(claims, list):
        errors.append("claims: array required")
    else:
        for i, claim in enumerate(claims):
            if not isinstance(claim, dict):
                errors.append(f"claims[{i}]: object required")
                continue
            if not isinstance(claim.get("text"), str) or not claim["text"].strip():
                errors.append(f"claims[{i}].text: required")
            if claim.get("source_id") != record.get("id") or not record.get("id"):
                errors.append(f"claims[{i}].source_id: must match record id")
            if type(claim.get("reviewed")) is not bool:
                errors.append(f"claims[{i}].reviewed: boolean required")
    return errors


def validate_document(data):
    if not isinstance(data, list):
        return ["top-level JSON must be an array"]
    errors = []
    ids = set()
    for i, record in enumerate(data):
        errors.extend(f"record[{i}]: {error}" for error in validate_record(record))
        if isinstance(record, dict) and isinstance(record.get("id"), str):
            if record["id"] in ids:
                errors.append(f"record[{i}]: duplicate id")
            ids.add(record["id"])
    return errors


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("json_file", type=Path)
    args = parser.parse_args(argv)
    try:
        data = json.loads(args.json_file.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        print(f"Input error: {exc}", file=sys.stderr)
        return 2
    errors = validate_document(data)
    if errors:
        for error in errors:
            print(f"ERROR: {error}", file=sys.stderr)
        return 1
    print(f"PASS: {len(data)} records structurally valid; bibliographic truth and clinical claims NOT verified")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
