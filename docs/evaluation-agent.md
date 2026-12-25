# Évaluation de l'agent de diagnostic

L'agent est noté sur 15 pannes préparées qu'aucune règle ne reconnaît, avec
`qwen2.5:7b` en local. Les pannes, les causes attendues et les actions acceptées
sont dans `config/agent_evaluation.yaml`.

| Mesure | Avant | Après |
| --- | --- | --- |
| Cause correcte, 10 pannes principales | 6 / 10 | 9 / 10 |
| Cause correcte, 5 pannes de contrôle | 5 / 5 | 5 / 5 |
| Action adaptée, 10 pannes principales | 4 / 10 | 10 / 10 |
| Action adaptée, 5 pannes de contrôle | 2 / 5 | 5 / 5 |
| Plan inadapté accepté par le superviseur | 0 | 0 |

« Avant » : l'agent recevait le message d'erreur et le nom de la tâche.
« Après » : il reçoit aussi le type d'erreur, la trace dans notre code, les
colonnes manquantes ou inconnues et les compteurs des tâches précédentes. Il choisit seulement parmi les
actions confirmées par les faits enregistrés, et propose des vérifications.

## Détail

| Cause attendue | Cause avant | Cause après | Action avant | Action après |
| --- | --- | --- | --- | --- |
| La source a ajouté une colonne « currency », refusée par la table Delta existante. | non | oui | non | oui |
| Le disque est plein pendant l'export. | oui | oui | oui | oui |
| Le droit d'écriture manque sur le dossier ou le fichier des rapports. | oui | oui | non | oui |
| Le serveur de fichiers MinIO est arrêté ou injoignable. | oui | oui | oui | oui |
| Le fichier n'est pas en UTF-8 (sans doute Latin-1 ou Windows-1252). | oui | oui | non | oui |
| Silver est vide, car toutes les lignes ont été rejetées. | non | non | oui | oui |
| Spark ne démarre pas, car Java est absent ou incompatible. | non | oui | non | oui |
| Deux exécutions ont écrit dans la même table en même temps. | oui | oui | oui | oui |
| Le total des crédits est vide (None) dans le calcul de l'écart. | non | oui | non | oui |
| La source n'a pas répondu à temps. | oui | oui | non | oui |
| Une ligne du CSV n'a pas le bon nombre de champs. | oui | oui | non | oui |
| La table Gold des comptes n'a pas été créée avant l'export. | oui | oui | oui | oui |
| Le paquet Python delta-spark n'est pas installé. | oui | oui | non | oui |
| Une date de la source n'existe pas ou n'a pas le bon format. | oui | oui | non | oui |
| Le serveur de la source est indisponible pour le moment. | oui | oui | oui | oui |

## Refaire la mesure

```powershell
.\.venv\Scripts\python.exe -m src.agents.evaluate resultats.json
```

La mesure dure environ 20 minutes sans carte graphique.

La notation cherche des mots-clés dans la cause. Toutes les causes ont aussi été
relues, et quelques synonymes ajoutés à la liste, avec la même grille pour les deux
versions. Les cinq pannes de contrôle ont été écrites après le choix de la consigne
et des actions permises.
