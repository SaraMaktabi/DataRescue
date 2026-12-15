"""Vérifie et conserve le CSV reçu pour une exécution isolée."""

import csv
import io
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile

from src.pipeline.silver.schema import AMOUNT_ALIASES, SILVER_COLUMNS
from src.pipeline.validation import IMPORTED_SCENARIO, transaction_source

MAX_CSV_BYTES = 5 * 1024 * 1024
MERCHANT_COLUMNS = {"merchant_city", "merchant_state"}


def validate_csv(contents: bytes) -> dict:
    try:
        reader = csv.reader(io.StringIO(contents.decode("utf-8-sig"), newline=""), strict=True)
        columns = next(reader, [])
        if not columns or any(not re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]{0,127}", col) for col in columns):
            raise ValueError("Le CSV doit avoir des en-têtes simples, séparés par des virgules.")
        if len({col.lower() for col in columns}) != len(columns):
            raise ValueError("Le CSV contient des noms de colonnes en double.")
        missing = (set(SILVER_COLUMNS) - {"amount"} | MERCHANT_COLUMNS) - set(columns)
        if missing:
            raise ValueError(f"Colonnes requises manquantes : {', '.join(sorted(missing))}.")
        if "amount" not in columns and not set(columns).difference(SILVER_COLUMNS, MERCHANT_COLUMNS):
            raise ValueError("Le CSV doit contenir amount ou une colonne à associer au montant.")
        rows = 0
        for line, row in enumerate(reader, start=2):
            if not row:
                continue
            if len(row) != len(columns):
                raise ValueError(f"Ligne {line} : le nombre de champs ne correspond pas à l’en-tête.")
            rows += 1
        if not rows:
            raise ValueError("Le CSV ne contient aucune transaction.")
    except (UnicodeDecodeError, csv.Error) as exc:
        raise ValueError("Le fichier doit être un CSV UTF-8 valide.") from exc
    return {
        "columns": columns,
        "rows": rows,
        "amount_columns": ["amount"] if "amount" in columns else [
            column for column in columns if column.lower() in AMOUNT_ALIASES
        ],
        "amount_ready": "amount" in columns,
    }


def store_import(run_id: str, contents: bytes) -> None:
    validate_csv(contents)
    target = transaction_source({"run_id": run_id, "params": {"validation_scenario": IMPORTED_SCENARIO}})
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with NamedTemporaryFile(dir=target.parent, suffix=".tmp", delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(contents)
        try:
            # Publish a complete file without replacing another request's input.
            os.link(temporary, target)
        except FileExistsError as exc:
            if target.read_bytes() != contents:
                raise ValueError("Cette demande est déjà associée à un autre fichier.") from exc
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
