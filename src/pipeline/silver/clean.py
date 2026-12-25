"""
Silver : nettoie et valide la table Bronze, écrit la table Silver.

Transformations :
- typage explicite des colonnes
- ajout de colonnes de traçabilité (_ingested_at, _source)
- lignes invalides écrites à part dans rejected_transactions, avec leur motif

Usage :
    uv run python -m src.pipeline.silver.clean
"""
from src.pipeline.spark_session import get_spark
from src.utils.logging import get_logger

log = get_logger("silver_clean")

from src.pipeline.paths import data_delta
from src.pipeline.silver.transform import save_silver

BRONZE_PATH = data_delta("bronze", "transactions")
SILVER_PATH = data_delta("silver", "transactions")
REJECTED_PATH = data_delta("silver", "rejected_transactions")


def main() -> None:
    log.info("=== Nettoyage Silver ===")

    spark = get_spark("Silver-Clean")
    df = spark.read.format("delta").load(str(BRONZE_PATH))

    log.info("Lignes Bronze : %d", df.count())

    counts = save_silver(df, SILVER_PATH, REJECTED_PATH)
    log.info("Écrit : %s", SILVER_PATH)
    log.info("Silver : %(silver_count)d lignes, %(rejected_count)d rejetées", counts)

    spark.stop()
    log.info("=== Terminé ===")


if __name__ == "__main__":
    main()
