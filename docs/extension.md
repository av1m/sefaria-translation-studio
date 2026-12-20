# Extension Chrome — aperçu des traductions dans Sefaria

Extension Manifest V3 (Chrome / Chromium / Edge) qui charge les fichiers de traduction produits par Sefaria Translation Studio et les affiche dans le lecteur de sefaria.org (et sefaria.org.il), sans rien écrire dans la bibliothèque Sefaria. Elle peut aussi lire automatiquement le dossier local du Studio (`data/versions`) via son serveur local, sans réimport manuel à chaque enregistrement, et demander au Studio local de générer et enregistrer une traduction pour un segment encore non traduit.

## Ce qu’elle fait

- Charge un ou plusieurs fichiers **Version JSON** (`data/versions/{IndexTitle}__{lang}.json` ou réponse de `GET /api/version-file`) et/ou des **exports CSV** de l’application.
- Se **synchronise automatiquement** avec le dossier local du Studio (`data/versions`, ou `STUDIO_VERSIONS_DIR`) via `GET /api/version-files` : un service worker récupère la liste et le contenu des fichiers JSON/CSV, puis les réconcilie dans `chrome.storage.local` (ajout, mise à jour, suppression) sans réimport manuel.
- Stocke les fichiers localement dans `chrome.storage.local` (l’extension a la permission `unlimitedStorage`).
- Sur une page du lecteur Sefaria, remplace le texte de la colonne **traduction** (`.contentSpan.translation`) par la traduction locale quand le Ref du segment existe dans un fichier actif, avec un badge `Studio FR` (ou la langue du fichier) et une infobulle avec le titre de version.
- Couvre aussi les **commentaires et autres sources** affichés dans les panneaux `with=Commentary` (par ex. `Bava_Metzia.79a.6?lang=bi&with=Commentary&lang2=en`, source `Rif Bava Metzia 49a:2`) : quand Sefaria masque la traduction d’un segment `.segment.heOnly` faute de version anglaise, l’extension affiche quand même la traduction locale dans ce panneau.
- Laisse le texte Sefaria d’origine pour les segments non traduits.
- Affiche un petit bouton **`+ Studio`** dans les segments qui n’ont ni traduction locale ni traduction Sefaria dans la langue cible : un clic demande au Studio local de générer et enregistrer un brouillon pour ce Ref, puis force une synchronisation du dossier pour l’afficher immédiatement.
- N’injecte **aucun panneau dans la page** : le badge `Studio …`, le texte traduit et le petit bouton de demande `+ Studio` sont les seuls ajouts au DOM Sefaria. Tous les contrôles (réglages, fichiers, synchronisation) passent par le popup natif de l’extension (icône dans la barre d’outils de Chrome).
- Le popup permet de choisir la **langue de traduction**, d’activer/désactiver globalement l’affichage, de piloter la synchronisation du dossier et de gérer les fichiers chargés (index, langue, version, nombre de segments, provenance).
- Se met à jour automatiquement quand les fichiers changent, sans recharger les onglets Sefaria ouverts.

## Installation

1. Ouvrir `chrome://extensions`.
2. Activer le **Mode développeur** (en haut à droite).
3. Cliquer sur **Charger l’extension non empaquetée** et choisir le dossier `extension/` de ce dépôt.
4. Épingler l’extension dans la barre d’outils si besoin.

Aucune étape de build n’est nécessaire : l’extension est en JavaScript/CSS/HTML simples.

## Utilisation

1. Ouvrir une page Sefaria, par exemple <https://www.sefaria.org/Bava_Metzia.79a?lang=bi>.
2. Dans le popup de l’extension (icône de la barre d’outils), ouvre **Fichiers chargés** pour choisir ou déposer un fichier sur le bouton d’import :
   - **Version JSON** avec `indexTitle`, `versionTitle`, `language`, `actualLanguage`, `versionSource`, `license`, `segments` ;
   - **export CSV** de Studio (`Index Title`, `Version Title`, `Language`, `Version Source`, puis lignes `Ref,texte`).
3. Dans **Langue de traduction**, choisis Français, Español, Deutsch, Italiano ou Português pour afficher les fichiers actifs de cette langue et l’utiliser pour `+ Studio`. Les segments non couverts gardent le texte Sefaria d’origine, même si un fichier local d’une autre langue les couvre. **Automatique**, le réglage par défaut, laisse l’extension choisir selon la préférence Sefaria et les fichiers disponibles. Le choix est enregistré dans le profil Chrome et s’applique aux onglets ouverts.

Des fichiers d’exemple sont fournis dans `samples/` :

- `samples/bava-metzia-79a-fr.json` : 6 segments de Bava Metzia 79a (dont un avec du HTML `<b>`) ;
- `samples/rashi-on-genesis-1-1-fr.json` : 3 commentaires de Rachi sur Genesis 1:1 (tableau de commentaires) ;
- `samples/rif-bava-metzia-49a-2-fr.json` : un commentaire du Rif (Bava Metzia 49a:2) pour la vue `with=Commentary` ;
- `samples/rashi-on-bava-metzia-79a-7-fr.json` : 3 commentaires de Rachi sur Bava Metzia 79a:7 (tableau) pour la vue `with=Commentary`.

### Synchronisation automatique du dossier Studio

1. Lance le Studio en local (`npm run dev`). Les traductions enregistrées sont écrites dans `data/versions/` (ou dans le dossier défini par `STUDIO_VERSIONS_DIR` dans `.env.local`).
2. Dans le popup de l’extension, ouvre **Synchronisation**, active **Synchronisation automatique** et vérifie l’adresse du Studio (par défaut `http://localhost:3000` ; ports personnalisés et `127.0.0.1` acceptés).
3. Les fichiers du dossier apparaissent avec le badge **Dossier Studio** et s’appliquent immédiatement sur les pages Sefaria ouvertes ; le popup affiche la dernière synchro, le dossier surveillé et les éventuelles erreurs.

Le serveur Studio expose `GET /api/version-files` :

```json
{
  "directory": "/chemin/absolu/data/versions",
  "files": [
    {
      "filename": "Bava Metzia__fr.json",
      "content": "{…}",
      "mtimeMs": 1760000000000,
      "size": 1234
    }
  ]
}
```

L’extension interroge cette route via `lib/folder-sync.js` :

- au démarrage de l’extension et toutes les 30 s environ via `chrome.alarms` tant que la synchronisation est activée ;
- à l’ouverture ou au retour sur une page Sefaria (et lors des navigations SPA), via un message au service worker ;
- à l’ouverture du popup ;
- manuellement avec le bouton **Synchroniser**.

Règles de réconciliation :

- le dossier est la source de vérité pour les fichiers marqués `source: "folder"` : un fichier modifié est mis à jour en place (même identifiant, activation conservée), un fichier supprimé ou renommé est retiré du stockage local ;
- les fichiers chargés manuellement (`source: "manual"`) ne sont jamais supprimés par la synchronisation ; si le dossier fournit le même index + langue + titre de version, la version du dossier prend le relais ;
- un fichier du dossier en cours d’écriture ou illisible est signalé (« ignoré ») et sa copie précédemment synchronisée est conservée jusqu’à ce qu’il redevienne valide ;
- si le Studio est injoignable, les fichiers déjà synchronisés restent affichés et l’erreur apparaît dans le popup ;
- pour désactiver un fichier du dossier, décoche son interrupteur ; le bouton × n’est proposé que pour les fichiers ajoutés manuellement (un fichier du dossier réapparaîtrait à la synchro suivante).

L’extension n’accepte que les adresses locales (`http://localhost:…`, `http://127.0.0.1:…`, `http://[::1]:…`) et ne lit que les fichiers `.json` et `.csv` à la racine de `data/versions/` (hors fichiers cachés). On peut aussi déposer directement un fichier JSON ou CSV dans ce dossier : il sera pris à la synchro suivante.

### Demande de traduction depuis Sefaria (`+ Studio`)

Sur un segment `.segment[data-ref]` sans correspondance locale dans la langue d’affichage retenue et sans traduction Sefaria dans la langue cible, le contenu du segment reçoit un petit bouton `+ Studio` (dans `.segmentText`, ou à défaut `.segment`). Il est masqué sur les panneaux hébreu seul (`.readerPanel.hebrew` sans `.bilingual`, par ex. `?lang=he` ou `with=Commentary&lang2=he`) et quand l’extension est désactivée. Dans un panneau de commentaires anglais, un segment `.segment.heOnly` non traduit reçoit bien le bouton puisque son `.segmentText` est visible.

Quand une langue est choisie dans le popup, `+ Studio` la demande même si aucun fichier local ne la contient encore. En mode **Automatique**, la demande cible la langue préférée de Sefaria (cookie `translation_language_preference` ou réglage) si elle est prise en charge (`fr`, `es`, `de`, `it`, `pt`), sinon la langue d’affichage retenue pour la page si elle est prise en charge, sinon le français.

Cycle de vie du bouton :

| État | Affichage | Comportement |
|---|---|---|
| `idle` | `+ Studio` | Clic : envoie la demande au service worker ; les clics suivants sont ignorés. |
| `pending` | `…` (désactivé, `aria-busy="true"`) | Attend la réponse du Studio (délai max 180 s) ; les clics en double sont ignorés. |
| `success` | `✓` (désactivé) | Le Studio a enregistré le brouillon ; l’extension envoie `sts:sync-now` et relance un scan pour afficher la traduction locale. |
| `error` | `↻ Studio` | L’infobulle contient l’erreur renvoyée par le Studio ; un clic relance la demande. |

Le service worker (`background.js`, message `sts:translate-request`) appelle `POST /api/translate-request` sur le Studio local avec `{ "ref": "…", "targetLanguage": "fr" }` (même validation d’adresse locale que la synchro). Côté Studio, la route vérifie d’abord si le segment existe déjà dans le fichier de version local, puis résout la configuration LLM, récupère la source et l’aide Sefaria (l’aide anglaise sert de source avec l’original hébreu en contexte si elle existe, sinon la source hébraïque), ajoute le segment précédent et le glossaire français, génère un brouillon et l’enregistre dans le fichier local. L’extension n’envoie **aucune configuration LLM** : pour que les demandes aboutissent, le Studio doit avoir un fournisseur/modèle/clé utilisables dans `.env.local` (`LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`). En cas de Studio injoignable, de clé absente ou d’échec de génération, le bouton passe en état d’erreur et permet de réessayer ; le texte Sefaria n’est jamais modifié par le bouton.

Un clic réussi force la synchronisation du dossier même si la synchronisation automatique est désactivée, afin que le brouillon enregistré par le Studio apparaisse tout de suite.

### Comportement selon la vue Sefaria

| Vue | Comportement |
|---|---|
| `?lang=bi` (bilingue) | La colonne traduction affiche la traduction locale à la place de la version anglaise (ou autre) de Sefaria. |
| `?lang=en` | La traduction locale remplace le texte affiché. |
| `?lang=he` | La colonne traduction est masquée par Sefaria : aucune injection ni bouton de demande. |
| `with=Commentary&lang2=en` (panneau commentaires/sources) | Les segments des commentaires et sources sont traduits comme le texte de base. Ceux sans traduction Sefaria (`.segment.heOnly`) voient leur emplacement de traduction masqué par Sefaria ; l’extension le rend visible dès qu’une traduction locale existe, et affiche sinon le bouton `+ Studio`. Un panneau `.readerPanel.hebrew` (`lang2=he`, ou `?lang=he`) reste laissé intact. |

En mode **Automatique**, la langue affichée suit la préférence de Sefaria (cookie `translation_language_preference`) si un fichier actif de cette langue couvre la page ; sinon l’extension choisit la langue qui couvre le plus de segments de la page (texte de base et panneaux de commentaires confondus).

## Correspondance Ref ↔ segments

- Clé exacte : `"Bava Metzia 79a:1"` → segment `Bava Metzia 79a:1`.
- Tableau sous une section : `"Bava Metzia 79a": ["…", "…"]` → segments `Bava Metzia 79a:1`, `:2`, … ; `"Rashi on Genesis 1:1": ["A", "B", "C"]` → `Rashi on Genesis 1:1:1`, `:2`, `:3`.
- Tableau à un élément : `"Bava Metzia 79a:1": ["…"]` → ce segment.
- Export CSV d’un segment isolé : la ligne `Genesis 1:1:1,texte` est aussi reconnue pour le segment `Genesis 1:1` (l’export Studio suffixe les tableaux par `:1`).
- Les clés sont normalisées (espaces multiples, `_` → espace, zéros de tête dans les index de segment : `Rif Bava Metzia 49a:02` → `:2`, `Rashi on Bava Metzia 79a:7:01` → `:7:1`). Le panneau `with=Commentary` de Sefaria émet en effet des `data-ref` de segment complétés par des zéros, alors que le Ref canonique et les clés Studio ne le sont pas.

Le HTML des traductions est assaini avant insertion : seuls `b`, `strong`, `i`, `em`, `u`, `sup`, `sub`, `br`, `a` (liens http(s), mailto ou chemins internes) et `span` sont conservés, sans attributs autres que `href` pour les liens ; `script`, `style`, `iframe`, etc. sont supprimés.

## Limites connues

- Chaque onglet ne lit que les fichiers indexés qui peuvent couvrir les références présentes dans la page et ses panneaux de commentaires, y compris les commentaires imbriqués. Les index des fichiers conservés sont réutilisés tant que leur contenu ne change pas. Les anciens fichiers du dossier sont indexés à la prochaine synchronisation ; pour indexer un ancien fichier ajouté manuellement, réimporte-le.

- C’est un **aperçu local** : rien n’est envoyé à Sefaria ni publié. L’en-tête de version de Sefaria continue d’indiquer la version officielle ; le badge `Studio FR` signale la traduction locale.
- L’extension s’appuie sur le DOM actuel du lecteur Sefaria (`.segment[data-ref]`, `.segmentText`, `.contentSpan.translation`, `.segment.heOnly`, `.readerPanel.hebrew`, `.readerPanel.bilingual`). Si Sefaria modifie ces classes, il faudra adapter `content.js` / `content.css`.
- Les panneaux de commentaires/sources sont couverts tant que leurs segments sont rendus en `.segment[data-ref]` (c’est le cas de `with=Commentary`). Les interfaces ou feuilles (sheets) sans segments `.segment[data-ref]` ne sont pas traduites.
- La synchronisation automatique et le bouton `+ Studio` supposent que le serveur Studio local tourne (`npm run dev`) : l’extension ne lit pas le disque directement. Le dossier surveillé est celui du Studio (`data/versions` ou `STUDIO_VERSIONS_DIR`) ; les sous-dossiers ne sont pas parcourus.
- Le bouton `+ Studio` ne demande qu’un seul segment à la fois (délai max 180 s) et n’envoie aucune configuration LLM : le Studio doit avoir une configuration de repli dans `.env.local` (`LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`). Pour traduire un chapitre ou un livre entier, utiliser les modes Chapter/Book du Studio (traduction par lot avec repli séquentiel).
- Le rafraîchissement périodique dépend de `chrome.alarms` (environ 30 s, potentiellement différé par Chrome) ; l’ouverture d’une page Sefaria, le retour sur l’onglet, l’ouverture du popup et le bouton **Synchroniser** déclenchent une synchro immédiate.
- Les fichiers sont stockés dans le profil Chrome de l’utilisateur ; les supprimer du popup les retire du stockage local (les fichiers synchronisés depuis le Studio sont retirés quand ils quittent le dossier).

## Développement et tests

```bash
npm test
```

Les tests unitaires de `lib/matching.js`, `lib/storage.js` et `lib/folder-sync.js` (parsing JSON/CSV, correspondance des Refs, choix de langue, réconciliation des fichiers synchronisés, parsing de la liste du Studio, URL de demande et normalisation/résolution de la langue cible, exemples) sont dans `extension/tests/` et sont exécutés par Vitest avec le reste de la suite.

Un script de test de bout en bout avec Playwright (Chrome + extension chargée + vraie page Sefaria) est fourni :

```bash
# Playwright doit être installé et disponible (ou pointer vers son module via PLAYWRIGHT_MODULE)
node e2e/extension.e2e.mjs
```

Il vérifie le chargement JSON et CSV, l’injection dans les vues `bi`/`en`/`he`, la navigation entre pages, la correspondance des commentaires Rachi, la vue `with=Commentary` (références complétées par des zéros, traduction forcée visible puis restaurée), les bascules d’activation et la restauration du texte Sefaria. Il démarre aussi un faux serveur Studio local (`GET /api/version-files` et `POST /api/translate-request`) pour valider la synchronisation du dossier (activation dans le popup, application automatique sans chargement manuel, mise à jour du contenu, suppression d’un fichier du dossier, conservation des fichiers en cas d’échec et affichage de l’erreur) et le cycle complet du bouton `+ Studio` : apparition/absence selon les traductions locales et la langue Sefaria, absence sur les panneaux hébreu seul, états `idle` → `pending` → `success`, prévention des clics en double, erreur + nouvel essai, normalisation des refs complétées par des zéros, et synchronisation forcée après succès même quand la synchronisation automatique est désactivée.

Le test vérifie aussi qu’un choix explicite de langue persiste à la réouverture du popup, prend le pas sur la préférence Sefaria, limite les traductions locales à cette langue et est transmis au Studio par `+ Studio`.

### Fichiers

| Fichier | Rôle |
|---|---|
| `manifest.json` | Manifest MV3 : permissions `storage`, `unlimitedStorage`, `alarms`, content scripts sur sefaria.org/.org.il, popup, service worker, accès `http://localhost/*` et `http://127.0.0.1/*`. |
| `content.js` | Injection dans les segments, assainissement HTML, bouton de demande `+ Studio` et ses états, MutationObserver + surveillance d’URL pour les navigations SPA, ping de synchro au service worker. Aucun panneau en page. |
| `content.css` | Style du badge `Studio …`, de la traduction injectée et du bouton `+ Studio` (états repos/en cours/succès/erreur). |
| `popup.html` / `popup.css` / `popup.js` | Gestionnaire : activation globale, choix de la langue de traduction, synchronisation du dossier Studio (URL, statut, bouton), chargement manuel, activation/suppression des fichiers. |
| `lib/matching.js` | Code pur partagé : parsing Version JSON / CSV, assainissement des hrefs, correspondance Ref→texte, analyse d’une page, hash de contenu. |
| `lib/storage.js` | Persistance `chrome.storage.local` (index, fichiers, réglages, config/statut de synchro) et réconciliation `applyFolderSync`. |
| `lib/folder-sync.js` | Code pur de synchro et de demande : normalisation de l’URL du Studio, validation des adresses locales, URL `POST /api/translate-request`, normalisation/résolution de la langue cible, parsing de `GET /api/version-files`. |
| `background.js` | Service worker : fetch de `GET /api/version-files`, alarme périodique `chrome.alarms`, proxy `sts:translate-request` vers le Studio local (délai 180 s), mise à jour de `chrome.storage.local` (déclenche la mise à jour des onglets Sefaria). |
| `samples/` | Fichiers de démonstration. |
| `tests/` | Tests unitaires Vitest (matching, storage, folder-sync, langue/URL de demande). |
| `e2e/` | Script Playwright de bout en bout (inclut un serveur Studio local simulé avec `/api/version-files` et `/api/translate-request`). |

## Pourquoi une surcouche DOM plutôt qu’une interception des requêtes Sefaria ?

Le lecteur Sefaria ne propose pas de mécanisme officiel pour ajouter une Version locale. Deux approches étaient possibles : intercepter les réponses `/api/v3/texts/...` dans le monde principal de la page pour injecter une version virtuelle, ou remplacer le contenu de la colonne traduction après rendu. La surcouche DOM a été retenue pour sa simplicité et sa robustesse (fonctionne quels que soient les chemins de fetch/cache de Sefaria, y compris les textes pré-rendus côté serveur), au prix d’une réapplication via `MutationObserver` quand React re-rend le texte. Voir [ADR 0005 — Chrome extension previews local Versions as a DOM overlay](adr/0005-extension-dom-overlay.md) et les recherches dans [Sefaria reader internals](research/sefaria-extension-internals.md) et [extension data contract](research/extension-data-contract.md).

La synchronisation par API locale est documentée dans [ADR 0006 — folder sync via the local Studio API](adr/0006-extension-folder-sync-via-studio-api.md), le bouton de demande de traduction dans [ADR 0008 — translate-request button](adr/0008-extension-translate-request-button.md), et la traduction par lot (chapitre/livre, repli séquentiel) dans [ADR 0007 — batch translation with sequential fallback](adr/0007-batch-translation-with-sequential-fallback.md).

---

Index de la documentation : [docs/README.md](README.md).
