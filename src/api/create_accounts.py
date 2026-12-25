"""
Crée les trois comptes de démonstration : opérateur, responsable et admin.

Le mot de passe est choisi au clavier. S'il est laissé vide, il est généré et
affiché une seule fois. Un compte existant n'est jamais modifié.

Usage :
    python -m src.api.create_accounts
"""

import secrets
from contextlib import closing
from getpass import getpass

from src.api.auth import create_user, open_accounts

ACCOUNTS = (
    ("operateur", "Opérateur démo", "operator"),
    ("responsable", "Responsable démo", "manager"),
    ("admin", "Admin démo", "admin"),
)


def main() -> None:
    with closing(open_accounts()) as database:
        existing = {row["username"] for row in database.execute("SELECT username FROM users")}
    for username, name, role in ACCOUNTS:
        if username in existing:
            print(f"{username} : le compte existe déjà.")
            continue
        password = getpass(f"Mot de passe pour {username} (10 caractères minimum, vide = généré) : ")
        while password and len(password) < 10:
            password = getpass("Trop court. Mot de passe (10 caractères minimum, vide = généré) : ")
        generated = not password
        password = password or secrets.token_urlsafe(9)
        create_user(username, name, role, password, "Installation")
        print(f"{username} : compte créé." + (f" Mot de passe : {password}" if generated else ""))


if __name__ == "__main__":
    main()
