import io
import json
import os
import shutil
import subprocess
import sys
import warnings
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

warnings.filterwarnings("ignore", category=DeprecationWarning)

try:
    import pymupdf as fitz
except ImportError:
    try:
        import fitz
    except ImportError:
        fitz = None


def resolve_ffmpeg() -> str:
    """Resolve the ffmpeg binary path across Linux and Windows."""
    which_path = shutil.which("ffmpeg")
    if which_path:
        return which_path

    if sys.platform == "win32":
        try:
            import winreg

            paths_to_add = []
            for hkey, subkey in [
                (
                    winreg.HKEY_LOCAL_MACHINE,
                    r"System\CurrentControlSet\Control\Session Manager\Environment",
                ),
                (winreg.HKEY_CURRENT_USER, r"Environment"),
            ]:
                try:
                    with winreg.OpenKey(hkey, subkey) as key:
                        val, _ = winreg.QueryValueEx(key, "Path")
                        paths_to_add.append(val)
                except Exception:
                    pass

            if paths_to_add:
                os.environ["PATH"] = (
                    ";".join(paths_to_add) + ";" + os.environ.get("PATH", "")
                )
                refreshed = shutil.which("ffmpeg")
                if refreshed:
                    return refreshed
        except Exception:
            pass

        local_app_data = os.environ.get("LOCALAPPDATA", "")
        user_profile = os.environ.get("USERPROFILE", "")

        candidate_roots = [
            Path(local_app_data) / "Microsoft" / "WinGet" / "Links",
            Path(local_app_data) / "Microsoft" / "WinGet" / "Packages",
            Path(local_app_data) / "Microsoft" / "WindowsApps",
            Path(user_profile) / "AppData" / "Local" / "Microsoft" / "WinGet" / "Links",
        ]

        for root in candidate_roots:
            if root.exists():
                direct_exe = root / "ffmpeg.exe"
                if direct_exe.exists():
                    return str(direct_exe)
                for found in root.glob("**/ffmpeg.exe"):
                    return str(found)

    return "ffmpeg"


FFMPEG_BIN = resolve_ffmpeg()


def run_ffmpeg(args: list[str], errors: list[str] | None = None) -> bool:
    try:
        cmd = [FFMPEG_BIN, "-y", "-hide_banner", "-loglevel", "error"] + args
        subprocess.run(cmd, check=True)
        return True
    except Exception as e:
        msg = f"[Error FFmpeg]: {e} (usando binario: {FFMPEG_BIN})"
        print(msg, file=sys.stderr)
        if errors is not None:
            errors.append(msg)
        return False


def extract_docx_text_stdlib(path: Path) -> str:
    """Extract paragraph text from a .docx file using Python's stdlib zipfile/XML."""
    with zipfile.ZipFile(path, "r") as zf:
        xml_bytes = zf.read("word/document.xml")

    root = ET.fromstring(xml_bytes)
    paragraphs: list[str] = []
    for elem in root.iter():
        if elem.tag.endswith("}p") or elem.tag == "p":
            parts: list[str] = []
            for sub in elem.iter():
                if (sub.tag.endswith("}t") or sub.tag == "t") and sub.text:
                    parts.append(sub.text)
                elif sub.tag.endswith("}tab") or sub.tag == "tab":
                    parts.append("\t")
            line = "".join(parts).strip()
            if line:
                paragraphs.append(line)
    return "\n".join(paragraphs)


def compress_docx(path: Path, out_path: Path) -> None:
    """Repack a .docx with level-9 DEFLATE and recompress embedded word/media images."""
    try:
        from PIL import Image
    except ImportError:
        Image = None

    with zipfile.ZipFile(path, "r") as zin, zipfile.ZipFile(
        out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9
    ) as zout:
        for info in zin.infolist():
            data = zin.read(info.filename)
            lower_name = info.filename.lower()

            if (
                Image is not None
                and lower_name.startswith("word/media/")
                and lower_name.endswith((".jpg", ".jpeg", ".png"))
            ):
                try:
                    with Image.open(io.BytesIO(data)) as img:
                        buf = io.BytesIO()
                        if lower_name.endswith(".png"):
                            img.save(buf, format="PNG", optimize=True)
                        else:
                            rgb_img = img.convert("RGB") if img.mode not in ("RGB", "L") else img
                            rgb_img.save(buf, format="JPEG", quality=82, optimize=True)
                        compressed = buf.getvalue()
                        if len(compressed) < len(data):
                            data = compressed
                except Exception:
                    pass

            zout.writestr(info, data)


def convert_docx_to_pdf_libreoffice(path: Path, parent: Path, out_path: Path) -> bool:
    """Convert DOCX/DOC to PDF via headless LibreOffice when available."""
    lo_bin = shutil.which("libreoffice") or shutil.which("soffice")
    if not lo_bin:
        return False

    subprocess.run(
        [lo_bin, "--headless", "--convert-to", "pdf", "--outdir", str(parent), str(path)],
        check=True,
    )
    return out_path.exists()


def process_action(action: str, paths: list[str]):
    results: list[str] = []
    errors: list[str] = []

    for p in paths:
        path = Path(p)
        if not path.exists():
            errors.append(f"El archivo no existe: {p}")
            continue

        parent = path.parent
        stem = path.stem
        ext = path.suffix.lower()

        # ==========================================
        # 1. DOCUMENTOS PDF
        # ==========================================
        if action == "txt" and ext == ".pdf":
            if fitz is None:
                errors.append("Falta PyMuPDF (pymupdf) para extraer texto de PDF")
            else:
                try:
                    doc = fitz.open(str(path))
                    text = "\n\n".join([page.get_text() for page in doc])
                    out_path = parent / f"{stem}.txt"
                    out_path.write_text(text, encoding="utf-8")
                    results.append(str(out_path))
                except Exception as e:
                    errors.append(f"[Error PDF->TXT]: {e}")
                    print(errors[-1], file=sys.stderr)

        elif action in ("png", "batch_png") and ext == ".pdf":
            if fitz is None:
                errors.append("Falta PyMuPDF (pymupdf) para convertir PDF a PNG")
            else:
                try:
                    doc = fitz.open(str(path))
                    for i, page in enumerate(doc):
                        pix = page.get_pixmap(dpi=150)
                        out_path = parent / f"{stem}_pag_{i + 1}.png"
                        pix.save(str(out_path))
                        results.append(str(out_path))
                except Exception as e:
                    errors.append(f"[Error PDF->PNG]: {e}")
                    print(errors[-1], file=sys.stderr)

        elif action == "extract_images" and ext == ".pdf":
            if fitz is None:
                errors.append("Falta PyMuPDF (pymupdf) para extraer imágenes de PDF")
            else:
                try:
                    doc = fitz.open(str(path))
                    img_count = 0
                    for page in doc:
                        for img in page.get_images(full=True):
                            xref = img[0]
                            base_image = doc.extract_image(xref)
                            image_bytes = base_image["image"]
                            image_ext = base_image["ext"]
                            img_count += 1
                            out_path = parent / f"{stem}_img_{img_count}.{image_ext}"
                            out_path.write_bytes(image_bytes)
                            results.append(str(out_path))

                    if img_count == 0:
                        for i, page in enumerate(doc):
                            pix = page.get_pixmap(dpi=150)
                            out_path = parent / f"{stem}_pag_{i + 1}.png"
                            pix.save(str(out_path))
                            results.append(str(out_path))
                except Exception as e:
                    errors.append(f"[Error extract_images]: {e}")
                    print(errors[-1], file=sys.stderr)

        elif action == "compress_pdf" and ext == ".pdf":
            if fitz is None:
                errors.append("Falta PyMuPDF (pymupdf) para comprimir PDF")
            else:
                try:
                    doc = fitz.open(str(path))
                    out_path = parent / f"{stem}_comprimido.pdf"
                    doc.save(str(out_path), garbage=4, deflate=True)
                    results.append(str(out_path))
                except Exception as e:
                    errors.append(f"[Error compress_pdf]: {e}")
                    print(errors[-1], file=sys.stderr)

        elif action == "docx" and ext == ".pdf":
            try:
                from pdf2docx import Converter

                out_path = parent / f"{stem}.docx"
                cv = Converter(str(path))
                cv.convert(str(out_path), start=0, end=None)
                cv.close()
                results.append(str(out_path))
            except Exception as e:
                msg = f"[Error DOCX]: {e}"
                errors.append(msg)
                print(msg, file=sys.stderr)

        # ==========================================
        # 2. DOCUMENTOS WORD (.DOCX)
        # ==========================================
        elif action == "docx_to_txt" and ext in (".docx", ".doc"):
            try:
                try:
                    import docx

                    doc = docx.Document(str(path))
                    text = "\n".join([para.text for para in doc.paragraphs if para.text])
                except ImportError:
                    text = extract_docx_text_stdlib(path)

                out_path = parent / f"{stem}.txt"
                out_path.write_text(text, encoding="utf-8")
                results.append(str(out_path))
            except Exception as e:
                msg = f"[Error docx_to_txt]: {e}"
                errors.append(msg)
                print(msg, file=sys.stderr)

        elif action == "docx_to_pdf" and ext in (".docx", ".doc"):
            out_path = parent / f"{stem}.pdf"
            if sys.platform.startswith("linux"):
                try:
                    if convert_docx_to_pdf_libreoffice(path, parent, out_path):
                        results.append(str(out_path))
                    else:
                        pandoc_bin = shutil.which("pandoc")
                        if pandoc_bin:
                            subprocess.run(
                                [pandoc_bin, str(path), "-o", str(out_path)],
                                check=True,
                            )
                            if out_path.exists():
                                results.append(str(out_path))
                            else:
                                msg = "pandoc no generó el archivo PDF de salida"
                                errors.append(msg)
                                print(msg, file=sys.stderr)
                        else:
                            msg = "Se requiere LibreOffice (libreoffice/soffice) para convertir DOCX a PDF en Linux"
                            errors.append(msg)
                            print(msg, file=sys.stderr)
                except Exception as e:
                    msg = f"[Error docx_to_pdf]: {e}"
                    errors.append(msg)
                    print(msg, file=sys.stderr)
            else:
                try:
                    from docx2pdf import convert

                    convert(str(path), str(out_path))
                    results.append(str(out_path))
                except Exception as e:
                    try:
                        if convert_docx_to_pdf_libreoffice(path, parent, out_path):
                            results.append(str(out_path))
                        else:
                            msg = f"[Error docx_to_pdf]: {e}"
                            errors.append(msg)
                            print(msg, file=sys.stderr)
                    except Exception as lo_err:
                        msg = f"[Error docx_to_pdf]: {e} / {lo_err}"
                        errors.append(msg)
                        print(msg, file=sys.stderr)

        elif action == "docx_compress" and ext == ".docx":
            try:
                out_path = parent / f"{stem}_comprimido.docx"
                compress_docx(path, out_path)
                results.append(str(out_path))
            except Exception as e:
                msg = f"[Error docx_compress]: {e}"
                errors.append(msg)
                print(msg, file=sys.stderr)

        # ==========================================
        # 3. VIDEO (FFmpeg)
        # ==========================================
        elif action in ("video_to_gif",) and ext in (
            ".mp4",
            ".mov",
            ".mkv",
            ".avi",
            ".webm",
            ".m4v",
        ):
            out_path = parent / f"{stem}.gif"
            vf = "fps=12,scale=480:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse"
            if run_ffmpeg(["-i", str(path), "-vf", vf, "-loop", "0", str(out_path)], errors):
                results.append(str(out_path))

        elif action in ("video_to_mp3", "batch_video_mp3") and ext in (
            ".mp4",
            ".mov",
            ".mkv",
            ".avi",
            ".webm",
            ".m4v",
        ):
            out_path = parent / f"{stem}.mp3"
            if run_ffmpeg(["-i", str(path), "-vn", "-q:a", "2", str(out_path)], errors):
                results.append(str(out_path))

        elif action in ("video_compress", "batch_video_compress") and ext in (
            ".mp4",
            ".mov",
            ".mkv",
            ".avi",
            ".webm",
            ".m4v",
        ):
            out_path = parent / f"{stem}_comprimido.mp4"
            if run_ffmpeg(
                [
                    "-i",
                    str(path),
                    "-vcodec",
                    "libx264",
                    "-crf",
                    "28",
                    "-preset",
                    "fast",
                    str(out_path),
                ],
                errors,
            ):
                results.append(str(out_path))

        elif action in ("video_to_mp4", "batch_video_mp4") and ext in (
            ".mp4",
            ".mov",
            ".mkv",
            ".avi",
            ".webm",
            ".m4v",
        ):
            out_path = parent / f"{stem}_convertido.mp4"
            if run_ffmpeg(
                ["-i", str(path), "-c:v", "libx264", "-c:a", "aac", str(out_path)],
                errors,
            ):
                results.append(str(out_path))

        # ==========================================
        # 4. AUDIO (FFmpeg)
        # ==========================================
        elif action in ("audio_to_mp3", "batch_audio_mp3") and ext in (
            ".wav",
            ".m4a",
            ".aac",
            ".ogg",
            ".flac",
            ".wma",
            ".mp3",
        ):
            out_path = parent / f"{stem}.mp3"
            if run_ffmpeg(["-i", str(path), "-b:a", "192k", str(out_path)], errors):
                results.append(str(out_path))

        elif action in ("audio_to_wav", "batch_audio_wav") and ext in (
            ".mp3",
            ".m4a",
            ".aac",
            ".ogg",
            ".flac",
            ".wma",
            ".wav",
        ):
            out_path = parent / f"{stem}.wav"
            if run_ffmpeg(["-i", str(path), str(out_path)], errors):
                results.append(str(out_path))

        elif action in ("audio_to_m4a",) and ext in (
            ".mp3",
            ".wav",
            ".aac",
            ".ogg",
            ".flac",
            ".wma",
            ".m4a",
        ):
            out_path = parent / f"{stem}.m4a"
            if run_ffmpeg(
                ["-i", str(path), "-c:a", "aac", "-b:a", "192k", str(out_path)],
                errors,
            ):
                results.append(str(out_path))

        elif action in ("audio_compress", "batch_audio_compress"):
            out_path = parent / f"{stem}_comprimido.mp3"
            if run_ffmpeg(["-i", str(path), "-b:a", "96k", str(out_path)], errors):
                results.append(str(out_path))

        elif action not in ("merge_pdf", "pdf"):
            errors.append(f"Acción o extensión no soportada: {action} ({ext})")

    # ==========================================
    # 5. UNIR IMÁGENES A PDF
    # ==========================================
    if action in ("merge_pdf", "pdf") and len(paths) >= 1:
        first_path = Path(paths[0])
        out_pdf = first_path.parent / f"{first_path.stem}_combinado.pdf"
        try:
            from PIL import Image

            img_list = []
            for p in paths:
                img = Image.open(p).convert("RGB")
                img_list.append(img)
            if img_list:
                img_list[0].save(
                    str(out_pdf), save_all=True, append_images=img_list[1:]
                )
                results.append(str(out_pdf))
        except Exception as e:
            msg = f"[Error Merge PDF]: {e}"
            errors.append(msg)
            print(msg, file=sys.stderr)

    if not results:
        print(
            json.dumps(
                {
                    "status": "error",
                    "generated": [],
                    "errors": errors or ["No se generó ningún archivo"],
                }
            )
        )
        sys.exit(1)

    print(json.dumps({"status": "ok", "generated": results}))


if __name__ == "__main__":
    if len(sys.argv) >= 3:
        action_arg = sys.argv[1]
        try:
            paths_arg = json.loads(sys.argv[2])
            process_action(action_arg, paths_arg)
        except Exception as err:
            print(json.dumps({"status": "error", "message": str(err)}))
            sys.exit(1)
    else:
        print(json.dumps({"status": "error", "message": "Argumentos insuficientes"}))
        sys.exit(1)
