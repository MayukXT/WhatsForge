//! Disk-backed plugins folder (`%LOCALAPPDATA%\WhatsForge\plugins\`).
//!
//! Preloaded first-party plugins are seeded here as individual folders so users
//! can delete any built-in plugin folder to remove it, or drop in custom plugin
//! folders containing `index.js` without rebuilding WhatsForge.

use std::collections::HashSet;
use std::path::Path;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::{paths, state};

include!(concat!(env!("OUT_DIR"), "/preloaded_plugins.rs"));

pub const MAX_PLUGIN_FOLDERS: usize = 64;
pub const MAX_PLUGIN_BYTES: u64 = 2_000_000;
pub const MAX_PLUGIN_TOTAL_BYTES: u64 = 16_000_000;

const SEEDED_FILE: &str = "seeded-plugins.json";
const PLUGINS_README: &str = "\
# WhatsForge Plugins Folder

Every subfolder here is loaded automatically when WhatsApp starts (or when you
click **Refresh** in WhatsForge -> Plugins).

- **Remove a built-in plugin:** Delete its folder (for example `unlimited-pins/`).
  WhatsForge remembers removed built-ins so updates will not bring them back.
- **Add a custom plugin:** Create a new subfolder (for example `my-plugin/`) with
  an `index.js` file inside, then click **Refresh** in WhatsForge -> Plugins.

Example `my-plugin/index.js`:

```js
const { definePlugin } = require(\"@whatsforge/core\");

module.exports = definePlugin({
  id: \"my-plugin\",
  name: \"My custom plugin\",
  description: \"Adds a small tweak to WhatsApp Desktop.\",
  authors: [\"Me\"],
  version: \"1.0.0\",
  category: \"utility\",
  permissions: [\"ui\"],
  start(ctx) {
    ctx.log.info(\"my-plugin started\");
  }
});
```

ESM-style top-level `import ... from \"@whatsforge/core\"` and `export default`
are also normalized automatically for single-file plugins.
";

#[derive(Debug, Default, Serialize, Deserialize)]
struct SeededRegistry {
    #[serde(default)]
    seeded: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
struct PluginManifest {
    #[serde(default)]
    builtin: bool,
    #[serde(default)]
    entry: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiskPluginPayload {
    pub folder: String,
    pub origin: &'static str,
    pub hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn fnv1a_hex(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    state::write_atomic_bytes(path, bytes)
}

fn read_manifest(dir: &Path) -> Result<Option<PluginManifest>, String> {
    let path = dir.join("plugin.json");
    let Ok(meta) = std::fs::symlink_metadata(&path) else {
        return Ok(None);
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("plugin.json must be a regular file".into());
    }
    if meta.len() > 64_000 {
        return Err("plugin.json exceeds 64 KB".into());
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("cannot read plugin.json: {e}"))?;
    let parsed: PluginManifest =
        serde_json::from_str(&raw).map_err(|e| format!("invalid plugin.json: {e}"))?;
    Ok(Some(parsed))
}

/// Seeds preloaded first-party plugins into `plugins_dir`.
///
/// Folders deleted by the user stay deleted across upgrades (tracked in
/// `state_dir/seeded-plugins.json`). Existing `builtin: true` folders are
/// upgraded in place when shipped code changes without touching custom or
/// user-modified (`builtin: false`) plugins.
pub fn ensure_seeded(
    plugins_dir: &Path,
    state_dir: &Path,
    preloaded: &[PreloadedPlugin],
) -> Result<()> {
    std::fs::create_dir_all(plugins_dir)
        .with_context(|| format!("could not create plugins directory {}", plugins_dir.display()))?;
    std::fs::create_dir_all(state_dir)
        .with_context(|| format!("could not create state directory {}", state_dir.display()))?;

    let readme = plugins_dir.join("README.md");
    if !readme.exists() {
        let _ = write_atomic(&readme, PLUGINS_README.as_bytes());
    }

    let registry_path = state_dir.join(SEEDED_FILE);
    let mut seeded: HashSet<String> = if registry_path.exists() {
        std::fs::read_to_string(&registry_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<SeededRegistry>(&raw).ok())
            .map(|reg| reg.seeded.into_iter().collect())
            .unwrap_or_default()
    } else {
        HashSet::new()
    };

    let mut registry_dirty = !registry_path.exists();
    for item in preloaded {
        let target = plugins_dir.join(item.folder);
        let was_seeded = seeded.contains(item.folder);

        if !was_seeded && !target.exists() {
            std::fs::create_dir_all(&target)
                .with_context(|| format!("could not create {}", target.display()))?;
            write_atomic(&target.join("index.js"), item.code_js.as_bytes())
                .with_context(|| format!("could not write {}/index.js", item.folder))?;
            write_atomic(&target.join("plugin.json"), item.manifest_json.as_bytes())
                .with_context(|| format!("could not write {}/plugin.json", item.folder))?;
            seeded.insert(item.folder.to_string());
            registry_dirty = true;
            continue;
        }

        if target.is_dir() {
            if !was_seeded {
                seeded.insert(item.folder.to_string());
                registry_dirty = true;
            }
            if let Ok(Some(manifest)) = read_manifest(&target) {
                if manifest.builtin {
                    let index_path = target.join("index.js");
                    let manifest_path = target.join("plugin.json");
                    let same_code =
                        std::fs::read_to_string(&index_path).is_ok_and(|cur| cur == item.code_js);
                    let same_manifest = std::fs::read_to_string(&manifest_path)
                        .is_ok_and(|cur| cur == item.manifest_json);
                    if !same_code {
                        write_atomic(&index_path, item.code_js.as_bytes())
                            .with_context(|| format!("could not update {}/index.js", item.folder))?;
                    }
                    if !same_manifest {
                        write_atomic(&manifest_path, item.manifest_json.as_bytes())
                            .with_context(|| format!("could not update {}/plugin.json", item.folder))?;
                    }
                }
            }
        }
    }

    if registry_dirty {
        let mut sorted: Vec<String> = seeded.into_iter().collect();
        sorted.sort();
        let bytes = serde_json::to_vec_pretty(&SeededRegistry { seeded: sorted })?;
        write_atomic(&registry_path, &bytes)?;
    }
    Ok(())
}

pub fn ensure_default_seeded() -> Result<()> {
    ensure_seeded(&paths::plugins_dir(), &paths::state_dir(), PRELOADED_PLUGINS)
}

fn validate_entry_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || !name.ends_with(".js")
    {
        return Err(format!("invalid entry filename {name:?}; must be a local .js file"));
    }
    Ok(())
}

/// Normalizes common top-level ESM `import` from `@whatsforge/core` and `export default`
/// so custom plugins written with standard ES module syntax run directly inside the host sandbox.
pub fn normalize_custom_js(source: &str) -> String {
    let mut out = String::with_capacity(source.len() + 32);
    let mut chars = source;

    // Normalize line-oriented top-level import/export statements while keeping line counts close.
    while !chars.is_empty() {
        let trimmed = chars.trim_start_matches([' ', '\t', '\r', '\n']);
        let leading_len = chars.len() - trimmed.len();
        out.push_str(&chars[..leading_len]);
        chars = trimmed;
        if chars.is_empty() {
            break;
        }

        if chars.starts_with("import ") || chars.starts_with("import{") {
            if let Some(semi_or_end) = find_import_end(chars) {
                let stmt = &chars[..semi_or_end];
                if let Some(rewritten) = rewrite_core_import(stmt) {
                    out.push_str(&rewritten);
                    chars = &chars[semi_or_end..];
                    continue;
                }
            }
        }

        if let Some(rest) = chars.strip_prefix("export default ") {
            out.push_str("module.exports = ");
            chars = rest;
            continue;
        }
        if let Some(rest) = chars.strip_prefix("export default\t") {
            out.push_str("module.exports = ");
            chars = rest;
            continue;
        }

        match chars.find('\n') {
            Some(pos) => {
                out.push_str(&chars[..=pos]);
                chars = &chars[pos + 1..];
            }
            None => {
                out.push_str(chars);
                break;
            }
        }
    }

    out
}

fn find_import_end(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut quote: Option<u8> = None;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == q {
                let rest = &text[i + 1..];
                let ws_len = rest.len() - rest.trim_start_matches([' ', '\t']).len();
                let after = &rest[ws_len..];
                if after.starts_with(';') {
                    return Some(i + 1 + ws_len + 1);
                }
                return Some(i + 1);
            }
            i += 1;
            continue;
        }
        if b == b'"' || b == b'\'' {
            quote = Some(b);
        } else if b == b'\n' && !text[..i].contains('{') {
            return None;
        }
        i += 1;
    }
    None
}

fn rewrite_core_import(stmt: &str) -> Option<String> {
    let trimmed = stmt.trim().trim_end_matches(';').trim();
    let (head, spec) = trimmed.rsplit_once("from")?;
    let spec = spec.trim();
    if spec != "\"@whatsforge/core\"" && spec != "'@whatsforge/core'" {
        return None;
    }
    let binding = head.strip_prefix("import")?.trim();
    if let Some(inner) = binding.strip_prefix('{').and_then(|s| s.strip_suffix('}')) {
        let clean: Vec<String> = inner
            .split(',')
            .map(str::trim)
            .filter(|part| !part.is_empty())
            .map(|part| {
                let no_type = part.strip_prefix("type ").map(str::trim).unwrap_or(part);
                if let Some((orig, alias)) = no_type.split_once(" as ") {
                    format!("{}: {}", orig.trim(), alias.trim())
                } else {
                    no_type.to_string()
                }
            })
            .filter(|part| !part.is_empty())
            .collect();
        return Some(format!(
            "const {{ {} }} = require(\"@whatsforge/core\");",
            clean.join(", ")
        ));
    }
    if let Some(ns) = binding.strip_prefix("* as ") {
        return Some(format!(
            "const {} = require(\"@whatsforge/core\");",
            ns.trim()
        ));
    }
    if !binding.is_empty()
        && binding
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
    {
        return Some(format!("const {binding} = require(\"@whatsforge/core\");"));
    }
    None
}

pub fn discover_plugins(plugins_dir: &Path) -> Vec<DiskPluginPayload> {
    if let Err(err) = std::fs::create_dir_all(plugins_dir) {
        crate::log::error("plugins", format!("could not create plugins directory: {err}"));
        return Vec::new();
    }

    let Ok(entries) = std::fs::read_dir(plugins_dir) else {
        crate::log::warn("plugins", "could not read plugins directory");
        return Vec::new();
    };

    let mut dirs: Vec<(String, std::path::PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let folder = entry.file_name().to_string_lossy().into_owned();
            if folder.starts_with('.') || folder.starts_with('_') {
                return None;
            }
            let path = entry.path();
            let meta = std::fs::symlink_metadata(&path).ok()?;
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return None;
            }
            Some((folder, path))
        })
        .collect();
    dirs.sort_by(|a, b| a.0.cmp(&b.0));

    let mut total_bytes: u64 = 0;
    let mut payloads = Vec::new();

    for (folder, dir) in dirs {
        if payloads.len() >= MAX_PLUGIN_FOLDERS {
            crate::log::warn(
                "plugins",
                format!("ignored plugin {folder} after the {MAX_PLUGIN_FOLDERS}-folder limit"),
            );
            break;
        }

        let manifest = match read_manifest(&dir) {
            Ok(parsed) => parsed,
            Err(err) => {
                payloads.push(DiskPluginPayload {
                    folder,
                    origin: "custom",
                    hash: String::from("error"),
                    entry: None,
                    code: None,
                    error: Some(err),
                });
                continue;
            }
        };

        let is_builtin = manifest.as_ref().is_some_and(|m| m.builtin);
        let origin = if is_builtin { "builtin" } else { "custom" };

        let entry_name = if let Some(explicit) = manifest.and_then(|m| m.entry) {
            if let Err(err) = validate_entry_name(&explicit) {
                payloads.push(DiskPluginPayload {
                    folder,
                    origin,
                    hash: String::from("error"),
                    entry: None,
                    code: None,
                    error: Some(err),
                });
                continue;
            }
            explicit
        } else if dir.join("index.js").is_file() {
            "index.js".to_string()
        } else if dir.join("plugin.js").is_file() {
            "plugin.js".to_string()
        } else {
            payloads.push(DiskPluginPayload {
                folder,
                origin,
                hash: String::from("error"),
                entry: None,
                code: None,
                error: Some("no index.js or plugin.js found in plugin folder".into()),
            });
            continue;
        };

        let entry_path = dir.join(&entry_name);
        let Ok(meta) = std::fs::symlink_metadata(&entry_path) else {
            payloads.push(DiskPluginPayload {
                folder,
                origin,
                hash: String::from("error"),
                entry: Some(entry_name),
                code: None,
                error: Some("plugin entry file is missing".into()),
            });
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            payloads.push(DiskPluginPayload {
                folder,
                origin,
                hash: String::from("error"),
                entry: Some(entry_name),
                code: None,
                error: Some("plugin entry must be a regular file".into()),
            });
            continue;
        }
        if meta.len() > MAX_PLUGIN_BYTES
            || total_bytes.saturating_add(meta.len()) > MAX_PLUGIN_TOTAL_BYTES
        {
            payloads.push(DiskPluginPayload {
                folder,
                origin,
                hash: String::from("error"),
                entry: Some(entry_name),
                code: None,
                error: Some("plugin entry exceeds size budget".into()),
            });
            continue;
        }

        let Ok(raw) = std::fs::read_to_string(&entry_path) else {
            payloads.push(DiskPluginPayload {
                folder,
                origin,
                hash: String::from("error"),
                entry: Some(entry_name),
                code: None,
                error: Some("could not read plugin entry as UTF-8 text".into()),
            });
            continue;
        };

        total_bytes = total_bytes.saturating_add(meta.len());
        let code = if is_builtin {
            raw
        } else {
            normalize_custom_js(&raw)
        };
        let hash = fnv1a_hex(code.as_bytes());
        payloads.push(DiskPluginPayload {
            folder,
            origin,
            hash,
            entry: Some(entry_name),
            code: Some(code),
            error: None,
        });
    }

    payloads.sort_by(|a, b| {
        (a.origin != "builtin")
            .cmp(&(b.origin != "builtin"))
            .then_with(|| a.folder.cmp(&b.folder))
    });
    payloads
}

fn wrap_for_whatsapp(body: String, guarded_to_whatsapp: bool) -> String {
    if guarded_to_whatsapp {
        format!("if (location.hostname === 'web.whatsapp.com') {{\n{body}\n}}")
    } else {
        body
    }
}

/// Emits CSP-safe plugin registration scripts (metadata manifest, one script
/// literal per plugin factory, then a final commit call) so WhatsForge never
/// relies on `new Function` or `eval` inside WhatsApp Web.
pub fn build_plugin_scripts(plugins_dir: &Path, guarded_to_whatsapp: bool) -> Vec<String> {
    let payloads = discover_plugins(plugins_dir);
    let manifest: Vec<DiskPluginPayload> = payloads
        .iter()
        .map(|p| DiskPluginPayload {
            folder: p.folder.clone(),
            origin: p.origin,
            hash: p.hash.clone(),
            entry: p.entry.clone(),
            code: None,
            error: p.error.clone(),
        })
        .collect();
    let manifest_json = serde_json::to_string(&manifest).unwrap_or_else(|_| "[]".into());
    let mut scripts = Vec::with_capacity(payloads.len() + 2);

    scripts.push(wrap_for_whatsapp(
        format!(
            "(() => {{ globalThis[Symbol.for('whatsforge.disk_plugins_managed')] = true; globalThis[Symbol.for('whatsforge.disk_plugins_factories')] = Object.create(null); globalThis[Symbol.for('whatsforge.disk_plugins')] = {manifest_json}; }})()"
        ),
        guarded_to_whatsapp,
    ));

    for payload in &payloads {
        let Some(code) = &payload.code else {
            continue;
        };
        let folder_json = serde_json::to_string(&payload.folder).unwrap_or_else(|_| "\"\"".into());
        let entry = payload.entry.as_deref().unwrap_or("index.js");
        let source_url = format!("whatsforge-plugin/{}/{entry}", payload.folder)
            .replace(['\r', '\n'], "");
        let factory_script = format!(
            "(() => {{\nconst factories = globalThis[Symbol.for('whatsforge.disk_plugins_factories')];\nif (!factories) return;\nfactories[{folder_json}] = function(WhatsForge, definePlugin) {{\nreturn function(require, module, exports) {{\n\"use strict\";\n{code}\n}};\n}};\n}})();\n//# sourceURL={source_url}"
        );
        scripts.push(wrap_for_whatsapp(factory_script, guarded_to_whatsapp));
    }

    scripts.push(wrap_for_whatsapp(
        "(() => { const payloads = globalThis[Symbol.for('whatsforge.disk_plugins')] || []; const sync = globalThis[Symbol.for('whatsforge.disk_plugins.sync')]; if (typeof sync === 'function') sync(payloads); return payloads.length; })()".into(),
        guarded_to_whatsapp,
    ));

    scripts
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "whatsforge-plugins-test-{name}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn seeds_preloaded_plugins_respects_user_deletions_and_upgrades_builtins() {
        let root = temp_dir("seed");
        let plugins_dir = root.join("plugins");
        let state_dir = root.join("state");

        let v1 = [
            PreloadedPlugin {
                folder: "alpha",
                manifest_json: r#"{"folder":"alpha","builtin":true,"entry":"index.js","buildId":"111"}"#,
                code_js: "module.exports = { id: 'alpha', v: 1 };",
            },
            PreloadedPlugin {
                folder: "beta",
                manifest_json: r#"{"folder":"beta","builtin":true,"entry":"index.js","buildId":"111"}"#,
                code_js: "module.exports = { id: 'beta', v: 1 };",
            },
        ];

        ensure_seeded(&plugins_dir, &state_dir, &v1).unwrap();
        assert!(plugins_dir.join("README.md").is_file());
        assert!(plugins_dir.join("alpha/index.js").is_file());
        assert!(plugins_dir.join("beta/index.js").is_file());

        // User deletes beta, keeps alpha, modifies custom gamma
        std::fs::remove_dir_all(plugins_dir.join("beta")).unwrap();
        let custom = plugins_dir.join("gamma");
        std::fs::create_dir_all(&custom).unwrap();
        std::fs::write(custom.join("index.js"), "export default { id: 'gamma' };").unwrap();

        let v2 = [
            PreloadedPlugin {
                folder: "alpha",
                manifest_json: r#"{"folder":"alpha","builtin":true,"entry":"index.js","buildId":"222"}"#,
                code_js: "module.exports = { id: 'alpha', v: 2 };",
            },
            PreloadedPlugin {
                folder: "beta",
                manifest_json: r#"{"folder":"beta","builtin":true,"entry":"index.js","buildId":"222"}"#,
                code_js: "module.exports = { id: 'beta', v: 2 };",
            },
        ];
        ensure_seeded(&plugins_dir, &state_dir, &v2).unwrap();

        // Deleted built-in stays deleted; kept built-in upgrades cleanly; custom stays intact.
        assert!(!plugins_dir.join("beta").exists());
        assert_eq!(
            std::fs::read_to_string(plugins_dir.join("alpha/index.js")).unwrap(),
            "module.exports = { id: 'alpha', v: 2 };"
        );
        assert_eq!(
            std::fs::read_to_string(plugins_dir.join("gamma/index.js")).unwrap(),
            "export default { id: 'gamma' };"
        );

        let discovered = discover_plugins(&plugins_dir);
        assert_eq!(discovered.len(), 2);
        assert!(discovered[0].folder == "alpha" && discovered[0].origin == "builtin");
        assert!(discovered[1].folder == "gamma" && discovered[1].origin == "custom");
        assert!(discovered[1].code.as_deref().unwrap().contains("module.exports ="));

        // Deleting ALL remaining plugins keeps built-ins deleted on restart/refresh.
        std::fs::remove_dir_all(plugins_dir.join("alpha")).unwrap();
        std::fs::remove_dir_all(plugins_dir.join("gamma")).unwrap();
        ensure_seeded(&plugins_dir, &state_dir, &v2).unwrap();
        assert!(!plugins_dir.join("alpha").exists());
        assert!(!plugins_dir.join("beta").exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn builds_csp_safe_plugin_scripts_without_inline_code_payload() {
        let root = temp_dir("csp-scripts");
        let ok = root.join("good-plugin");
        std::fs::create_dir_all(&ok).unwrap();
        std::fs::write(ok.join("index.js"), "module.exports = { id: 'good-plugin' };").unwrap();

        let scripts = build_plugin_scripts(&root, true);
        assert_eq!(scripts.len(), 3);
        assert!(scripts[0].contains("whatsforge.disk_plugins_managed"));
        assert!(!scripts[0].contains("module.exports = { id: 'good-plugin' }"));
        assert!(scripts[1].contains("factories[\"good-plugin\"] = function(WhatsForge, definePlugin)"));
        assert!(scripts[1].contains("module.exports = { id: 'good-plugin' };"));
        assert!(scripts[1].contains("if (location.hostname === 'web.whatsapp.com')"));
        assert!(scripts[2].contains("whatsforge.disk_plugins.sync"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_path_traversal_entries_without_blocking_valid_plugins() {
        let root = temp_dir("traversal");
        let bad = root.join("bad-plugin");
        let good = root.join("good-plugin");
        std::fs::create_dir_all(&bad).unwrap();
        std::fs::create_dir_all(&good).unwrap();
        std::fs::write(bad.join("plugin.json"), r#"{"entry":"../secret.js"}"#).unwrap();
        std::fs::write(good.join("index.js"), "module.exports = { id: 'good' };").unwrap();

        let discovered = discover_plugins(&root);
        assert_eq!(discovered.len(), 2);
        assert!(discovered[0].error.is_some());
        assert_eq!(discovered[1].folder, "good-plugin");
        assert!(discovered[1].error.is_none());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn normalizes_esm_core_imports_and_export_default() {
        let input = "import { definePlugin, h as createEl } from '@whatsforge/core';\nexport default definePlugin({ id: 'x' });";
        let output = normalize_custom_js(input);
        assert!(output.contains("const { definePlugin, h: createEl } = require(\"@whatsforge/core\");"));
        assert!(output.contains("module.exports = definePlugin({ id: 'x' });"));
    }

    #[test]
    fn sorts_builtin_plugins_before_custom_plugins() {
        let root = temp_dir("order");
        let custom = root.join("00-custom-first");
        let builtin = root.join("zz-builtin-last");
        std::fs::create_dir_all(&custom).unwrap();
        std::fs::create_dir_all(&builtin).unwrap();
        std::fs::write(custom.join("index.js"), "module.exports = { id: 'c' };").unwrap();
        std::fs::write(builtin.join("plugin.json"), r#"{"builtin":true}"#).unwrap();
        std::fs::write(builtin.join("index.js"), "module.exports = { id: 'b' };").unwrap();

        let discovered = discover_plugins(&root);
        assert_eq!(discovered.len(), 2);
        assert_eq!(discovered[0].origin, "builtin");
        assert_eq!(discovered[0].folder, "zz-builtin-last");
        assert_eq!(discovered[1].origin, "custom");
        assert_eq!(discovered[1].folder, "00-custom-first");

        let _ = std::fs::remove_dir_all(&root);
    }
}
