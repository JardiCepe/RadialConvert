# RadialConvert V2

> **Estado del proyecto:** 🚧 **En progreso (Work in Progress)** — Migración activa a Linux (Wayland / Hyprland) y rediseño visual **Arctic Glass** actualmente en fase de pruebas y refinamiento.

[![Estado](https://img.shields.io/badge/Estado-En%20progreso-f59e0b?style=flat-square)](#estado-del-proyecto)
[![Tauri](https://img.shields.io/badge/Tauri-v2-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app/)
[![React](https://img.shields.io/badge/React-19%20%2B%20TypeScript-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![Rust](https://img.shields.io/badge/Rust-Backend-CE422B?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Plataformas](https://img.shields.io/badge/Plataformas-Linux%20%7C%20Windows-38BDF8?style=flat-square)](#arquitectura-y-soporte-por-plataforma)

**RadialConvert V2** es una utilidad de escritorio ligera para convertir, comprimir, extraer y recortar archivos directamente desde un menú radial flotante que aparece bajo el cursor al arrastrar archivos mientras mantienes presionada la tecla `Shift`.

---

## Estado del proyecto

Este repositorio contiene la evolución de **RadialConvert** (originalmente desarrollado en Windows/WPF en la v1) hacia una aplicación multiplataforma basada en **Tauri v2 + React + Rust + Python**:

- ✅ **Implementado y compilado:** Detección global de arrastre en Linux (`evdev`), posicionamiento y blur nativo en Hyprland, interfaz **Arctic Glass**, procesamiento nativo de imágenes en Rust y pipeline multimedia/documentos en Python.
- 🧪 **En curso:** Pruebas en vivo sobre sesiones de escritorio Hyprland/Wayland, ajustes finos de interacción drag-and-drop y empaquetado final (AppImage / paquetes nativos).

---

## Características principales

- **Menú radial contextual:** Detecta automáticamente el tipo y cantidad de archivos arrastrados (individual o por lotes) y adapta las opciones de la rueda.
- **Estética Arctic Glass:** Ventana circular traslúcida (`280×280`) con blur nativo del compositor en Hyprland, bordes especulares, iconos consistentes (`lucide-react`), arco direccional que sigue al cursor y transiciones con `framer-motion`.
- **Editor de recorte interactivo (`CropModal`):** Proporciones predefinidas (`Libre`, `1:1`, `16:9`, `4:3`, `9:16`, `4:5`, `3:4`), inversión horizontal/vertical, zoom/paneo con rueda y `Espacio`, lectura en vivo de píxeles, modo **HD Estándar** (escalado `Lanczos3`) o **Píxeles 1:1**.
- **Procesamiento híbrido rápido:** Operaciones de imagen ejecutadas directamente en Rust (`image` crate) y tareas de documentos/audio/video delegadas a `python/processor.py` y `ffmpeg`.

### Conversiones soportadas

| Tipo de archivo | Individual | Lote (múltiples archivos) | Motor |
|---|---|---|---|
| **Imágenes** (`.png`, `.jpg`, `.webp`, etc.) | `WEBP`, `PNG`, `JPG`, `A PDF`, `COMPRIMIR`, `RECORTAR` | `UNIR A PDF`, `LOTE JPG`, `LOTE PNG`, `COMPRIMIR` | Rust (`image`) / Python (`Pillow`) |
| **PDF** (`.pdf`) | `A DOCX`, `A PNG`, `EXTRAER` (imágenes), `A TXT`, `COMPRIMIR` | — | Python (`PyMuPDF`, `pdf2docx`) |
| **Word** (`.docx`, `.doc`) | `A PDF`, `A TXT`, `COMPRIMIR` | — | Python (`python-docx`/XML, `Pillow`, `LibreOffice`) |
| **Video** (`.mp4`, `.mov`, `.mkv`, `.avi`, `.webm`, `.m4v`) | `A GIF`, `A MP3`, `COMPRIMIR`, `A MP4` | `LOTE MP4`, `A MP3`, `COMPRIMIR` | `ffmpeg` |
| **Audio** (`.mp3`, `.wav`, `.m4a`, `.aac`, `.ogg`, `.flac`, `.wma`) | `A MP3`, `A WAV`, `A M4A`, `COMPRIMIR` | `LOTE MP3`, `LOTE WAV`, `COMPRIMIR` | `ffmpeg` |

---

## Arquitectura y soporte por plataforma

| Capa | Linux (Wayland / Hyprland & X11) | Windows |
|---|---|---|
| **Hook global (`Shift + Drag`)** | `evdev` (`/dev/input/event*` vía `libc::poll`) | Hook Win32 `WH_MOUSE_LL` (`SetWindowsHookExW`) |
| **Posicionamiento y overlay** | Socket UNIX IPC de Hyprland (API Lua 0.57+ y `hyprlang` clásico) con blur/rounding nativo, o fallback `xdotool` en X11 | `GetCursorPos` + `SetWindowPos` / Tauri window API |
| **Frontend** | React 19 + TypeScript + Framer Motion + Lucide | React 19 + TypeScript + Framer Motion + Lucide |
| **Backend y media** | Rust (Tauri v2) + `python3` + `ffmpeg` | Rust (Tauri v2) + `py` + `ffmpeg` |

### Estructura del proyecto

```text
RadialConvertV2/
├── src/                    # Frontend React + TypeScript (App.tsx, CropModal.tsx, App.css)
├── src-tauri/
│   ├── src/
│   │   ├── lib.rs          # Comandos Tauri, conversión/recorte de imágenes, enrutamiento
│   │   ├── linux_input.rs  # Listener evdev e IPC nativo para Hyprland / X11
│   │   └── main.rs         # Punto de entrada Tauri
│   ├── capabilities/       # Permisos de ventana Tauri v2
│   ├── Cargo.toml          # Dependencias Rust condicionadas por OS
│   └── tauri.conf.json     # Configuración de ventana y empaquetado de recursos
└── python/
    └── processor.py        # Pipeline de PDF, DOCX, video y audio
```

---

## Requisitos previos

### Sistema base
- **Node.js** y **npm**
- **Rust / Cargo** (y dependencias de sistema de Tauri v2 para GTK/WebKitGTK en Linux)
- **Python 3** y **FFmpeg** disponibles en el `PATH`

### Permisos en Linux (para detección global con `evdev`)
Tu usuario debe pertenecer al grupo `input` para leer eventos de `/dev/input/event*` sin privilegios de `root`:

```bash
sudo usermod -aG input $USER
```
*(Es necesario cerrar e iniciar sesión nuevamente después de agregar el grupo.)*

### Dependencias Python y opcionales
```bash
pip install pymupdf pillow pdf2docx python-docx
```
- **Opcional (solo para `DOCX → PDF` en Linux):** requiere tener `libreoffice` (`soffice`) o `pandoc` instalado en el sistema (en Arch/CachyOS: `sudo pacman -S --needed libreoffice-fresh`).

---

## Instalación, uso y compilación

1. **Instalar dependencias del frontend:**
   ```bash
   npm install
   ```

2. **Ejecutar en modo desarrollo:**
   ```bash
   npm run tauri dev
   ```

3. **Compilar binario y paquetes de distribución:**
   ```bash
   npm run tauri build
   ```
   *(En Linux, si quieres generar solo paquetes `.deb` y `.rpm`: `npm run tauri -- build --bundles deb,rpm`.)*

### Cómo usar
1. Ejecuta la aplicación (arranca en segundo plano con la ventana oculta).
2. En tu gestor de archivos, arrastra uno o varios archivos mientras mantienes presionada la tecla **`Shift`**.
3. Suelta el archivo sobre la acción deseada en la rueda radial. El archivo resultante se guarda automáticamente en la misma carpeta del archivo original.
