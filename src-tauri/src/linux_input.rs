use std::collections::HashMap;
use std::ffi::CString;
use std::fs;
use std::io::{Read, Write};
use std::net::Shutdown;
use std::os::unix::io::RawFd;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::Ordering;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, WebviewWindow};

use crate::{APP_HANDLE, IN_MODAL, IS_ACTIVE};

const EV_KEY: u16 = 0x01;
const EV_REL: u16 = 0x02;
const EV_ABS: u16 = 0x03;

const KEY_LEFTSHIFT: u16 = 42;
const KEY_RIGHTSHIFT: u16 = 54;
const BTN_LEFT: u16 = 0x110;

const REL_X: u16 = 0x00;
const REL_Y: u16 = 0x01;
const ABS_X: u16 = 0x00;
const ABS_Y: u16 = 0x01;
const ABS_MT_POSITION_X: u16 = 0x35;
const ABS_MT_POSITION_Y: u16 = 0x36;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct InputEvent {
    tv_sec: libc::time_t,
    tv_usec: libc::suseconds_t,
    type_: u16,
    code: u16,
    value: i32,
}

static HYPR_USES_LUA: OnceLock<bool> = OnceLock::new();

/// Resolves the active Hyprland IPC UNIX socket path if running under Hyprland.
fn hyprland_socket_path() -> Option<PathBuf> {
    let sig = std::env::var("HYPRLAND_INSTANCE_SIGNATURE").ok()?;
    if sig.is_empty() {
        return None;
    }

    let runtime_dir = std::env::var("XDG_RUNTIME_DIR").unwrap_or_else(|_| {
        let uid = unsafe { libc::getuid() };
        format!("/run/user/{}", uid)
    });

    let sock = PathBuf::from(runtime_dir)
        .join("hypr")
        .join(sig)
        .join(".socket.sock");

    if sock.exists() {
        Some(sock)
    } else {
        None
    }
}

/// Sends a single command over Hyprland's UNIX IPC socket with short timeouts.
fn hypr_send(cmd: &str) -> Option<String> {
    let sock_path = hyprland_socket_path()?;
    let mut stream = UnixStream::connect(sock_path).ok()?;
    let timeout = Some(Duration::from_millis(200));
    let _ = stream.set_read_timeout(timeout);
    let _ = stream.set_write_timeout(timeout);

    stream.write_all(cmd.as_bytes()).ok()?;
    let _ = stream.shutdown(Shutdown::Write);

    let mut resp = String::new();
    stream.read_to_string(&mut resp).ok()?;
    Some(resp)
}

/// Detects whether Hyprland uses the Lua config manager (`eval` support).
fn hypr_uses_lua() -> bool {
    *HYPR_USES_LUA.get_or_init(|| {
        let Some(resp) = hypr_send("eval return 'ok'") else {
            return false;
        };
        let lower = resp.to_lowercase();
        !resp.contains("only supported with the lua")
            && !lower.starts_with("unknown")
            && !lower.contains("error")
    })
}

/// Parses Hyprland `cursorpos` output (`"X, Y"`) into integer coordinates.
fn parse_cursorpos(raw: &str) -> Option<(i32, i32)> {
    let trimmed = raw.trim();
    let (x_str, y_str) = trimmed.split_once(',')?;
    let x = x_str.trim().parse::<f64>().ok()?.round() as i32;
    let y = y_str.trim().parse::<f64>().ok()?.round() as i32;
    Some((x, y))
}

/// Registers floating/pin/blur/rounding rules for `RadialConvert` in Hyprland.
pub fn register_hyprland_window_rule() {
    if hyprland_socket_path().is_none() {
        return;
    }

    if hypr_uses_lua() {
        let cmd = r#"eval pcall(function() hl.window_rule({ name = "radialconvert-overlay", match = { title = "^RadialConvert$" }, float = true, pin = true, no_border = true, no_shadow = true, no_blur = false, no_anim = true, rounding = 140 }) end)"#;
        let _ = hypr_send(cmd);
    } else {
        let cmd = "[[BATCH]]keyword windowrulev2 float, title:^RadialConvert$;keyword windowrulev2 pin, title:^RadialConvert$;keyword windowrulev2 noborder, title:^RadialConvert$;keyword windowrulev2 noshadow, title:^RadialConvert$;keyword windowrulev2 noanim, title:^RadialConvert$;keyword windowrulev2 rounding 140, title:^RadialConvert$";
        let _ = hypr_send(cmd);
    }
}

/// Queries current global cursor coordinates on Hyprland or X11.
pub fn get_cursor_pos() -> Option<(i32, i32)> {
    if hyprland_socket_path().is_some() {
        return hypr_send("cursorpos").and_then(|s| parse_cursorpos(&s));
    }

    if std::env::var_os("DISPLAY").is_some() {
        if let Ok(output) = Command::new("xdotool")
            .args(["getmouselocation", "--shell"])
            .output()
        {
            if output.status.success() {
                let text = String::from_utf8_lossy(&output.stdout);
                let mut x = None;
                let mut y = None;
                for line in text.lines() {
                    if let Some(val) = line.strip_prefix("X=") {
                        x = val.trim().parse::<i32>().ok();
                    } else if let Some(val) = line.strip_prefix("Y=") {
                        y = val.trim().parse::<i32>().ok();
                    }
                }
                if let (Some(cx), Some(cy)) = (x, y) {
                    return Some((cx, cy));
                }
            }
        }
    }

    None
}

/// Computes the top-left window coordinate so the radial wheel centers on `(cx, cy)`.
fn compute_wheel_origin(cx: i32, cy: i32, size: i32) -> (i32, i32) {
    (cx - size / 2, cy - size / 2)
}

/// Shows and centers the radial wheel window at the current cursor position.
pub fn position_window_wheel(window: &WebviewWindow, size: i32) {
    let cursor = get_cursor_pos();
    let _ = window.set_size(LogicalSize::new(size as f64, size as f64));

    if let Some((cx, cy)) = cursor {
        let (win_x, win_y) = compute_wheel_origin(cx, cy, size);
        let _ = window.set_position(LogicalPosition::new(win_x as f64, win_y as f64));
    }

    let _ = window.show();

    if hyprland_socket_path().is_none() {
        // On X11, focus helps ensure drop/window readiness; on Wayland avoid breaking active DnD grab.
        let _ = window.set_focus();
        return;
    }

    if let Some((cx, cy)) = cursor {
        let (win_x, win_y) = compute_wheel_origin(cx, cy, size);
        let pid = std::process::id();
        let radius = size / 2;
        let use_lua = hypr_uses_lua();

        std::thread::spawn(move || {
            for _ in 0..10 {
                if use_lua {
                    let cmd = format!(
                        r#"eval local w = hl.get_window("pid:{pid}"); if not w then return "NOT_FOUND" end; if not w.floating then pcall(function() hl.dispatch(hl.dsp.window.float({{ action = "toggle", window = w }})) end) end; if not w.pinned then pcall(function() hl.dispatch(hl.dsp.window.pin({{ window = w }})) end) end; pcall(function() hl.dispatch(hl.dsp.window.set_prop({{ prop = "no_border", value = 1, window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.set_prop({{ prop = "no_shadow", value = 1, window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.set_prop({{ prop = "no_blur", value = 0, window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.set_prop({{ prop = "rounding", value = {radius}, window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.resize({{ x = {size}, y = {size}, relative = false, window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.move({{ x = {win_x}, y = {win_y}, relative = false, window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.alter_zorder({{ mode = "top", window = w }})) end); return "OK""#
                    );
                    if let Some(resp) = hypr_send(&cmd) {
                        if resp.contains("OK") || !resp.contains("NOT_FOUND") {
                            break;
                        }
                    }
                } else if let Some(clients) = hypr_send("j/clients") {
                    let pid_needle_space = format!("\"pid\": {}", pid);
                    let pid_needle_compact = format!("\"pid\":{}", pid);
                    if clients.contains(&pid_needle_space) || clients.contains(&pid_needle_compact)
                    {
                        let already_pinned = is_pid_pinned_in_clients_json(&clients, pid);
                        let pin_cmd = if already_pinned {
                            String::new()
                        } else {
                            format!("dispatch pin pid:{pid};")
                        };
                        let batch = format!(
                            "[[BATCH]]dispatch setfloating pid:{pid};{pin_cmd}dispatch setprop pid:{pid} noborder 1;dispatch setprop pid:{pid} noshadow 1;dispatch setprop pid:{pid} noblur 0;dispatch setprop pid:{pid} rounding {radius};dispatch resizewindowpixel exact {size} {size},pid:{pid};dispatch movewindowpixel exact {win_x} {win_y},pid:{pid};dispatch alterzorder top,pid:{pid}"
                        );
                        let _ = hypr_send(&batch);
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(15));
            }
        });
    }
}

/// Shows and centers the crop modal window at the requested logical size.
pub fn position_window_modal(window: &WebviewWindow, width: i32, height: i32) {
    let _ = window.set_size(LogicalSize::new(width as f64, height as f64));
    let _ = window.center();
    let _ = window.show();
    let _ = window.set_focus();

    if hyprland_socket_path().is_none() {
        return;
    }

    let pid = std::process::id();
    let use_lua = hypr_uses_lua();

    std::thread::spawn(move || {
        for _ in 0..10 {
            if use_lua {
                let cmd = format!(
                    r#"eval local w = hl.get_window("pid:{pid}"); if not w then return "NOT_FOUND" end; if not w.floating then pcall(function() hl.dispatch(hl.dsp.window.float({{ action = "toggle", window = w }})) end) end; pcall(function() hl.dispatch(hl.dsp.window.set_prop({{ prop = "no_border", value = 1, window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.set_prop({{ prop = "no_shadow", value = 1, window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.set_prop({{ prop = "no_blur", value = 0, window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.set_prop({{ prop = "rounding", value = 20, window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.resize({{ x = {width}, y = {height}, relative = false, window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.center({{ window = w }})) end); pcall(function() hl.dispatch(hl.dsp.window.alter_zorder({{ mode = "top", window = w }})) end); return "OK""#
                );
                if let Some(resp) = hypr_send(&cmd) {
                    if resp.contains("OK") || !resp.contains("NOT_FOUND") {
                        break;
                    }
                }
            } else if let Some(clients) = hypr_send("j/clients") {
                let pid_needle_space = format!("\"pid\": {}", pid);
                let pid_needle_compact = format!("\"pid\":{}", pid);
                if clients.contains(&pid_needle_space) || clients.contains(&pid_needle_compact) {
                    let batch = format!(
                        "[[BATCH]]dispatch setfloating pid:{pid};dispatch setprop pid:{pid} noblur 0;dispatch setprop pid:{pid} rounding 20;dispatch resizewindowpixel exact {width} {height},pid:{pid};dispatch centerwindow;dispatch alterzorder top,pid:{pid}"
                    );
                    let _ = hypr_send(&batch);
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(15));
        }
    });
}

fn is_pid_pinned_in_clients_json(clients_json: &str, pid: u32) -> bool {
    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(clients_json) else {
        return false;
    };
    let Some(arr) = parsed.as_array() else {
        return false;
    };
    arr.iter().any(|client| {
        client.get("pid").and_then(|v| v.as_u64()) == Some(u64::from(pid))
            && client.get("pinned").and_then(|v| v.as_bool()) == Some(true)
    })
}

/// Checks `/sys/class/input/<eventN>/device/capabilities/ev` bitmask for EV_KEY/EV_REL/EV_ABS.
fn ev_capabilities_relevant(ev_hex: &str) -> bool {
    let Some(last_word) = ev_hex.split_whitespace().last() else {
        return false;
    };
    let Ok(mask) = u64::from_str_radix(last_word.trim(), 16) else {
        return false;
    };
    (mask & 0x0E) != 0
}

fn device_is_relevant(event_name: &str) -> bool {
    let sys_path = Path::new("/sys/class/input")
        .join(event_name)
        .join("device/capabilities/ev");
    match fs::read_to_string(sys_path) {
        Ok(content) => ev_capabilities_relevant(&content),
        // Default to true if sysfs capabilities are unreadable so valid devices aren't skipped.
        Err(_) => true,
    }
}

fn scan_input_devices(open_fds: &mut HashMap<PathBuf, RawFd>) {
    let Ok(entries) = fs::read_dir("/dev/input") else {
        return;
    };

    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name_str) = file_name.to_str() else {
            continue;
        };
        if !name_str.starts_with("event") {
            continue;
        }
        let path = entry.path();
        if open_fds.contains_key(&path) || !device_is_relevant(name_str) {
            continue;
        }

        let Some(path_str) = path.to_str() else {
            continue;
        };
        let Ok(c_path) = CString::new(path_str) else {
            continue;
        };

        let fd = unsafe {
            libc::open(
                c_path.as_ptr(),
                libc::O_RDONLY | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if fd >= 0 {
            open_fds.insert(path, fd);
        }
    }
}

fn emit_to_main(event: &str) {
    if let Ok(guard) = APP_HANDLE.lock() {
        if let Some(handle) = guard.as_ref() {
            if let Some(window) = handle.get_webview_window("main") {
                let _ = window.emit(event, ());
            }
        }
    }
}

/// Starts the background `evdev` listener thread for global `Shift + Drag` detection.
pub fn start_linux_input_listener() {
    std::thread::spawn(|| {
        let mut open_fds: HashMap<PathBuf, RawFd> = HashMap::new();
        scan_input_devices(&mut open_fds);

        let mut lshift_down = false;
        let mut rshift_down = false;
        let mut lbutton_down = false;
        let mut drag_accum: i32 = 0;
        let mut last_scan = Instant::now();
        let mut warned_no_devices = false;

        loop {
            if open_fds.is_empty() {
                if !warned_no_devices {
                    eprintln!(
                        "[RadialConvert] No se pudo abrir /dev/input/event*. Asegúrate de pertenecer al grupo 'input' (sudo usermod -aG input $USER) y reiniciar sesión."
                    );
                    warned_no_devices = true;
                }
                std::thread::sleep(Duration::from_secs(5));
                scan_input_devices(&mut open_fds);
                last_scan = Instant::now();
                continue;
            }
            warned_no_devices = false;

            let mut paths_order: Vec<PathBuf> = Vec::with_capacity(open_fds.len());
            let mut pollfds: Vec<libc::pollfd> = Vec::with_capacity(open_fds.len());
            for (path, &fd) in &open_fds {
                paths_order.push(path.clone());
                pollfds.push(libc::pollfd {
                    fd,
                    events: libc::POLLIN,
                    revents: 0,
                });
            }

            let poll_ret = unsafe { libc::poll(pollfds.as_mut_ptr(), pollfds.len() as libc::nfds_t, 2000) };
            let mut needs_rescan = false;

            if poll_ret > 0 {
                for (idx, pfd) in pollfds.iter().enumerate() {
                    if pfd.revents == 0 {
                        continue;
                    }
                    let path = &paths_order[idx];

                    if (pfd.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL)) != 0 {
                        if let Some(fd) = open_fds.remove(path) {
                            unsafe { libc::close(fd) };
                        }
                        needs_rescan = true;
                        continue;
                    }

                    if (pfd.revents & libc::POLLIN) == 0 {
                        continue;
                    }

                    let mut ev = InputEvent::default();
                    let ev_size = std::mem::size_of::<InputEvent>();

                    loop {
                        let n = unsafe {
                            libc::read(
                                pfd.fd,
                                (&mut ev as *mut InputEvent).cast::<libc::c_void>(),
                                ev_size,
                            )
                        };

                        if n < 0 {
                            let err = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
                            if err == libc::EAGAIN || err == libc::EWOULDBLOCK {
                                break;
                            }
                            if err == libc::EINTR {
                                continue;
                            }
                            if let Some(fd) = open_fds.remove(path) {
                                unsafe { libc::close(fd) };
                            }
                            needs_rescan = true;
                            break;
                        }

                        if n == 0 {
                            if let Some(fd) = open_fds.remove(path) {
                                unsafe { libc::close(fd) };
                            }
                            needs_rescan = true;
                            break;
                        }

                        if (n as usize) < ev_size {
                            break;
                        }

                        match ev.type_ {
                            EV_KEY => {
                                match ev.code {
                                    KEY_LEFTSHIFT => lshift_down = ev.value != 0,
                                    KEY_RIGHTSHIFT => rshift_down = ev.value != 0,
                                    BTN_LEFT => lbutton_down = ev.value != 0,
                                    _ => {}
                                }

                                if ev.code == BTN_LEFT && ev.value == 0 {
                                    drag_accum = 0;
                                    if IS_ACTIVE.swap(false, Ordering::SeqCst) {
                                        emit_to_main("drag-released");
                                    }
                                } else if (ev.code == KEY_LEFTSHIFT || ev.code == KEY_RIGHTSHIFT)
                                    && !(lshift_down || rshift_down)
                                {
                                    drag_accum = 0;
                                    if IS_ACTIVE.swap(false, Ordering::SeqCst) {
                                        emit_to_main("drag-released");
                                    }
                                }
                            }
                            EV_REL | EV_ABS => {
                                let is_motion = if ev.type_ == EV_REL {
                                    ev.code == REL_X || ev.code == REL_Y
                                } else {
                                    matches!(
                                        ev.code,
                                        ABS_X | ABS_Y | ABS_MT_POSITION_X | ABS_MT_POSITION_Y
                                    )
                                };
                                if !is_motion || IN_MODAL.load(Ordering::SeqCst) {
                                    continue;
                                }

                                if (lshift_down || rshift_down) && lbutton_down {
                                    let delta = if ev.type_ == EV_REL {
                                        ev.value.saturating_abs()
                                    } else {
                                        4
                                    };
                                    drag_accum = drag_accum.saturating_add(delta);

                                    if drag_accum >= 8 && !IS_ACTIVE.swap(true, Ordering::SeqCst) {
                                        if let Ok(guard) = APP_HANDLE.lock() {
                                            if let Some(handle) = guard.as_ref() {
                                                if let Some(window) =
                                                    handle.get_webview_window("main")
                                                {
                                                    position_window_wheel(&window, 280);
                                                    let _ = window.emit("drag-detected", ());
                                                }
                                            }
                                        }
                                    }
                                } else {
                                    drag_accum = 0;
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }

            if needs_rescan || last_scan.elapsed() >= Duration::from_secs(5) {
                scan_input_devices(&mut open_fds);
                last_scan = Instant::now();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hyprland_cursorpos_formats() {
        assert_eq!(parse_cursorpos("960, 540\n"), Some((960, 540)));
        assert_eq!(parse_cursorpos("1279.6, 719.4"), Some((1280, 719)));
        assert_eq!(parse_cursorpos("-100, 200"), Some((-100, 200)));
        assert_eq!(parse_cursorpos("invalid"), None);
    }

    #[test]
    fn filters_ev_capabilities_correctly() {
        assert!(ev_capabilities_relevant("120013"));
        assert!(ev_capabilities_relevant("0 7"));
        assert!(ev_capabilities_relevant("8"));
        assert!(!ev_capabilities_relevant("0"));
        assert!(!ev_capabilities_relevant("1"));
        assert!(!ev_capabilities_relevant(""));
    }

    #[test]
    fn computes_centered_wheel_origin() {
        assert_eq!(compute_wheel_origin(500, 300, 260), (370, 170));
        assert_eq!(compute_wheel_origin(500, 300, 280), (360, 160));
        assert_eq!(compute_wheel_origin(100, 100, 260), (-30, -30));
    }
}
