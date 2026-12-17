use serde::{Deserialize, Serialize};
use std::{fs, path::{Path, PathBuf}};
use tauri::{LogicalPosition, LogicalSize, Manager, WebviewWindow};

const FILE_NAME: &str = "window-state.json";
const MIN_WIDTH: f64 = 640.0;
const MIN_HEIGHT: f64 = 480.0;
const MAX_DIMENSION: f64 = 10_000.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedWindowState {
  pub width: f64,
  pub height: f64,
  pub x: Option<i32>,
  pub y: Option<i32>,
  #[serde(default)]
  pub maximized: bool,
}

impl SavedWindowState {
  pub fn sanitized(self) -> Option<Self> {
    if !self.width.is_finite() || !self.height.is_finite() {
      return None;
    }
    if self.width < MIN_WIDTH || self.height < MIN_HEIGHT || self.width > MAX_DIMENSION || self.height > MAX_DIMENSION {
      return None;
    }
    Some(Self {
      width: self.width.round(),
      height: self.height.round(),
      x: self.x,
      y: self.y,
      maximized: self.maximized,
    })
  }
}

fn state_path(app_data_dir: &Path) -> PathBuf {
  app_data_dir.join(FILE_NAME)
}

pub fn load_from_dir(app_data_dir: &Path) -> Option<SavedWindowState> {
  let raw = fs::read_to_string(state_path(app_data_dir)).ok()?;
  let parsed: SavedWindowState = serde_json::from_str(&raw).ok()?;
  parsed.sanitized()
}

pub fn save_to_dir(app_data_dir: &Path, state: &SavedWindowState) {
  let Some(clean) = state.clone().sanitized() else {
    return;
  };
  if fs::create_dir_all(app_data_dir).is_err() {
    return;
  }
  if let Ok(json) = serde_json::to_string_pretty(&clean) {
    let _ = fs::write(state_path(app_data_dir), json);
  }
}

fn position_visible_on_monitor(
  x: i32,
  y: i32,
  width: f64,
  height: f64,
  monitors: &[(i32, i32, i32, i32)],
) -> bool {
  if monitors.is_empty() {
    return false;
  }
  let right = x + (width as i32);
  let bottom = y + (height as i32);
  monitors.iter().any(|&(mx, my, mw, mh)| {
    let overlap_x = (right.min(mx + mw) - x.max(mx)).max(0);
    let overlap_y = (bottom.min(my + mh) - y.max(my)).max(0);
    overlap_x >= 100 && overlap_y >= 80
  })
}

pub fn restore_main_window(app: &tauri::App) {
  let Ok(app_data_dir) = app.path().app_data_dir() else {
    return;
  };
  let Some(saved) = load_from_dir(&app_data_dir) else {
    return;
  };
  let Some(window) = app.get_webview_window("main") else {
    return;
  };

  let _ = window.set_size(LogicalSize::new(saved.width, saved.height));

  if let (Some(x), Some(y)) = (saved.x, saved.y) {
    let monitors: Vec<(i32, i32, i32, i32)> = window
      .available_monitors()
      .unwrap_or_default()
      .into_iter()
      .map(|m| {
        let scale = m.scale_factor();
        let pos = m.position().to_logical::<i32>(scale);
        let size = m.size().to_logical::<i32>(scale);
        (pos.x, pos.y, size.width, size.height)
      })
      .collect();
    if position_visible_on_monitor(x, y, saved.width, saved.height, &monitors) {
      let _ = window.set_position(LogicalPosition::new(x, y));
    }
  }

  if saved.maximized {
    let _ = window.maximize();
  }
}

pub fn save_window(window: &WebviewWindow) {
  if window.label() != "main" {
    return;
  }
  if window.is_minimized().unwrap_or(false) {
    return;
  }
  let Ok(app_data_dir) = window.app_handle().path().app_data_dir() else {
    return;
  };
  let maximized = window.is_maximized().unwrap_or(false);
  let scale = window.scale_factor().unwrap_or(1.0);

  // When maximized, preserve the previous non-maximized dimensions if available.
  if maximized {
    if let Some(mut prev) = load_from_dir(&app_data_dir) {
      prev.maximized = true;
      save_to_dir(&app_data_dir, &prev);
      return;
    }
  }

  let Ok(size) = window.inner_size() else {
    return;
  };
  let logical_size = size.to_logical::<f64>(scale);
  let logical_pos = window
    .outer_position()
    .ok()
    .map(|pos| pos.to_logical::<i32>(scale));

  let state = SavedWindowState {
    width: logical_size.width,
    height: logical_size.height,
    x: logical_pos.map(|p| p.x),
    y: logical_pos.map(|p| p.y),
    maximized,
  };
  save_to_dir(&app_data_dir, &state);
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn round_trips_valid_window_state() {
    let dir = tempfile::tempdir().unwrap();
    let state = SavedWindowState {
      width: 1440.4,
      height: 900.2,
      x: Some(120),
      y: Some(80),
      maximized: false,
    };
    save_to_dir(dir.path(), &state);
    let loaded = load_from_dir(dir.path()).unwrap();
    assert_eq!(loaded.width, 1440.0);
    assert_eq!(loaded.height, 900.0);
    assert_eq!(loaded.x, Some(120));
    assert_eq!(loaded.y, Some(80));
    assert!(!loaded.maximized);
  }

  #[test]
  fn rejects_tiny_or_invalid_dimensions() {
    let tiny = SavedWindowState {
      width: 200.0,
      height: 150.0,
      x: None,
      y: None,
      maximized: false,
    };
    assert!(tiny.sanitized().is_none());
  }

  #[test]
  fn checks_monitor_visibility_before_restoring_position() {
    let monitors = vec![(0, 0, 1920, 1080)];
    assert!(position_visible_on_monitor(100, 100, 1200.0, 800.0, &monitors));
    assert!(!position_visible_on_monitor(2500, 100, 1200.0, 800.0, &monitors));
  }
}
