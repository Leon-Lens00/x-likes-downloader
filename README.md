# X Likes Downloader

Extensión Manifest V3 para Brave, Chrome y Edge que guarda imágenes, videos y GIF de X (Twitter) y los organiza en secciones dentro de Descargas. Incluye importación masiva del historial de Me gusta con cola persistente, panel lateral, biblioteca y respaldo.

**Versión:** 1.4.0 · **Tecnologías:** JavaScript sin compilar, IndexedDB, `chrome.downloads`, Native Messaging (C#) · **Tests:** 62 con `node:test`

| Biblioteca | Panel lateral |
|---|---|
| ![Biblioteca](docs/capturas/biblioteca.png) | ![Panel lateral](docs/capturas/panel-lateral.png) |

<sub>Capturas de la interfaz real sin contenido descargado.</sub>

## Contenido compatible

- Imágenes en calidad original.
- Videos usando el MP4 de mayor bitrate publicado por X.
- GIF animados de X convertidos automáticamente de MP4 a `.gif`.
- Botón **Guardar** en cada publicación para descargar imágenes, videos y GIF en una sección elegida.
- Botón **GIF** para convertir cada imagen, video o animación en un GIF separado y elegir su sección.
- El botón Me gusta de X vuelve a su funcionamiento normal y no inicia descargas.
- Selector amplio con búsqueda, creación y edición de secciones, miniatura reciente y contador de archivos.
- Publicaciones con varios archivos, citas, republicaciones y tarjetas.
- HLS (`.m3u8`) mediante el helper nativo opcional.
- Las publicaciones que solo contienen texto se ignoran.

## Organización

```text
Descargas/
└── X-Likes/
    ├── Anime/
    │   ├── Imagenes/
    │   ├── Video/
    │   └── GIF/
    ├── Referencias/
    │   ├── Imagenes/
    │   ├── Video/
    │   └── GIF/
    ├── Backup/
    └── Diagnostico/
```

El nombre predeterminado es `{id}-{index}` y acepta `{date}`, `{handle}`, `{author}`, `{id}`, `{type}` e `{index}`.

## Escala y recuperación

- Cola por registro almacenada en IndexedDB, preparada para historiales grandes.
- Máximo de dos descargas simultáneas y hasta tres reintentos.
- Recuperación después de reiniciar el navegador.
- Deduplicación global configurable entre publicaciones distintas.
- Migración automática desde versiones 1.0.x.
- Auditoría de archivos borrados y reparación de faltantes.
- Respaldo completo de configuración, cola, archivo y sesiones.
- Validación estricta y restauración transaccional de respaldos.
- Recuperación automática de descargas nativas interrumpidas.

## Importar Me gusta existentes

1. Abrí cualquier página de `x.com`.
2. Abrí el popup o panel lateral.
3. Pulsá **Importar historial**.

La importación mantiene una sesión y checkpoints persistentes. Puede pausarse, continuar después de una recarga, limitar la cantidad de publicaciones y detenerse en una fecha. También regula su velocidad, espera cuando no hay conexión y aplica pausas ante señales de límite de frecuencia.

Para colecciones muy grandes, mantené abierta la pestaña de X. El panel lateral muestra cola, filtros, búsqueda, ritmo reciente, estimación, errores y progreso.

## Helper nativo opcional

El helper incluido en `native-host/` usa yt-dlp para HLS y FFmpeg para generar GIF reales. La extensión mantiene un puerto nativo durante cada conversión para evitar que el service worker abandone una operación larga.

De forma predeterminada, los GIF animados se generan a 15 FPS, con un ancho máximo de 720 px y hasta 15 segundos. Las imágenes se convierten en GIF estáticos, una por archivo.

Requisitos:

- Windows, con `yt-dlp.exe` y `ffmpeg.exe` disponibles en `PATH` (el helper y su instalador son para Windows).
- El ID mostrado por Brave para la extensión cargada.

Instalación:

```powershell
cd native-host
.\install.ps1 -ExtensionId ID_DE_LA_EXTENSION
```

El instalador copia ambos ejecutables a un directorio privado del helper, registra sus SHA-256 y el host vuelve a verificar esos hashes antes de utilizarlos. No ejecuta una copia arbitraria encontrada posteriormente en `PATH`.

Después pulsá **Activar helper nativo** y **Probar helper**. El permiso `nativeMessaging` es opcional y solo se solicita al activarlo.

Para quitarlo:

```powershell
.\native-host\uninstall.ps1
```

## Privacidad y seguridad

- No se envían publicaciones, cookies ni credenciales a servidores propios.
- El almacenamiento interno queda restringido a contextos confiables de la extensión.
- Solo se aceptan medios HTTPS de `pbs.twimg.com` y `video.twimg.com`.
- El helper valida el host y restringe la salida a la carpeta Descargas.

## Instalación de la extensión

1. Abrí `brave://extensions`, `chrome://extensions` o `edge://extensions`.
2. Activá **Modo de desarrollador**.
3. Elegí **Cargar extensión sin empaquetar**.
4. Seleccioná esta carpeta.
5. Recargá las pestañas de X.

Para descargas sin diálogo, desactivá la opción del navegador que pregunta dónde guardar cada archivo.

## Verificación

```bash
npm test
```

No existe ni se necesita un paso de compilación para la extensión.

## Origen

Código reconstruido el 13/12/2026 a partir del historial de desarrollo con Codex, porque no se conservó la carpeta original. Los 62 tests pasan. El icono se redibujó con el mismo diseño y la versión de `package.json` se igualó a la del manifest.

## Licencia

[MIT](LICENSE).
