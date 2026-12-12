# Crear e instalar el APK de Sound Factory desde GitHub (con actualizaciones sin desinstalar)

Este proyecto ya incluye todo lo necesario (`capacitor.config.json`, `scripts/configure-android.mjs` y `.github/workflows/build-apk.yml`) para que GitHub genere automáticamente tu archivo **`SoundFactory.apk`** con el icono y nombre de **Sound Factory**.

## 1. Subir los archivos a GitHub y generar tu primera APK
1. Crea un repositorio nuevo en GitHub (puede ser **Privado** o Público).
2. Sube todos los archivos de este proyecto (incluyendo las carpetas ocultas `.github/workflows/` y `scripts/`, `public/`, `src/`, etc.).
3. En GitHub, entra en la pestaña **Actions** y abre el flujo **Crear APK Android (Sound Factory)** (se inicia solo al subir código, o puedes pulsar **Run workflow**).
4. Cuando termine (unos 3–4 minutos), descarga **`SoundFactory-APK-v1.0.1`** desde *Artifacts* (o desde *Releases* en tu repositorio) e instálalo en tu móvil Android.

---

## 2. Paso único para que futuras APK actualicen encima sin desinstalar
Android solo permite actualizar una APK encima de otra (conservando tus bancos SoundFont guardados) si **todas las versiones futuras usan exactamente la misma firma digital** y un número de versión mayor (el workflow ya sube automáticamente `versionCode` en cada compilación).

Después de la primera compilación:
1. Descarga el artifact llamado **`IMPORTANTE-Guardar-en-Secrets-para-actualizar-sin-desinstalar`**.
2. En tu repositorio de GitHub ve a **Settings → Secrets and variables → Actions → New repository secret** y añade estos secrets:
   - **`ANDROID_KEYSTORE_BASE64`**: pega todo el contenido de `KEYSTORE_BASE64.txt`.
   - **`ANDROID_KEYSTORE_PASSWORD`**: pega el texto de `KEYSTORE_PASSWORD.txt`.
   - **`ANDROID_KEY_ALIAS`**: escribe `soundfactory`.
   - **`ANDROID_KEY_PASSWORD`**: pega el mismo texto de `KEYSTORE_PASSWORD.txt`.

¡Listo! A partir de ese momento, cada vez que hagas cambios en el código y los subas a GitHub:
- GitHub compilará automáticamente **`SoundFactory-v1.0.2.apk`**, **`v1.0.3.apk`**, etc.
- Al abrir la nueva APK en tu Android, el sistema mostrará **"¿Quieres actualizar esta aplicación?"** y conservará todos tus SoundFonts y ajustes sin tener que desinstalar ni reinstalar desde cero.
