# Sacré Meme

Application multijoueur statique (GitHub Pages) synchronisée via Firebase Realtime Database.

1. Déposer les 47 photos dans `assets/photos/`, les 10 avatars (`01.webp` à `10.webp`/`09.jpg`/`08.jpeg`/etc.) dans `assets/avatars/`, `assets/title.webp` et les fichiers audio dans `assets/audio/`.
2. Générer la liste des photos : `node scripts/generate-manifest.mjs`.
3. Publier `database.rules.json` dans Firebase Realtime Database et activer l'authentification anonyme.
4. Pousser sur GitHub Pages (`sacreraymond.site`).