# Bande-son du Péage

Petite appli web (PWA) qui joue la musique d'un livre, repère par repère.

- Chaque ambiance joue des vidéos YouTube (lecteur intégré, affiché petit pour une basse qualité) ou des fichiers audio importés (gardés dans le navigateur, IndexedDB, rien n'est envoyé).
- « Suivant » (ou « piste suivante » sur des écouteurs Bluetooth, ou sur l'écran verrouillé) passe au repère suivant, avec un fondu.
- Chaque vidéo reprend là où elle s'était arrêtée.
- L'onglet « Histoire » permet d'aller directement à un chapitre ou à un repère.
- `cues.json` est généré par le script du livre.
