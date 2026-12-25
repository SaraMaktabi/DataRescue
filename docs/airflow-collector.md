# Collecteur Airflow de Silver

Les callbacks de `silver_clean` enregistrent dans `data/incidents/` le
résultat final `success` ou `failed` après exécution par Airflow. La clé de
rapprochement est le triplet `dag_id`, `run_id`, `task_id`. Le dossier JSON
contient les dates, la durée, le lien vers les logs de la tâche et, en cas
d’échec, l’erreur et un extrait de sa trace. Pour une colonne manquante, il
contient aussi les colonnes attendues, observées et manquantes.

Il y a un fichier par triplet. Une nouvelle exécution de la tâche pour un
même run remplace le dossier précédent. Une tâche bloquée par une dépendance,
ou un statut forcé manuellement dans l’interface, ne produit pas de dossier.
Les dossiers restent locaux et sont ignorés par Git.

## Tester avec Airflow

Depuis la racine du dépôt, avec Docker Desktop démarré et la base Airflow
initialisée :

```powershell
docker compose up -d airflow-scheduler airflow-webserver
```

Dans [Airflow](http://localhost:8080), active le DAG
`datarescue_collector_demo`, puis déclenche deux exécutions depuis **Trigger DAG**.

1. Laisse **Simuler le renommage de amount** désactivé. La tâche doit réussir.
2. Active **Simuler le renommage de amount**. La tâche doit échouer avec
   `Colonnes Silver introuvables : amount`.

La démo lit une copie en mémoire de l’en-tête original de `transactions.csv`
et utilise le même validateur de schéma et les mêmes callbacks que Silver.
La deuxième exécution renomme `amount` en `amount_renamed` dans cette copie.
Le CSV source et les tables Delta ne sont pas modifiés.

## Activer le score XGBoost avant Silver

Depuis l’environnement Python du projet qui a entraîné le modèle, exporte
l’expérience XGBoost standard et son seuil pour le conteneur Airflow.

```powershell
.\.venv\Scripts\python.exe -m src.prediction.portable_xgboost
```

La commande lit `data/prediction/xgb_detection/model.joblib` et `report.json`
et crée `airflow_xgb.json` dans le même dossier. Pour remplacer un export après
réentraînement, conserve l’ancien fichier sous un autre nom avant de relancer.

Dans le DAG de clôture, `predict_silver_failure` se lance entre `bronze_ingest`
et `silver_clean`. Il utilise le nombre de lignes, la taille du CSV, le taux de
valeurs vides de la colonne obligatoire la moins remplie, le calendrier et les résultats Silver
antérieurs disponibles. Les autres variables restent `null` et le modèle
applique son imputation d’entraînement. Le seuil est celui de l’expérience
simulée, donc le score sert à l’observation sur les exécutions Airflow.

En cas d’alerte, TreeSHAP mesure ce qui a fait monter le score. Les trois causes
principales sont enregistrées avec leur valeur mesurée et une action proposée,
par exemple « Valeurs vides dans les colonnes obligatoires : amount (8 %) ».
Les colonnes facultatives, comme `errors`, peuvent être vides sans créer d’alerte.

Le score et la décision sont écrits dans `data/airflow_predictions/`. Le
fichier a le même nom et les mêmes identifiants que son résultat dans
`data/incidents/`. Si l’artefact ou les mesures manquent, le statut du score
est `unavailable` et la décision d’alerte est nulle.

Dans Prevyn, ouvre **Exécutions Airflow** dans la barre latérale ou utilise
[la vue directe](http://127.0.0.1:8000/#airflow). Choisis **Démonstration**
pour retrouver les scénarios de test, ou **Clôture bancaire** pour les
exécutions du DAG principal. Clique sur **Actualiser** après un nouveau
lancement.

Sélectionne une exécution en échec pour consulter **R1 · Schéma**
dans son panneau de détail.
Le diagnostic vérifie que l’écart entre les colonnes attendues et observées
correspond aux colonnes manquantes relevées par Airflow. Prevyn affiche les
indices, la correction à faire confirmer et le contrôle à effectuer sur une
copie des données. Cette étape propose une correction et ne l’exécute pas.

```powershell
Get-ChildItem data/airflow_predictions -Filter '*.json' | ForEach-Object {
  $score = Get-Content -LiteralPath $_.FullName -Raw | ConvertFrom-Json
  $resultPath = Join-Path 'data/incidents' $_.Name
  if (Test-Path -LiteralPath $resultPath) {
    $result = Get-Content -LiteralPath $resultPath -Raw | ConvertFrom-Json
    [pscustomobject]@{ Run = $score.run_id; Score = $score.failure_score; Alerte = $score.alert; Statut = $result.status }
  }
}
```

Le DAG de démo utilise le même opérateur de prédiction avec des mesures calculées
directement sur le CSV, puis exécute le contrôle de schéma. La règle de renommage
est injectée après le calcul du score. Le prédicteur peut donc produire le même
score pour les deux cas. Le collecteur consigne ensuite le résultat réel de la démo.

## Déclencher les scénarios depuis PowerShell

Les mêmes scénarios peuvent être déclenchés depuis PowerShell, une fois le
DAG détecté par le planificateur :

```powershell
docker compose exec -T airflow-scheduler airflow dags unpause datarescue_collector_demo
docker compose exec -T airflow-scheduler airflow dags trigger datarescue_collector_demo
docker compose exec -T airflow-scheduler python -c "from airflow.api.common.trigger_dag import trigger_dag; trigger_dag('datarescue_collector_demo', conf={'rename_amount': True}, replace_microseconds=False)"
```

Attends que les deux tâches soient terminées, puis lis les dossiers :

```powershell
Get-ChildItem data/incidents -Filter '*.json' |
  ForEach-Object { Get-Content -LiteralPath $_.FullName -Raw | ConvertFrom-Json } |
  Where-Object dag_id -eq 'datarescue_collector_demo' |
  Sort-Object collected_at -Descending |
  Select-Object -First 2 |
  ConvertTo-Json -Depth 8
```

Les deux dossiers attendus contiennent respectivement `status: success`
avec `error: null` et `status: failed` avec
`error.evidence.missing_columns: ["amount"]`.

## Vérifier Bronze → XGBoost → Silver avec Spark et Delta

Dans [Airflow](http://localhost:8080), active `datarescue_daily_close`
et choisis **Trigger DAG w/ config**. Lance le scénario `nominal`, attends
qu’il se termine, puis lance `missing_amount`. Le champ du formulaire
**Validation isolée du parcours Bronze → Silver** correspond à
`validation_scenario`. En JSON, utilise respectivement
`{"validation_scenario": "nominal"}` et
`{"validation_scenario": "missing_amount"}`.

Chaque run lit une copie des 1 000 premières lignes sous
`data/scenarios/airflow_validation/` et écrit ses propres tables Delta. Le
CSV original et les tables habituelles restent disponibles pour la clôture
standard, dont le scénario est `off`. Le test nominal valide Silver et les
contrôles qualité. Le deuxième scénario renomme `amount` dans la copie et
Silver échoue sur le schéma après sa tentative de relance. Les scénarios
isolés s’arrêtent avant Gold.
Les résultats de validation restent exclus de l’historique utilisé pour
calculer le score des clôtures habituelles.

Dans [Prevyn](http://127.0.0.1:8000/#airflow), filtre **Clôture bancaire** puis
clique sur **Actualiser**. Les deux lignes portent un libellé **Validation**.
Vérifie le score et le statut de Silver, puis ouvre **R1 · Schéma** sur le
cas en échec.

## Vérifier la clôture jusqu'à Gold et au reporting

Déclenche `datarescue_daily_close` avec `{"validation_scenario":"full_gold"}`.
Comme le test nominal, ce scénario utilise une copie des 1 000 premières
lignes. Il poursuit l'exécution après Silver vers les agrégats Gold, la
réconciliation, le lignage et l'export.

Les résultats se trouvent sous `data/scenarios/airflow_validation/<dossier-du-run>/` :

- `delta/gold/` contient les trois tables Delta Gold.
- `delta/lineage/graph.json` contient le graphe de lignage du run.
- `reports/` contient les trois exports CSV, dont `reconciliation_check.csv`.

Dans les détails de la tâche `report_export`, la sortie XCom donne les chemins
complets des rapports. La ligne **Validation · clôture jusqu’à Gold** dans
Prevyn présente la prévision et le résultat de Silver pour ce run. Le statut
global de la clôture et l'export se vérifient dans Airflow.

Un écart de réconciliation est renseigné dans la table Gold via
`is_reconciled = false`. `check_recovery_allowed` applique ensuite R7. En cas
d'écart, cette tâche échoue sans réessai et bloque le lignage, l'export des
rapports et `notify_completion`. Prevyn affiche **Reprise refusée** et
**Revue humaine requise**, avec le nombre de jours concernés et jusqu'à dix écarts.

### Vérifier R7 depuis les transactions

Déclenche deux exécutions de `datarescue_daily_close` avec les paramètres suivants.
Chaque exécution génère ses propres transactions et rapports dans le dossier
isolé du run.

| Paramètres | Résultat attendu |
| --- | --- |
| `{"validation_scenario":"gold_balanced"}` | Quatre transactions sur deux jours. Les deux journées sont réconciliées dans `reconciliation_check.csv` et `notify_completion` réussit. |
| `{"validation_scenario":"gold_mismatch"}` | Le crédit de 25 du 30 novembre est retiré. L'écart de −25 est enregistré pour cette journée. `check_recovery_allowed` échoue et aucun rapport n'est exporté. |

Dans Prevyn, ouvre **Exécutions Airflow** et retrouve les runs par les libellés
**Clôture équilibrée** et **Clôture avec écart**. Pour le second run, ouvre
l'incident **R7 · Réconciliation** et vérifie le nombre de journées en écart.

### Démonstration rapide de R7

Déclenche `datarescue_reconciliation_demo` avec
`{"simulate_mismatch":true}`. Dans Prevyn, filtre **Démonstration** et ouvre
**R7 · Réconciliation** sur la ligne `check_recovery_allowed`. Le scénario de
démo simule 100 de débits et 75 de crédits. Airflow bloque
`notify_completion` et Prevyn affiche **Reprise refusée**. Avec
`{"simulate_mismatch":false}`, le contrôle et la notification réussissent.

La revue humaine est matérialisée dans le dossier d'incident et dans Prevyn.

### Valider le correctif R1 en bac à sable

1. Ouvre l’**Atelier de clôture** dans Prevyn et lance **Incident de schéma**.
   Tu peux aussi ouvrir **R1 · Schéma** depuis une tâche `silver_clean` en
   échec du scénario **Validation · colonne renommée** dans **Exécutions Airflow**.
2. Vérifie le renommage proposé, puis clique sur **Valider en bac à sable**.
   Prevyn déclenche `datarescue_schema_repair_sandbox` pour ce run et ouvre
   automatiquement son suivi.
3. Une fois le correctif validé, consulte le nombre de lignes traitées, les
   contrôles qualité et la version Delta Bronze dans le suivi.

Pour traiter un fichier reçu, utilise **Clôturer un fichier reçu** avec le CSV
[d’exemple équilibré](examples/transactions-r1-equilibrees.csv). Prevyn propose
`transaction_amount` → `amount` à partir des noms observés. Si plusieurs noms
de montant sont reconnus, choisis explicitement la colonne. Pour un import,
le bac à sable refuse les montants manquants, non convertibles ou non finis et
exige que toutes les transactions passent en Silver.

Le test lit une version précise de la table Bronze isolée de l’incident, applique
`amount_renamed` → `amount` et exécute les mêmes transformations et contrôles
Silver que la clôture. Le résultat Delta est écrit sous
`data/scenarios/airflow_schema_repair/<dossier-du-run>/silver`. Le run initial
reste disponible avec son échec et ses données d’origine.

### Approuver et suivre une reprise ciblée

Dans le `.env` local de Prevyn, renseigne `DATARESCUE_AIRFLOW_USER` et
`DATARESCUE_AIRFLOW_PASSWORD` avec un compte Airflow qui peut déclencher
les DAG de clôture, de bac à sable et de reprise, et activer ces DAG s’ils sont
en pause.
`DATARESCUE_AIRFLOW_URL` vaut `http://localhost:8080` par défaut. Ces
identifiants sont utilisés côté serveur.

1. Dans le suivi de la validation, vérifie le renommage et les contrôles
   Silver avant l’approbation.
2. Saisis ton nom, puis clique sur **Approuver et relancer Silver**. Prevyn
   journalise ce nom déclaré, la date, le résultat approuvé et l’identifiant
   unique de la reprise pour cette version Bronze. Le nom saisi sert à l’audit
   local de la démo.
3. Prevyn ouvre le suivi de la reprise et actualise son statut pendant
   l’exécution. Si l’envoi échoue, **Réessayer l’envoi vers Airflow** réutilise
   le même identifiant et l’approbation déjà enregistrée.

Le DAG rejoue le contrôle de réconciliation sur la correction et la version
Bronze déjà validées. Si R7 détecte un écart, **Reprise refusée** apparaît dans
Prevyn et le DAG s’arrête avant Silver. Si la réconciliation passe, il crée et
vérifie une copie Delta de Bronze, puis lance Silver, les contrôles qualité,
Gold et les rapports. Un second contrôle R7 précède la publication des rapports
et la clôture.

Le journal d’approbation se trouve dans
`data/scenarios/airflow_recovery/approvals.sqlite`. La copie Bronze,
les sorties Delta et les rapports sont séparés par run sous
`data/scenarios/airflow_recovery/<dossier-du-run>/`. La reprise utilise la
version Bronze et la correspondance de colonnes approuvées. Elle prend en
charge le scénario `missing_amount` et les incidents R1 issus d’un CSV importé.
