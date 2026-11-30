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

Ouvre [DataRescue](http://127.0.0.1:8000/). Le tableau utilise les résultats
simulés de `data/prediction/xgb_detection` et la comparaison de
`data/prediction/model_comparison`. Les commandes de génération sont dans le
[guide de prédiction](src/prediction/README.md).

### Analyse LLM des pannes

Démarre Ollama localement et utilise un modèle installé qui prend en charge les
réponses structurées. Le dashboard utilise `qwen3.5:latest` et
`http://127.0.0.1:11434` par défaut. Pour changer ces valeurs, définis
`OLLAMA_MODEL` et `OLLAMA_HOST` dans le terminal avant de lancer FastAPI.

Dans **Exécutions**, ouvre **Nettoyage** du **31 décembre 2025**, puis clique sur
**Analyser la panne**. Le premier appel peut prendre plus de temps pendant le
chargement du modèle. Ollama évalue si la mesure simulée étaye le diagnostic
proposé par la règle. Le dashboard reprend la mesure et la vérification
de la règle si l’analyse l’étaye. En l’absence d’indice vérifiable, le panneau affiche
**Cause indéterminée**. La relance simulée se confirme séparément.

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
