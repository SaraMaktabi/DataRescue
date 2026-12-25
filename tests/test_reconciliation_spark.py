"""Contrôle R7 et rejets Silver sur de vraies tables Spark (Java 17 requis)."""

import pytest

pytest.importorskip("pyspark")

from src.pipeline.gold.aggregate import (
    build_daily_account_summary,
    build_reconciliation_check,
    summarize_reconciliation,
)
from src.pipeline.silver.transform import clean_transactions, rejected_transactions

COLUMNS = "transaction_id, account_id, card_id, amount, timestamp, merchant_id, mcc"


@pytest.fixture(scope="module")
def spark():
    from pyspark.sql import SparkSession

    try:
        session = (
            SparkSession.builder.master("local[2]").config("spark.ui.enabled", "false")
            .config("spark.sql.shuffle.partitions", "2").getOrCreate()
        )
    except Exception as exc:  # noqa: BLE001 - Java absent ou incompatible
        pytest.skip(f"Spark indisponible : {type(exc).__name__}")
    yield session
    session.stop()


def bronze(spark, *rows):
    values = ", ".join(
        f"('{number}', '1', '1', {amount}, {day}, '1', '5411')" for number, (amount, day) in enumerate(rows, start=1)
    )
    return spark.sql(f"select * from values {values} t({COLUMNS})")


def control(source, *, gold=None, double_entry=False):
    accounts = build_daily_account_summary(clean_transactions(source if gold is None else gold))
    return summarize_reconciliation(build_reconciliation_check(
        source, rejected_transactions(source), accounts, double_entry=double_entry,
    ).cache())


DAY = "'2010-01-01 10:00:00'"


def test_card_payments_close_without_balanced_debits_and_credits(spark):
    assert control(bronze(spark, ("'80.10'", DAY), ("'-20'", DAY)))["non_reconciled"] == 0


def test_double_entry_file_still_requires_balance(spark):
    summary = control(bronze(spark, ("'-25'", DAY), ("'20'", DAY)), double_entry=True)
    assert summary["non_reconciled"] == 1
    assert (summary["examples"][0]["difference"], summary["examples"][0]["lost_transactions"]) == (-5.0, 0)


def test_transaction_missing_from_gold_is_refused(spark):
    source = bronze(spark, ("'80'", DAY), ("'20'", DAY))
    summary = control(source, gold=source.filter("transaction_id = '1'"))
    assert summary["non_reconciled"] == 1
    assert (summary["examples"][0]["lost_transactions"], summary["examples"][0]["lost_amount"]) == (1, 20.0)


def test_opposite_losses_do_not_compensate(spark):
    source = bronze(spark, ("'80'", DAY), ("'20'", DAY), ("'-20'", DAY))
    summary = control(source, gold=source.filter("transaction_id = '1'"))
    assert summary["examples"][0]["lost_transactions"] == 2


def test_rejected_rows_keep_original_values_and_reason(spark):
    source = bronze(
        spark, ("'10'", DAY), ("null", DAY), ("'abc'", DAY), ("'20000'", DAY), ("'NaN'", DAY), ("'5'", "'hier'"),
    )
    rejected = {row.transaction_id: (row.amount, row.rejection_reason) for row in rejected_transactions(source).collect()}
    assert rejected == {
        "2": (None, "montant manquant ou illisible"), "3": ("abc", "montant manquant ou illisible"),
        "4": ("20000", "montant hors limite"), "5": ("NaN", "montant hors limite"), "6": ("5", "date illisible"),
    }
    assert clean_transactions(source).count() == 1
    assert control(source)["non_reconciled"] == 0
