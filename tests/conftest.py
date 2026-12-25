import pytest

from src.api import auth


@pytest.fixture(autouse=True)
def isolated_accounts(monkeypatch, tmp_path_factory):
    """Aucun test ne touche aux vrais comptes."""
    monkeypatch.setattr(auth, "AUTH_DB", tmp_path_factory.mktemp("accounts") / "accounts.sqlite")
    monkeypatch.setattr(auth, "failures", {})
