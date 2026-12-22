//! Plaud sign-in window. The user signs in on Plaud's own page; OpenPlod never sees the password.
//! Plaud's page has no capability, so it cannot call any OpenPlod command.
use std::{sync::mpsc, time::{Duration, Instant}};
use tauri::{webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const WINDOW: &str = "plaud-account";
const HOST: &str = "web.plaud.ai";

/// Runs once a second on web.plaud.ai. When someone is signed in, it asks Plaud
/// for a session for OpenPlod and returns it on a later call; otherwise null.
const SESSION_SCRIPT: &str = r#"(() => {
  if (location.origin !== 'https://web.plaud.ai') return null;
  const state = window.__openplod || (window.__openplod = { next: 0 });
  if (state.session) return state.session;
  if (Date.now() < state.next) return null;
  try {
    const id = Object.keys(JSON.parse(localStorage.getItem('pld_session.tokens')).byWsId)[0];
    if (!id) return null;
    let host = 'https://api.plaud.ai';
    try { host = JSON.parse(localStorage.getItem('pld_plaud_user_api_domain')).domain || host; } catch {}
    state.next = Date.now() + 15000;
    fetch(host + '/user-app/auth/workspace/token/' + encodeURIComponent(id), { method: 'POST', credentials: 'include' })
      .then(response => response.json())
      .then(result => {
        if (result.status === 0) state.session = JSON.stringify({ workspaceId: result.data.workspace_id || id,
          token: result.data.workspace_token, refreshToken: result.data.refresh_token, host });
      }).catch(() => {});
  } catch {}
  return null;
})()"#;

fn read_session(window: &WebviewWindow) -> Option<String> {
    if window.url().ok()?.host_str() != Some(HOST) { return None; }
    let (sender, receiver) = mpsc::channel();
    window.eval_with_callback(SESSION_SCRIPT, move |value| { let _ = sender.send(value); }).ok()?;
    let value = receiver.recv_timeout(Duration::from_secs(5)).ok()?;
    serde_json::from_str::<Option<String>>(&value).ok()?
}

/// Returns a Plaud session as JSON. `silent` uses the sign-in the window remembers and stays hidden.
#[tauri::command]
pub async fn plaud_sign_in(app: AppHandle, silent: bool) -> Result<String, String> {
    if let Some(open) = app.get_webview_window(WINDOW) {
        if !silent { let _ = open.show(); let _ = open.set_focus(); }
        return Err("The Plaud sign-in window is already open.".into());
    }
    let address = format!("https://{HOST}/").parse().map_err(|_| "Invalid Plaud address.")?;
    // A browser profile of its own: on Windows, closing a window that shares the main window's
    // WebView2 process can leave the main window without mouse input.
    let profile = app.path().app_local_data_dir().map_err(|_| "No folder for the Plaud sign-in.")?.join("plaud-account");
    let window = WebviewWindowBuilder::new(&app, WINDOW, WebviewUrl::External(address))
        .title("Plaud").inner_size(1000.0, 760.0).visible(!silent).focused(!silent).skip_taskbar(silent)
        .data_directory(profile)
        // Google, Apple and SSO sign-in open in a pop-up, which is blocked by default.
        .on_new_window(|url, _| if url.scheme() == "https" || url.as_str() == "about:blank" { NewWindowResponse::Allow } else { NewWindowResponse::Deny })
        .build().map_err(|_| "Could not open the Plaud sign-in window.")?;
    let limit = Duration::from_secs(if silent { 45 } else { 600 });
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let result = loop {
            std::thread::sleep(Duration::from_secs(1));
            // Closed by the user, or OpenPlod itself was closed.
            if app.get_webview_window(WINDOW).is_none() || app.get_webview_window("main").is_none() {
                break Err("The Plaud sign-in was cancelled.".to_string());
            }
            if let Some(session) = read_session(&window) { break Ok(session); }
            if started.elapsed() > limit { break Err("Plaud needs you to sign in again.".to_string()); }
        };
        let _ = window.destroy();
        result
    }).await.map_err(|_| "The Plaud sign-in stopped unexpectedly.".to_string())?
}
