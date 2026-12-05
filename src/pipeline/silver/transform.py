"""Nettoyage et contrôle qualité communs à la clôture et au bac à sable."""

from pyspark.sql import DataFrame, functions as F

from src.pipeline.silver.schema import SILVER_COLUMNS, validate_silver_schema
from src.rules.duplicates import DuplicateTransactions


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


def remove_exact_duplicates(df: DataFrame) -> DataFrame:
    distinct = df.dropDuplicates()
    check_bronze_duplicates(distinct)
    return distinct


def clean_transactions(df: DataFrame) -> DataFrame:
    case_sensitive = df.sparkSession.conf.get("spark.sql.caseSensitive") == "true"
    validate_silver_schema(df.columns, case_sensitive=case_sensitive)
    for column, spark_type in SILVER_COLUMNS.items():
        df = df.withColumn(column, F.col(column).cast(spark_type))
    return (
        df.filter(
            F.col("transaction_id").isNotNull()
            & F.col("amount").isNotNull()
            & F.col("timestamp").isNotNull()
            & (F.abs(F.col("amount")) <= 10_000)
        )
        .withColumn("_ingested_at", F.current_timestamp())
        .withColumn("_source", F.lit("transactions.csv"))
    )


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
