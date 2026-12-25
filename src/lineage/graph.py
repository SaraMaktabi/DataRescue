"""
Graphe de lignage DataRescue (NetworkX).

Nœuds  : tables du pipeline (source, bronze, silver, gold, reports)
Arêtes : dépendances (A -> B signifie "B dépend de A")

Fonctions :
- build_lineage_graph()      : construit le graphe statique
- get_upstream(node)          : tables en amont d'un nœud
- get_downstream(node)        : tables en aval (rayon d'impact)
- save_graph(path)            : sauvegarde le graphe en JSON
- load_graph(path)            : recharge le graphe depuis JSON

Usage :
    uv run python -m src.lineage.graph
"""
from __future__ import annotations

import json
from pathlib import Path

import networkx as nx

from src.utils.logging import get_logger

log = get_logger("lineage")

GRAPH_PATH = Path("data/delta/lineage/graph.json")


def build_lineage_graph() -> nx.DiGraph:
    """
    Construit le graphe de lignage du pipeline datarescue_daily_close.

    Format : A -> B signifie "B dépend de A" (A est en amont de B).
    """
    g = nx.DiGraph()

    # Nœuds (avec attribut "layer" pour colorer le graphe plus tard)
    nodes = {
        "source.transactions_csv": {"layer": "source"},
        "source.cards_csv":        {"layer": "source"},
        "source.users_csv":        {"layer": "source"},
        "bronze.transactions":     {"layer": "bronze"},
        "silver.transactions":     {"layer": "silver"},
        "gold.daily_account_summary":   {"layer": "gold"},
        "gold.daily_merchant_summary":  {"layer": "gold"},
        "gold.reconciliation_check":    {"layer": "gold"},
        "reports.daily_account_summary":  {"layer": "report"},
        "reports.daily_merchant_summary": {"layer": "report"},
        "reports.reconciliation_check":   {"layer": "report"},
    }
    g.add_nodes_from(nodes.items())

    # Arêtes (dépendances)
    edges = [
        # Source -> Bronze
        ("source.transactions_csv", "bronze.transactions"),
        # Bronze -> Silver
        ("bronze.transactions", "silver.transactions"),
        # Silver -> Gold
        ("silver.transactions", "gold.daily_account_summary"),
        ("silver.transactions", "gold.daily_merchant_summary"),
        ("silver.transactions", "gold.reconciliation_check"),
        # R7 compare Gold au fichier ingéré
        ("bronze.transactions", "gold.reconciliation_check"),
        # Gold -> Reports
        ("gold.daily_account_summary", "reports.daily_account_summary"),
        ("gold.daily_merchant_summary", "reports.daily_merchant_summary"),
        ("gold.reconciliation_check", "reports.reconciliation_check"),
    ]
    g.add_edges_from(edges)

    return g


def get_upstream(g: nx.DiGraph, node: str) -> list[str]:
    """Retourne les tables en amont d'un nœud (dans l'ordre topologique)."""
    if node not in g:
        raise KeyError(f"Nœud inconnu : {node}")
    ancestors = nx.ancestors(g, node)
    return sorted(ancestors, key=lambda n: nx.shortest_path_length(g, n, node))


def get_downstream(g: nx.DiGraph, node: str) -> list[str]:
    """Retourne les tables en aval d'un nœud (rayon d'impact)."""
    if node not in g:
        raise KeyError(f"Nœud inconnu : {node}")
    descendants = nx.descendants(g, node)
    return sorted(descendants, key=lambda n: nx.shortest_path_length(g, node, n))


def save_graph(g: nx.DiGraph, path: Path = GRAPH_PATH) -> None:
    """Sauvegarde le graphe en JSON (node-link format)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    data = nx.node_link_data(g)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    log.info("Graphe sauvegardé : %s (%d nœuds, %d arêtes)", path, g.number_of_nodes(), g.number_of_edges())


def load_graph(path: Path = GRAPH_PATH) -> nx.DiGraph:
    """Recharge le graphe depuis JSON."""
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    return nx.node_link_graph(data, directed=True)

def draw_graph(g: nx.DiGraph, path: Path = Path("data/reports/lineage_graph.png")) -> None:
    """Dessine le graphe et le sauvegarde en PNG."""
    import matplotlib
    matplotlib.use("Agg")  # pas d'affichage interactif
    import matplotlib.pyplot as plt

    path.parent.mkdir(parents=True, exist_ok=True)

    # Couleurs par couche
    color_map = {
        "source": "#9CA3AF",   # gris
        "bronze": "#B45309",   # brun
        "silver": "#6B7280",   # gris clair
        "gold": "#CA8A04",     # or
        "report": "#059669",   # vert
    }
    node_colors = [color_map.get(g.nodes[n].get("layer", ""), "#000") for n in g.nodes]

    # Layout hiérarchique (de gauche à droite)
    pos = {}
    layers = {"source": 0, "bronze": 1, "silver": 2, "gold": 3, "report": 4}
    for node, data in g.nodes(data=True):
        layer = data.get("layer", "")
        x = layers.get(layer, 0)
        # y = position verticale : on empile les nœuds d'une même couche
        same_layer = [n for n in g.nodes if g.nodes[n].get("layer") == layer]
        y = same_layer.index(node) - (len(same_layer) - 1) / 2
        pos[node] = (x, y)

    plt.figure(figsize=(14, 8))
    nx.draw(
        g, pos,
        with_labels=True,
        node_color=node_colors,
        node_size=2500,
        font_size=8,
        font_weight="bold",
        arrows=True,
        arrowsize=20,
        edge_color="#374151",
        connectionstyle="arc3,rad=0.1",
    )
    plt.title("DataRescue — Lineage Graph", fontsize=14, fontweight="bold")
    plt.tight_layout()
    plt.savefig(path, dpi=150, bbox_inches="tight")
    plt.close()
    log.info("Image sauvegardée : %s", path)


def draw_graph_interactive(g: nx.DiGraph, path: Path = Path("data/reports/lineage_graph.html")) -> None:
    """Génère un HTML interactif avec PyVis."""
    from pyvis.network import Network

    path.parent.mkdir(parents=True, exist_ok=True)
    net = Network(height="750px", width="100%", directed=True, bgcolor="#ffffff")

    color_map = {
        "source": "#9CA3AF", "bronze": "#B45309", "silver": "#6B7280",
        "gold": "#CA8A04", "report": "#059669",
    }
    for node, data in g.nodes(data=True):
        layer = data.get("layer", "")
        net.add_node(
            node,
            label=node.split(".")[-1],
            title=node,
            color=color_map.get(layer, "#000"),
            shape="box",
        )
    for src, dst in g.edges():
        net.add_edge(src, dst, arrows="to")

    net.set_options("""
    {
      "layout": { "hierarchical": { "direction": "LR", "sortMethod": "directed" } },
      "physics": { "enabled": false },
      "edges": { "smooth": { "type": "cubicBezier" } }
    }
    """)
    net.write_html(str(path))
    log.info("HTML interactif sauvegardé : %s", path)


def main() -> None:
    log.info("=== Construction du graphe de lignage ===")
    g = build_lineage_graph()

    log.info("Nœuds : %d", g.number_of_nodes())
    log.info("Arêtes : %d", g.number_of_edges())

    # Démonstration : amont et aval de silver.transactions
    target = "silver.transactions"
    log.info("Amont de %s : %s", target, get_upstream(g, target))
    log.info("Aval de %s : %s", target, get_downstream(g, target))

    # Démonstration : rayon d'impact d'une panne sur la source
    source = "source.transactions_csv"
    log.info("Impact d'une panne sur %s : %s", source, get_downstream(g, source))

    save_graph(g)

    # Visualisations
    log.info("=== Génération des visualisations ===")
    draw_graph(g)              # PNG statique (rapport)
    draw_graph_interactive(g)  # HTML interactif (démo)

    log.info("=== Terminé ===")


if __name__ == "__main__":
    main()