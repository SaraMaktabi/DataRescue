"""
Export des tables Gold en CSV pour le reporting.

Lit les tables Delta Gold et les exporte dans data/reports/<table>.csv

Usage :
    uv run python -m src.pipeline.gold.export
"""
from pathlib import Path

from src.pipeline.paths import data_delta, data_reports
from src.pipeline.spark_session import get_spark
from src.utils.logging import get_logger

log = get_logger("gold_export")

GOLD_TABLES = [
    "daily_account_summary",
    "daily_merchant_summary",
    "reconciliation_check",
]


def export_table(spark, table_name: str, *, gold_dir: Path, reports_dir: Path) -> dict:
    """Exporte une table Gold en CSV (un seul fichier, header inclus)."""
    src = gold_dir / table_name
    dst = reports_dir / f"{table_name}.csv"

    df = spark.read.format("delta").load(str(src))
    count = df.count()

    # coalesce(1) pour produire un seul fichier CSV
    (
        df.coalesce(1)
        .write
        .option("header", "true")
        .mode("overwrite")
        .csv(str(dst.parent / f"{table_name}.tmp"))
    )

    # Récupère le fichier part-* et le renomme en <table>.csv
    import shutil
    tmp_dir = dst.parent / f"{table_name}.tmp"
    part_file = next(tmp_dir.glob("part-*.csv"))
    shutil.move(str(part_file), str(dst))
    shutil.rmtree(tmp_dir)

    log.info("Exporté : %s (%d lignes)", dst, count)
    return {"table": table_name, "rows": count, "path": str(dst)}


def export_reports(gold_dir: Path, reports_dir: Path) -> list[dict]:
    log.info("=== Export reporting Gold ===")
    spark = get_spark("Gold-Export")
    try:
        reports_dir.mkdir(parents=True, exist_ok=True)
        return [export_table(spark, name, gold_dir=gold_dir, reports_dir=reports_dir)
                for name in GOLD_TABLES]
    finally:
        spark.stop()


def main() -> None:
    export_reports(data_delta("gold"), data_reports())


if __name__ == "__main__":
    main()
