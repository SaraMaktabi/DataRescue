from pathlib import Path

import pytest

from src.pipeline.imported_transactions import store_import, validate_csv
from src.pipeline.validation import prepare_source

EXAMPLE = Path(__file__).resolve().parents[1] / "docs" / "examples" / "transactions-r1-equilibrees.csv"


def test_import_preserves_the_original_and_rejects_replacement(monkeypatch, tmp_path):
    monkeypatch.setattr("src.pipeline.validation.VALIDATION_DIR", tmp_path)
    context = {"run_id": "uploaded-run", "params": {"validation_scenario": "imported_csv"}}
    payload = EXAMPLE.read_bytes()
    store_import("uploaded-run", payload)
    store_import("uploaded-run", payload)
    with pytest.raises(ValueError, match="autre fichier"):
        store_import("uploaded-run", payload.replace(b"Boston", b"Paris"))
    assert prepare_source(context).read_bytes() == payload


def test_import_rejects_duplicate_columns_and_malformed_rows():
    payload = EXAMPLE.read_bytes()
    with pytest.raises(ValueError, match="double"):
        validate_csv(payload.replace(b"merchant_city", b"MERCHANT_ID", 1))
    with pytest.raises(ValueError, match="nombre de champs"):
        validate_csv(payload.replace(b"Boston,MA", b"Boston", 1))
