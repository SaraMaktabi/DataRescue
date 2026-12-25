"""Nettoyage et contrôle qualité communs à la clôture et au bac à sable."""

from pathlib import Path

from pyspark.sql import Column, DataFrame, functions as F

from src.pipeline.silver.schema import SILVER_COLUMNS, validate_silver_schema
from src.rules.amounts import check_amount_rate
from src.rules.duplicates import DuplicateTransactions

MAX_ABSOLUTE_AMOUNT = 10_000


def check_bronze_duplicates(df: DataFrame) -> None:
    identifier = F.expr("try_cast(transaction_id as bigint)")
    counts = df.filter(identifier.isNotNull()).groupBy(identifier).agg(
        F.count("*").alias("copies"),
        F.countDistinct(F.struct(*(F.col("`" + col.replace("`", "``") + "`") for col in df.columns))).alias("variants"),
    )
    duplicates, conflicts = counts.where(F.col("copies") > 1).agg(
        F.count("*"), F.count(F.when(F.col("variants") > 1, 1)),
    ).first()
    if duplicates:
        raise DuplicateTransactions(duplicates, conflicts)


def check_bronze_amounts(df: DataFrame) -> None:
    """Refuse un taux anormal de montants que le nettoyage supprimerait en silence."""
    unreadable = F.expr("try_cast(amount as double)").isNull()
    check_amount_rate(*df.agg(F.count("*"), F.count(F.when(unreadable, 1))).first())


def remove_exact_duplicates(df: DataFrame) -> DataFrame:
    distinct = df.dropDuplicates()
    check_bronze_duplicates(distinct)
    return distinct


def rejection_reasons() -> Column:
    """Motifs de rejet d'une ligne Bronze, chaîne vide si elle est valide."""
    value = {column: F.col(column).cast(spark_type) for column, spark_type in SILVER_COLUMNS.items()}
    return F.concat_ws(
        ", ",
        F.when(value["transaction_id"].isNull(), "identifiant illisible"),
        F.when(value["amount"].isNull(), "montant manquant ou illisible"),
        F.when(F.abs(value["amount"]) > MAX_ABSOLUTE_AMOUNT, "montant hors limite"),
        F.when(value["timestamp"].isNull(), "date illisible"),
    )


def clean_transactions(df: DataFrame) -> DataFrame:
    case_sensitive = df.sparkSession.conf.get("spark.sql.caseSensitive") == "true"
    validate_silver_schema(df.columns, case_sensitive=case_sensitive)
    df = df.filter(rejection_reasons() == "")
    for column, spark_type in SILVER_COLUMNS.items():
        df = df.withColumn(column, F.col(column).cast(spark_type))
    return (
        df.withColumn("_ingested_at", F.current_timestamp())
        .withColumn("_source", F.lit("transactions.csv"))
    )


def rejected_transactions(df: DataFrame) -> DataFrame:
    """Lignes Bronze écartées de Silver, avec leurs valeurs d'origine et le motif."""
    return (
        df.withColumn("rejection_reason", rejection_reasons())
        .filter(F.col("rejection_reason") != "")
        .withColumn("_rejected_at", F.current_timestamp())
    )


def save_silver(bronze: DataFrame, silver_path: Path, rejected_path: Path) -> dict[str, int]:
    """Écrit les transactions valides et, à part, celles qui sont rejetées."""
    silver, rejected = clean_transactions(bronze), rejected_transactions(bronze)
    for table, path in ((silver, silver_path), (rejected, rejected_path)):
        table.write.format("delta").mode("overwrite").option("overwriteSchema", "true").save(str(path))
    return {"silver_count": silver.count(), "rejected_count": rejected.count()}


def check_transaction_quality(df: DataFrame) -> dict[str, int]:
    total = df.count()
    duplicates = df.groupBy("transaction_id").count().filter(F.col("count") > 1).count()
    if duplicates > 0:
        raise ValueError(f"Doublons détectés : {duplicates} transaction_id dupliqués")

    nulls = df.filter(
        F.col("transaction_id").isNull()
        | F.col("amount").isNull()
        | F.col("timestamp").isNull()
    ).count()
    if nulls > 0:
        raise ValueError(f"Nulls détectés : {nulls} lignes avec nulls critiques")
    return {"total": total, "duplicates": duplicates, "nulls": nulls}
