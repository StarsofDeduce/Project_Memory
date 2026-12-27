<div align="center">

# Project_Memory

**Moteur de mémoire projet inter-sessions, ultra-sobre en tokens et compatible avec tout client IA**

<sub>Continuité automatique · Budget strict en 6 sections · `/memoff` silencieux en lecture · Routage inter-projets 0-Token · Anti-conflit ChatGPT</sub>

<p>
  <a href="./README.md">简体中文</a>
  &nbsp;·&nbsp;
  <a href="./README.en.md">English</a>
  &nbsp;·&nbsp;
  <a href="./README.ja.md">日本語</a>
  &nbsp;·&nbsp;
  <strong>Français</strong>
</p>

<p>
  <a href="#architecture">Architecture</a>
  &nbsp;·&nbsp;
  <a href="#points-clés-de-conception">Points clés</a>
  &nbsp;·&nbsp;
  <a href="#installation">Installation</a>
  &nbsp;·&nbsp;
  <a href="#commandes-cli">CLI</a>
  &nbsp;·&nbsp;
  <a href="#documentation">Documentation</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 20">
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.x">
  <img src="https://img.shields.io/badge/Engine-0--Token%20Local%20Core-10b981?style=flat-square" alt="0-Token Local Core">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2EA44F?style=flat-square" alt="MIT License"></a>
</p>

</div>

---

## Pourquoi Project_Memory ?

Collaborer sur plusieurs sessions avec des agents IA (Antigravity, Claude Code, Cursor, Codex, ChatGPT…) pose quatre frictions récurrentes :

1. **Réexpliquer l'architecture** à chaque nouvelle conversation ;
2. **Gaspiller des milliers de tokens** en laissant le LLM réécrire intégralement un fichier Markdown qui enfle sans limite ;
3. **Lire des fichiers externes entiers (`read_file`)** lors du travail inter-projets ;
4. **Subir des conflits entre la mémoire globale du client (ex. ChatGPT)** et l'état réel du dépôt.

**Project_Memory reprend l'architecture « Noyau léger + Multi-coques » de [Project_Criterion](https://github.com/StarsofDeduce/Project_Criterion)** :

- **Noyau local 0-Token (`@project-memory/core`)** : arborescence compacte par empreinte, isolation `.git/info/exclude`, rendu sous budget strict, archivage à froid, porte `/memoff`, registre et découpage par sections exécutés localement en quelques millisecondes.
- **Couverture client en 3 niveaux** :
  - **Tier A — Hooks natifs** (Antigravity / Claude Code) : lecture/écriture transparente et interception `/memoff` sans fuite ;
  - **Tier B — MCP Stdio minimaliste** (Cursor / Codex / Windsurf / Cline / Claude Desktop) : zéro SDK externe, 4 méta-outils ;
  - **Tier C — Clients Web / sans MCP** (ChatGPT / Gemini Web / Claude Web) : instructions anti-conflit + passerelle `mem export` / `mem ingest`.

## Architecture

```mermaid
flowchart LR
    A["Coques Clients<br/>Hooks · MCP · Web CLI"] --> B["@project-memory/core<br/>Noyau local 0-Token"]
    B --> C["Budget 6 sections<br/>≤1200t + Archive"]
    B --> D["Porte /memoff<br/>Lecture muette · Écriture"]
    B --> E["Découpage inter-dépôts<br/>+ Enveloppe SSOT"]
```

---

## Points clés de conception

### 1. `MEMORY.md` à budget fixe en 6 sections (≤ 1 200 tokens par défaut)

Maintenu à la racine du dépôt et exclu via `.git/info/exclude` par défaut (**zéro pollution Git**, bascule possible via `mem git-mode tracked`). Les mises à jour sémantiques passent par un micro-patch JSON (~80 tokens), jamais par réécriture intégrale :

| Section | Plafond | Comportement |
| :--- | :---: | :--- |
| `Active Focus` | `≤180t` | Objectif, statut et blocages en remplacement direct |
| `Project Map` | `≤280t` | **Arbre compact local 0-Token** ignoré si l'empreinte n'a pas changé |
| `Decisions & Pitfalls` | `≤300t` | IDs courts (`D1/P1/C1`) dédupliqués, 12 entrées max avant archivage |
| `Next Steps` | `≤140t` | 6 prochaines étapes max, purgées automatiquement une fois terminées |
| `Rolling Sessions` | `≤180t` | **5 derniers résumés monolignes uniquement** ; le reste part dans `~/.project-memory/archives/` |
| `Linked Projects` | `≤120t` | Empreinte L0 + chemin absolu (~15 tokens/entrée) |

### 2. Mise à jour automatique en fin de session (`deterministic` / `hybrid` / `llm`)

- **Piste 1 (0-Token systématique)** : rafraîchit arborescence, branche Git, fichiers modifiés, résumé JSONL et registre local.
- **Piste 2 (configurable)** : `hybrid` (défaut, patch minimal sur modification de code avec garde anti-boucle), `llm` (distillation silencieuse en arrière-plan via Ollama ou modèle OpenAI-compatible économique), ou `deterministic` (100 % local).

### 3. `/memoff` : lecture silencieuse à 0 fuite, écriture conservée

Intercepté dans `PreInvocation` / `UserPromptSubmit` **avant** toute injection mémoire (0 token injecté) tout en continuant de mettre à jour `MEMORY.md` au hook `Stop` (reprise via `/memon`).

### 4. Routage intelligent hors projet & découpage inter-dépôts 0-Token

- Dépôt Git → `<repoRoot>/MEMORY.md` ; dossier autonome → `<cwd>/MEMORY.md` ; répertoire générique / chat Web → `~/.project-memory/general/MEMORY.md`.
- Le registre `~/.project-memory/registry.json` n'injecte **0 token** si aucun autre projet n'est cité, et ne découpe que **1 à 2 sections pertinentes** (≤ 350 tokens, **80 %+ d'économie**) lorsqu'un projet lié est mentionné.
- L'enveloppe `<project-memory authority="workspace-ssot" ...>` empêche tout conflit avec la mémoire globale de ChatGPT.

---

## Installation

> [!TIP]
> Guide complet de vérification, dépannage et désinstallation sans perte : [docs/INSTALL.md](./docs/INSTALL.md).

```bash
git clone https://github.com/StarsofDeduce/Project_Memory.git Project_Memory
cd Project_Memory
npm install && npm run build && npm test

# Installation idempotente sans écraser vos hooks existants (antigravity / claude-code / codex / all)
node packages/cli/dist/bin.js install all
```

---

## Commandes CLI

```bash
mem init
mem status
mem read
mem link ../Project_criterion
mem fetch-link Project_criterion --sections focus,decisions
mem git-mode tracked
mem config --distill deterministic
mem export --client chatgpt --clipboard
mem ingest --file ./patch.txt
```

---

## Documentation

- Architecture & passerelle `createCriterionMemoryBridge()` : [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)
- Installation, validation & désinstallation : [docs/INSTALL.md](./docs/INSTALL.md)
- Protocoles multi-clients & anti-conflit : [docs/CLIENT_PROTOCOLS.md](./docs/CLIENT_PROTOCOLS.md)
- Prompt standard d'adaptation à d'autres clients IA : [docs/AGENT_ADAPTATION_PROMPT.md](./docs/AGENT_ADAPTATION_PROMPT.md)
- Licence : [MIT License](./LICENSE)
