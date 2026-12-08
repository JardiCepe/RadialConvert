use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
#[cfg(windows)]
use tauri::PhysicalPosition;
use tauri::{AppHandle, Emitter, LogicalSize, Manager};

#[cfg(target_os = "linux")]
mod linux_input;

#[cfg(windows)]
use windows::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetCursorPos, SetWindowsHookExW, HHOOK,
    WH_MOUSE_LL, WM_LBUTTONUP, WM_MOUSEMOVE,
};

pub(crate) static IS_ACTIVE: AtomicBool = AtomicBool::new(false);
pub(crate) static APP_HANDLE: Mutex<Option<AppHandle>> = Mutex::new(None);
#[cfg(windows)]
static MOUSE_HOOK: Mutex<Option<isize>> = Mutex::new(None);
pub(crate) static IN_MODAL: AtomicBool = AtomicBool::new(false);

fn convert_single_image(input_path: &str, target_ext: &str) -> Result<PathBuf, String> {
    let src = Path::new(input_path);
    if !src.exists() {
        return Err("El archivo no existe".into());
    }

    let img = image::open(src).map_err(|e| format!("Error abriendo imagen: {}", e))?;
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
    let parent = src.parent().unwrap_or_else(|| Path::new("."));
    let mut out_path = parent.join(format!("{}.{}", stem, target_ext));

    if out_path.exists() {
        out_path = parent.join(format!("{}_convertido.{}", stem, target_ext));
    }

    if target_ext.eq_ignore_ascii_case("jpg") || target_ext.eq_ignore_ascii_case("jpeg") {
        img.to_rgb8()
            .save(&out_path)
            .map_err(|e| format!("Error guardando {}: {}", target_ext, e))?;
    } else {
        img.save(&out_path)
            .map_err(|e| format!("Error guardando {}: {}", target_ext, e))?;
    }

    Ok(out_path)
}

#[tauri::command]
fn load_image_base64(path: String) -> Result<String, String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err("Archivo no encontrado".into());
    }
    let bytes = fs::read(p).map_err(|e| e.to_string())?;
    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("png").to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/png",
    };
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let encoded = STANDARD.encode(bytes);
    Ok(format!("data:{};base64,{}", mime, encoded))
}

#[tauri::command]
fn set_window_mode(app: AppHandle, mode: String) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        if mode == "modal" {
            IN_MODAL.store(true, Ordering::SeqCst);
            #[cfg(target_os = "linux")]
            {
                linux_input::position_window_modal(&win, 720, 540);
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = win.set_size(LogicalSize::new(720.0, 540.0));
                let _ = win.center();
                let _ = win.show();
                let _ = win.set_focus();
            }
        } else {
            IN_MODAL.store(false, Ordering::SeqCst);
            let _ = win.set_size(LogicalSize::new(280.0, 280.0));
        }
    }
    Ok(())
}

#[tauri::command]
fn crop_image(
    input_path: String,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    target_width: Option<u32>,
    target_height: Option<u32>,
) -> Result<String, String> {
    let src = Path::new(&input_path);
    if !src.exists() {
        return Err("El archivo de imagen no existe".into());
    }

    let mut img = image::open(src).map_err(|e| format!("Error cargando imagen: {}", e))?;
    let (orig_w, orig_h) = (img.width(), img.height());

    // Asegurar límites dentro de la imagen
    let safe_x = x.min(orig_w.saturating_sub(1));
    let safe_y = y.min(orig_h.saturating_sub(1));
    let safe_w = width.min(orig_w - safe_x).max(1);
    let safe_h = height.min(orig_h - safe_y).max(1);

    let cropped = image::imageops::crop(&mut img, safe_x, safe_y, safe_w, safe_h).to_image();

    // Si se solicitó remuestreo de alta calidad (Modo B)
    let final_image = match (target_width, target_height) {
        (Some(tw), Some(th)) if tw > 0 && th > 0 => {
            image::imageops::resize(&cropped, tw, th, image::imageops::FilterType::Lanczos3)
        }
        _ => cropped,
    };

    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
    let ext = src.extension().and_then(|s| s.to_str()).unwrap_or("png");
    let parent = src.parent().unwrap_or_else(|| Path::new("."));
    let out_path = parent.join(format!("{}_recortada.{}", stem, ext));

    final_image.save(&out_path).map_err(|e| format!("Error guardando recorte: {}", e))?;
    Ok(out_path.to_string_lossy().to_string())
}

fn python_bin() -> String {
    if cfg!(target_os = "windows") {
        "py".to_string()
    } else {
        "python3".to_string()
    }
}

fn has_pdf(paths: &[String]) -> bool {
    paths.iter().any(|p| p.to_lowercase().ends_with(".pdf"))
}

fn resolve_processor_script(app_handle: &AppHandle) -> PathBuf {
    if let Ok(resource_dir) = app_handle.path().resource_dir() {
        for rel in ["python/processor.py", "_up_/python/processor.py", "processor.py"] {
            let candidate = resource_dir.join(rel);
            if candidate.exists() {
                return candidate;
            }
        }
    }

    for dev_path in ["python/processor.py", "../python/processor.py"] {
        let candidate = PathBuf::from(dev_path);
        if candidate.exists() {
            return candidate;
        }
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            for rel in ["python/processor.py", "../lib/radialconvertv2/python/processor.py"] {
                let candidate = exe_dir.join(rel);
                if candidate.exists() {
                    return candidate;
                }
            }
        }
    }

    PathBuf::from("python/processor.py")
}

#[tauri::command]
fn process_files(app: AppHandle, action: String, paths: Vec<String>) -> Result<String, String> {
    let act = action.clone();
    let paths_clone = paths.clone();
    let app_handle = app.clone();

    std::thread::spawn(move || {
        let _ = app_handle.emit("process-status", "processing");
        let mut success = true;

        match act.as_str() {
            "webp" => {
                for p in &paths_clone {
                    if convert_single_image(p, "webp").is_err() {
                        success = false;
                    }
                }
            }
            "png" | "batch_png" if !has_pdf(&paths_clone) => {
                for p in &paths_clone {
                    if convert_single_image(p, "png").is_err() {
                        success = false;
                    }
                }
            }
            "jpg" | "batch_jpg" => {
                for p in &paths_clone {
                    if convert_single_image(p, "jpg").is_err() {
                        success = false;
                    }
                }
            }
            "compress_img" | "batch_compress_img" => {
                for p in &paths_clone {
                    let ext = Path::new(p)
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("webp");
                    if convert_single_image(p, ext).is_err() {
                        success = false;
                    }
                }
            }
            _ => {
                let json_paths = serde_json::to_string(&paths_clone).unwrap_or_else(|_| "[]".into());
                let script_path = resolve_processor_script(&app_handle);

                let output = Command::new(python_bin())
                    .arg(&script_path)
                    .arg(&act)
                    .arg(&json_paths)
                    .output();

                match output {
                    Ok(res) => {
                        if !res.status.success() {
                            eprintln!(
                                "[RadialConvert python error]: {}",
                                String::from_utf8_lossy(&res.stderr)
                            );
                            success = false;
                        }
                    }
                    Err(e) => {
                        eprintln!("[RadialConvert python spawn error]: {}", e);
                        success = false;
                    }
                }
            }
        }

        let status_payload = if success { "success" } else { "error" };
        let _ = app_handle.emit("process-status", status_payload);
    });

    Ok("Procesamiento iniciado".into())
}

#[cfg(windows)]
unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        if IN_MODAL.load(Ordering::SeqCst) {
            return CallNextHookEx(HHOOK(std::ptr::null_mut()), code, wparam, lparam);
        }

        let msg = wparam.0 as u32;

        if msg == WM_MOUSEMOVE {
            let shift_down = (GetAsyncKeyState(0x10) as u16 & 0x8000) != 0;
            let lbutton_down = (GetAsyncKeyState(0x01) as u16 & 0x8000) != 0;

            if shift_down && lbutton_down {
                if !IS_ACTIVE.load(Ordering::SeqCst) {
                    IS_ACTIVE.store(true, Ordering::SeqCst);

                    let mut pt = POINT::default();
                    let _ = GetCursorPos(&mut pt);

                    if let Ok(guard) = APP_HANDLE.lock() {
                        if let Some(handle) = guard.as_ref() {
                            if let Some(window) = handle.get_webview_window("main") {
                                let win_x = pt.x - 130;
                                let win_y = pt.y - 130;
                                let _ = window.set_position(PhysicalPosition::new(win_x, win_y));
                                let _ = window.show();
                                let _ = window.set_focus();
                                let _ = window.emit("drag-detected", ());
                            }
                        }
                    }
                }
            } else if IS_ACTIVE.load(Ordering::SeqCst) && !shift_down {
                IS_ACTIVE.store(false, Ordering::SeqCst);
                if let Ok(guard) = APP_HANDLE.lock() {
                    if let Some(handle) = guard.as_ref() {
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.emit("drag-released", ());
                        }
                    }
                }
            }
        } else if msg == WM_LBUTTONUP {
            if IS_ACTIVE.swap(false, Ordering::SeqCst) {
                if let Ok(guard) = APP_HANDLE.lock() {
                    if let Some(handle) = guard.as_ref() {
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.emit("drag-released", ());
                        }
                    }
                }
            }
        }
    }

    CallNextHookEx(HHOOK(std::ptr::null_mut()), code, wparam, lparam)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            process_files,
            set_window_mode,
            crop_image,
            load_image_base64
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            if let Ok(mut guard) = APP_HANDLE.lock() {
                *guard = Some(handle);
            }

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }

            #[cfg(windows)]
            std::thread::spawn(|| unsafe {
                let hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), None, 0);
                if let Ok(h) = hook {
                    if let Ok(mut guard) = MOUSE_HOOK.lock() {
                        *guard = Some(h.0 as isize);
                    }
                    let mut msg = windows::Win32::UI::WindowsAndMessaging::MSG::default();
                    while windows::Win32::UI::WindowsAndMessaging::GetMessageW(
                        &mut msg,
                        None,
                        0,
                        0,
                    )
                    .as_bool()
                    {
                        let _ = windows::Win32::UI::WindowsAndMessaging::TranslateMessage(&msg);
                        let _ = windows::Win32::UI::WindowsAndMessaging::DispatchMessageW(&msg);
                    }
                }
            });

            #[cfg(target_os = "linux")]
            {
                linux_input::register_hyprland_window_rule();
                linux_input::start_linux_input_listener();
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_pdf_paths_case_insensitively() {
        assert!(has_pdf(&["/tmp/test.PDF".to_string()]));
        assert!(has_pdf(&["/tmp/a.png".to_string(), "/tmp/b.pdf".to_string()]));
        assert!(!has_pdf(&["/tmp/a.png".to_string(), "/tmp/b.webp".to_string()]));
    }

    #[test]
    fn converts_rgba_png_to_jpg_and_webp() {
        let base_dir = std::env::temp_dir().join("radialconvert_rust_test");
        let _ = fs::remove_dir_all(&base_dir);
        fs::create_dir_all(&base_dir).expect("create temp test dir");

        let src_png = base_dir.join("sample_rgba.png");
        let rgba = image::RgbaImage::from_pixel(16, 16, image::Rgba([255, 128, 0, 200]));
        rgba.save(&src_png).expect("save sample rgba png");

        let src_str = src_png.to_string_lossy().to_string();
        let jpg_out = convert_single_image(&src_str, "jpg").expect("convert rgba png to jpg");
        assert!(jpg_out.exists());

        let webp_out = convert_single_image(&src_str, "webp").expect("convert rgba png to webp");
        assert!(webp_out.exists());

        let _ = fs::remove_dir_all(&base_dir);
    }
}