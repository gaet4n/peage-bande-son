# Bande-son du Péage

Petite appli web (PWA) qui joue la musique d'un livre, repère par repère.

- La musique reste sur le téléphone : elle est importée par l'utilisateur et gardée dans le navigateur (IndexedDB). Rien n'est envoyé.
- « Suivant » (ou « piste suivante » sur des écouteurs Bluetooth, ou sur l'écran verrouillé) passe au repère suivant, avec un fondu enchaîné.
- La lecture continue écran éteint (Media Session).
- `cues.json` est généré par le script du livre.
