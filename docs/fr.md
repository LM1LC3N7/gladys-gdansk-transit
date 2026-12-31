# Gdańsk Transit

Les **prochains passages de bus et de tramways** en temps réel près de chez
vous à Gdańsk (Pologne), et les messages du réseau, dans Gladys.

Intégration non officielle : elle n’est ni affiliée ni approuvée par la Ville
de Gdańsk, le Zarząd Transportu Miejskiego w Gdańsku (ZTM) ou Gdańskie Autobusy
i Tramwaje (GAiT). Elle ne porte aucun logo, et ses noms n’utilisent pas ces
marques (les appareils commencent par **Gdańsk –**).

Elle a été testée sur les données ouvertes réelles, jamais dans une vraie maison :
dites-nous sur le forum Gladys comment elle se comporte chez vous.

## Démarrer en 3 étapes

Aucune connaissance technique n’est nécessaire, ni aucun compte : il n’y a
**rien à créer, aucune clé**.

1. **Vérifiez l’adresse de votre maison dans Gladys** : _Paramètres →
   Maisons_. La maison doit avoir une position sur la carte. L’intégration
   s’en sert pour trouver les arrêts près de chez vous. La position reste dans
   votre Gladys.
2. **Installez l’intégration** depuis le catalogue des intégrations, et
   acceptez l’accès à la position de la maison. Ouvrez sa page de configuration
   et cliquez sur **Enregistrer**, sans rien remplir.
3. Ouvrez l’onglet **Découverte** de l’intégration. Les 3 arrêts les plus
   proches de chez vous y sont proposés, avec leur nom, le numéro du poteau et
   la direction de leurs lignes, ex. « Gdańsk – Brama Wyżynna 01 (8 → …) ».
   Cliquez sur **Ajouter** sur chacun de ceux que vous voulez.

C’est tout. Vous avez maintenant les **prochains passages** à chaque arrêt.

Le message en haut de la page de configuration indique quoi faire ensuite.
Par exemple : « Prêt : 3 arrêts et les messages du réseau à ajouter. Ouvrez l’onglet Découverte… ».

Les noms d’appareils commencent par **Gdańsk –** : ils sont faciles à trouver
dans la liste des appareils de Gladys. Vous pouvez les renommer librement dans
Gladys.

### Afficher les passages sur le tableau de bord

1. Ouvrez le tableau de bord, puis cliquez sur **Modifier**.
2. Ajoutez un widget et choisissez **Passages à Gdańsk**.
3. Choisissez l’arrêt, puis enregistrez.

Les passages suivis en temps réel sont en vert. Les horaires théoriques
portent un **~** et sont en gris : « ~12 min » veut dire « prévu dans 12
minutes ».

## D’où viennent les passages

- **Le tableau de chaque arrêt** : les données ouvertes de Gdańsk donnent, pour
  chaque arrêt, les courses des prochaines minutes avec leur ligne, leur
  direction, leur heure prévue et, pour un véhicule en route, son heure réelle.
  Il est lu une fois par minute par défaut pour chacun de vos arrêts ;
  l’intervalle le plus court possible est de 30 secondes.
- **Les 30 prochaines minutes seulement** : la source ne regarde pas plus loin.
  « Aucun passage dans les 30 min » ne veut pas dire que le service est fini.
- **Un horaire théorique (~)** : le véhicule n’est pas parti, ne transmet pas sa
  position, ou la source donne un retard impossible à croire (plus de deux
  heures). L’heure est alors celle des horaires.
- **Un « ~ » peut cacher un grand retard** : la source garde l’heure prévue d’une
  course en retard tant qu’elle n’a pas d’estimation. Un jour de forts retards,
  « ~0 min » est ainsi devenu « 43 min » : l’heure réelle n’est arrivée que
  tard. Ne partez pas pour un « ~ » sans marge, et voyez **Scènes** plus bas.
- **Les bus et tramways qui terminent leur course à l’arrêt** ne sont pas
  affichés : on ne peut pas y monter.
- **Directions affichées dans l’onglet Découverte** : Transitous, un service
  communautaire gratuit, interrogé environ une fois par jour et par arrêt (un
  redémarrage de l’intégration interroge de nouveau).

Quand un serveur est surchargé (HTTP 429, 5xx), ne publie plus les données (HTTP
404, 410) ou ne répond pas, l’intégration le laisse tranquille une minute, puis
2, 4… jusqu’à 6 heures, ou plus longtemps s’il le demande (`Retry-After`,
plafonné à 6 heures). Cette pause survit à un redémarrage de l’intégration. Une
lecture en échec ne change rien sur les appareils ; après environ 3 minutes
d’échecs (au moins 3 lectures en échec d’affilée), ils affichent 999, une ligne
vide et la raison dans le résumé, et la ligne d’état de l’intégration la dit
aussi, jusqu’à la prochaine bonne lecture. Si la raison change, le texte change
aussi. Un tableau que la source n’a pas mis à jour depuis plus de 10 minutes est
traité de la même façon.

**Un arrêt non desservi aujourd’hui** (une ligne qui ne roule que les jours
d’école, par exemple) garde son dernier tableau, vieux de plusieurs heures.
L’intégration ne peut pas le distinguer d’une source arrêtée : elle affiche
« Rien d’annoncé… », avec la date du dernier tableau, « l’arrêt n’est pas
desservi en ce moment, ou la source est arrêtée », et 999.

## Les messages du réseau

L’appareil **Gdańsk – Messages du réseau** dit si la régulation du trafic a un
message en vigueur pour les **tramways**, et pour les **bus et autres lignes** :

- **état** : « Aucun message », « Message », ou « Inconnu » quand la source ne
  répond pas, ou quand un message a une forme inattendue (une date ou une ligne
  illisible) : son texte est alors affiché quand même ;
- **message** : le texte, vide sans message. Il commence par les lignes
  concernées, et il est **écrit en polonais**.

La source ne dit pas si un message est grave : l’intégration ne le devine pas.
Un message qui ne nomme aucune ligne compte pour les deux. Pour vous passer de
cet appareil, désactivez **Surveiller les messages du réseau** dans la
configuration.

Aucun message n’était en vigueur pendant l’écriture de l’intégration :
l’affichage d’un vrai message n’a pas pu être vérifié.

## Surveiller d’autres arrêts (travail, école…)

Pour un arrêt loin de chez vous :

1. En bas de la page de configuration, cliquez sur **Chercher un arrêt**.
   Tapez le nom de l’arrêt, ex. « Dworzec Główny » ou « brama wyzynna » (les
   lettres polonaises sont facultatives).
2. La réponse liste les arrêts avec leur code et la direction de leurs lignes.
3. Copiez le code (`2101`) dans **Arrêts**, enregistrez, puis ajoutez l’arrêt
   dans l’onglet **Découverte**.

Les poteaux d’un même lieu partagent son nom, pas leur numéro (« Brama Wyżynna
01 », « Brama Wyżynna 02 »…) : ce sont ses directions et ses quais. Choisissez
celui où vous montez.

### Aller plus loin

Le champ **Arrêts** accepte plusieurs codes séparés par des virgules, un filtre
de lignes après `@` et un nom après `:`.

| Saisie                    | Signification                            |
| ------------------------- | ---------------------------------------- |
| `1016`                    | toutes les lignes passant à l’arrêt 1016 |
| `1016@111`                | la ligne 111 seulement                   |
| `1016@111\|154`           | les lignes 111 et 154                    |
| `1016@111:Bus du travail` | ligne 111, affichée « Bus du travail »   |
| `2101, 1016`              | deux arrêts                              |

Les lignes sont nommées par leur numéro, comme sur les panneaux : `8`, `111`,
`N1`, `M32`.

## Ce que contient chaque appareil d’arrêt

- **Prochain passage**, **Passage 2**… : les minutes d’attente. 999 veut dire
  aucun passage dans les 30 prochaines minutes, ou pas de données pour le
  moment (le résumé dit lequel).
- **Ligne du prochain passage**… : la ligne (« 8 », « 111 »).
- **Prochains passages** : un résumé, ex. `8 3 min · 9 ~11 min`.

Sur l’appareil, seul le résumé porte le **~** : les minutes seules ne disent pas
si l’heure est suivie ou seulement prévue.

## Scènes

**Déclencheur – Passage imminent** : un passage descend sous 1, 2, 3, 5, 10 ou
15 minutes. Exemple : « quand le 8 est à 5 minutes, allumer l’entrée ».

- **Passages pris en compte** : « Suivis en direct seulement », le réglage de
  départ, ne lance la scène que pour un véhicule suivi. « Aussi les passages
  prévus, non suivis » compte aussi les heures marquées **~** : la scène peut
  alors partir pour un bus qui passera 45 minutes plus tard, ou davantage.
  Une course déjà vue en direct ne compte plus que par son heure suivie.
- Une course ne lance qu’une fois la scène pour un même nombre de minutes, même
  si son heure oscille, ou si elle est d’abord prévue puis suivie (un redémarrage
  de l’intégration l’oublie).
- La scène reçoit l’arrêt, la ligne, les minutes, **Suivi en direct** (oui/non)
  et **Suivi ou prévu** (en toutes lettres).

**Action – Lire les prochains passages** : ex. un message chaque matin « Votre
8 passe dans {{minutes}} minutes ({{timing}}) ». Elle donne aussi le premier
passage quand il est seulement prévu : **Suivi en direct** et **Suivi ou prévu**
le disent, **Suivant suivi en direct** le dit pour le suivant.

**Déclencheur – Message du réseau** : un nouveau message est publié pour les
tramways ou les bus, ou il n’y en a plus. Exemple : « quand un nouveau message
est publié pour les tramways, me l’envoyer ».

**Action – Lire les messages du réseau** : les messages en vigueur, maintenant.

## Dépannage

| Message ou symptôme                                    | Que faire                                                                                                                                  |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| « indiquez l’adresse de votre maison »                 | _Paramètres → Maisons_ : placez la maison sur la carte, puis enregistrez de nouveau la configuration de l’intégration.                     |
| « Gladys n’a pas partagé la position de votre maison » | Réinstallez l’intégration en acceptant l’accès à la position, ou tapez des codes d’arrêt.                                                  |
| Rien dans l’onglet Découverte                          | Lisez le message de la page de configuration : il dit ce qui manque.                                                                       |
| « L’arrêt … n’est pas dans la liste des arrêts »       | Vérifiez le code avec **Chercher un arrêt**. Un tout nouvel arrêt arrive avec la version suivante de l’intégration.                        |
| « Rien d’annoncé à l’arrêt … »                         | L’arrêt n’a aucune course aujourd’hui, ou la source est arrêtée : comparez avec un autre arrêt.                                            |
| « n’ont pas de tableau des passages pour l’arrêt … »   | La source ne connaît pas cet arrêt : choisissez le poteau voisin.                                                                          |
| « ont mal répondu ces derniers temps »                 | Rien à faire : l’intégration réessaie seule, de moins en moins souvent (jusqu’à 6 heures entre deux essais) ; les appareils affichent 999. |
| Un arrêt reste à 999                                   | Aucun passage dans les 30 prochaines minutes, ou un filtre de lignes qui ne correspond à aucune ligne de l’arrêt.                          |
| Tous les passages portent un ~                         | Les véhicules de cet arrêt ne transmettent pas encore leur position : les heures sont celles des horaires, un retard ne s’y voit pas.      |
| La scène « Passage imminent » ne part pas              | Le véhicule n’était pas suivi en direct (**~**) : voyez **Passages pris en compte**.                                                       |

## Vie privée, données et licences

- La position de la maison ne sert qu’à chercher les arrêts proches, dans la
  liste d’arrêts livrée avec l’intégration : la position elle-même n’est envoyée nulle
  part.
- Données : **Source : Zarząd Transportu Miejskiego w Gdańsku**
  (<http://www.ztm.gda.pl/otwarty_ztm>) — la liste des arrêts (mise à jour avec
  les versions de l’intégration), les passages et les messages (lus en
  fonctionnement), issus des
  [données ouvertes de Gdańsk](https://ckan.multimediagdansk.pl/dataset/tristar),
  CC BY. La ligne d’état et les widgets donnent la date de **production** des
  données et celle de leur **relevé** ; la ligne d’état les met à jour une fois
  par heure. Les attentes sont calculées par l’intégration à partir des heures
  de la source. Les données sont fournies « telles quelles », sans garantie.
- Pour lire les passages, l’intégration envoie les numéros de vos arrêts au
  serveur des données ouvertes de Gdańsk, et ceux des arrêts qu’elle suggère à
  Transitous.
- ZTM et GAiT et leurs logos sont ou peuvent être des noms et des marques de
  leurs propriétaires ; cette intégration est non officielle, ni affiliée ni
  approuvée par eux, et n’utilise aucun logo.
- Directions et descriptions des arrêts : [Transitous](https://transitous.org/sources/),
  un service communautaire gratuit, à partir des mêmes données.
- Code de l’intégration : licence Apache 2.0.
