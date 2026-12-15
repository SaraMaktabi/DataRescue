# SentinelFlow — DataRescue Banque

Plateforme de data engineering bancaire : prédiction ML des pannes,
diagnostic par règles + agent LLM encadré, réparation contrôlée en sandbox.

## Tableau de supervision local

Depuis la racine du projet, installe et compile l'interface React, puis démarre
FastAPI avec l'environnement Python du projet.

```powershell
npm.cmd --prefix frontend ci
npm.cmd --prefix frontend run build
.\.venv\Scripts\python.exe -m uvicorn src.api.dashboard:app --host 127.0.0.1 --port 8000
```

Ouvre [Prevyn](http://127.0.0.1:8000/#supervision). La vue d’ensemble utilise
les prévisions et résultats enregistrés par Airflow. La page **Exécutions
Airflow** permet de chercher un run, de consulter son diagnostic et
d’approuver une reprise validée. Les cas exécutés dans les DAG de démonstration
sont accessibles avec la source **Démonstration**.

L’[atelier de clôture](http://127.0.0.1:8000/#atelier-cloture) permet de lancer
un scénario isolé, de suivre les tâches et de télécharger les rapports Gold
depuis Prevyn. Pour R1, ouvre le diagnostic, confirme le renommage dans le
bac à sable et approuve la reprise une fois le correctif validé. Le suivi
affiche la décision R7 et le statut de la reprise.

Dans **Dossiers d’incident**, la prochaine action apparaît avec l’état du
correctif et de la reprise. Le suivi d’équipe enregistre un responsable et
des notes dans la base SQLite locale. Les détails techniques donnent accès
aux preuves, à la chronologie et à l’export JSON du dossier.

L’**Agent de passation** sélectionne les faits enregistrés pour préparer un
résumé que tu peux copier. La prochaine action vient des contrôles du dossier.
L’agent utilise Ollama avec `qwen2.5:1.5b` par défaut. Lance
`ollama pull qwen2.5:1.5b` pour installer ce modèle, ou configure
`PREVYN_HANDOFF_MODEL` dans l’environnement de FastAPI.

La **Boîte de réception** regroupe les incidents **À traiter**, **En cours** et
**Résolus**. Chaque ligne ouvre le dossier associé et propose l’action qui
correspond à son état.

Pour tester R1 sur des données reçues, importe
[`transactions-r1-equilibrees.csv`](docs/examples/transactions-r1-equilibrees.csv)
dans **Importer un CSV**. L’aperçu affiche les colonnes et le nombre de
transactions avant le lancement. Silver signale l’absence de `amount`. Dans
le diagnostic, vérifie la proposition `transaction_amount` → `amount`, puis
lance le bac à sable. Après validation des quatre lignes, approuve la reprise.
La clôture doit réussir et publier les trois rapports Gold. Pour vérifier le
blocage R7 sur la même entrée, importe une copie privée du dernier crédit.

Dans le dossier R1 d’un CSV importé, **Analyser avec l’agent** soumet uniquement
les métadonnées de colonnes à Ollama. Une correspondance reconnue peut être
proposée pour le bac à sable. Si plusieurs noms sont plausibles, choisis la
colonne à confirmer. Le dossier suit la validation, l’approbation humaine et
la décision R7. Démarre Ollama et installe le modèle local avec
`ollama pull qwen2.5:0.5b`. La variable `PREVYN_AGENT_MODEL` permet de
choisir un autre modèle dans l’environnement de FastAPI.

Pour démontrer la déduplication, importe le [CSV qui contient une copie
exacte](docs/examples/transactions-doublon-exact.csv). Dans le dossier de
l’incident, l’agent propose de vérifier le retrait d’une seule copie. Le bac
à sable doit valider quatre transactions avant l’approbation humaine et R7.
Le [CSV avec deux montants différents pour le même
identifiant](docs/examples/transactions-doublon-conflictuel.csv) exige une
revue humaine.

Dans l’atelier, **Pression mémoire simulée** applique un modèle de régression
logistique entraîné sur des charges synthétiques. Le score utilise les lignes
et la taille mesurées à Bronze, ainsi qu’un budget simulé. Le dossier affiche
le délai entre le score qui a déclenché l’alerte et l’échec injecté, comparé à
une fenêtre de démonstration de 5 secondes. **Budget mémoire suffisant**
reprend le même fichier avec un budget plus élevé. Cette mesure porte sur la
simulation et sert à vérifier le parcours de l’alerte.

Démarre les services Airflow et renseigne `DATARESCUE_AIRFLOW_USER` et
`DATARESCUE_AIRFLOW_PASSWORD` dans le fichier `.env` pour utiliser l’atelier.

Les historiques synthétiques, l’évaluation des modèles et les explications
SHAP calculées hors ligne servent aux expériences décrites dans le
[guide de prédiction](src/prediction/README.md).

## Setup local (dev)
```powershell
uv venv
.\.venv\Scripts\Activate.ps1
uv sync


git clone https://github.com/<ton-user>/DataRescue.git
cd DataRescue
uv sync                    # recrée le venv exact depuis uv.lock
Copy-Item .env.example .env
docker compose up -d --build
```


## Données Delta
Les tables `data/delta/` ne sont **pas versionnées** dans Git.
Après un `git clone`, régénérez-les avec les scripts Bronze/Silver.

## Gold et lignage

- `daily_account_summary` agrège par compte et par jour les débits, les
  crédits, le flux net et le nombre de transactions.
- `daily_merchant_summary` agrège par marchand et par jour le volume et les
  montants des transactions.
- `reconciliation_check` compare les débits et les crédits par jour et
  renseigne `difference` et `is_reconciled`. La tâche Gold enregistre les
  écarts. Leur utilisation pour l'escalade et le blocage d'une reprise relève
  de la règle R7 du cahier des charges.

Le DAG exporte les tables Gold dans `data/reports/` et sauvegarde le graphe
de lignage NetworkX dans `data/delta/lineage/graph.json`. Pour la validation
isolée Bronze → Silver et la consultation dans Prevyn, consulte le
[guide du collecteur Airflow](docs/airflow-collector.md).
