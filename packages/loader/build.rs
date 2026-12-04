// Build glue, three jobs:
//
// 1. Embed the built core bundle and verify it against its stamped build id so
//    stale JavaScript can never silently ship into an installer build.
// 2. Base64 the logo once, at build time, for the installer's HTML.
// 3. Embed the icon and the manifest (per-monitor DPI, or the WebView2 window is
//    blurry on a scaled display) plus VERSIONINFO, which is what the UAC prompt
//    reads to describe us.
use std::path::{Path, PathBuf};
use std::{env, fs};

fn find(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

fn main() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let repo = manifest.parent().unwrap().parent().unwrap().to_path_buf();
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());

    let core = repo.join("packages/core/dist/whatsforge.js");
    let stamp = repo.join("packages/core/dist/build-id.txt");
    let stamped_build_id = verify_core(&core, &stamp);
    generate_preloaded_plugins(&repo, &out, &stamped_build_id);
    generate_discord_app(&repo, &out, &stamped_build_id);

    let logo = repo.join("assets/icons/whatsforge-128.png");
    let icon = repo.join("assets/icons/whatsforge.ico");
    let tray_rgba = repo.join("assets/icons/whatsforge-32.rgba");
    let window_rgba = repo.join("assets/icons/whatsforge-64.rgba");
    for path in [&logo, &icon, &tray_rgba, &window_rgba] {
        if !path.exists() {
            panic!("missing {} — run `node scripts/make-icons.mjs`", path.display());
        }
        println!("cargo:rerun-if-changed={}", path.display());
    }

    fs::write(out.join("logo.b64"), base64(&fs::read(&logo).unwrap())).unwrap();
    println!("cargo:rustc-env=WF_ICON={}", icon.display());
    println!("cargo:rustc-env=WF_TRAY_RGBA={}", tray_rgba.display());
    println!("cargo:rustc-env=WF_WINDOW_RGBA={}", window_rgba.display());

    let rc = write_resource_script(&out, &manifest, &icon);
    if let Err(err) = embed_resource::compile(&rc, embed_resource::NONE).manifest_required() {
        panic!("could not compile the win32 resources: {err:?}");
    }
}

fn verify_core(core: &Path, stamp: &Path) -> String {
    println!("cargo:rerun-if-changed={}", core.display());
    println!("cargo:rerun-if-changed={}", stamp.display());

    let source = fs::read(core).unwrap_or_else(|_| {
        panic!(
            "no core bundle at {} — run `pnpm build` before building the installer",
            core.display()
        )
    });
    let stamped = fs::read_to_string(stamp)
        .unwrap_or_else(|_| panic!("no build id at {}", stamp.display()))
        .trim()
        .to_string();

    // build.mjs stamps the id *into* the bundle, so the file on disk no longer
    // hashes to it. What can be checked is that the placeholder was replaced and
    // that the id in build-id.txt is the one baked into these exact bytes.
    if find(&source, b"__WF_BUILD_ID__") {
        panic!("core bundle still carries the unstamped __WF_BUILD_ID__ placeholder");
    }
    if stamped.len() != 12 || !stamped.chars().all(|c| c.is_ascii_hexdigit()) {
        panic!("build-id.txt does not look like a build id: {stamped:?}");
    }
    if !find(&source, stamped.as_bytes()) {
        panic!(
            "core bundle does not carry build id {stamped} — packages/core/dist is stale.\n\
             Run `pnpm build` and try again."
        );
    }

    println!("cargo:rustc-env=WF_CORE_PATH={}", core.display());
    println!("cargo:rustc-env=WF_CORE_BUILD_ID={stamped}");
    stamped
}

fn generate_discord_app(repo: &Path, out: &Path, salt_seed: &str) {
    println!("cargo:rerun-if-env-changed=WF_DISCORD_APP_ID");
    let secret_file = repo.join("kb/ops/discord-app-id");
    println!("cargo:rerun-if-changed={}", secret_file.display());

    let from_env = env::var("WF_DISCORD_APP_ID")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let from_file = fs::read_to_string(&secret_file).ok().and_then(|raw| {
        raw.lines()
            .map(str::trim)
            .find(|line| !line.is_empty() && !line.starts_with('#'))
            .map(ToString::to_string)
    });
    let chosen = from_env.or(from_file).filter(|id| {
        (17..=22).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
    });

    let dest = out.join("discord_app.rs");
    let Some(app_id) = chosen else {
        fs::write(
            &dest,
            "pub fn default_client_id() -> Option<String> {\n    None\n}\n",
        )
        .unwrap();
        return;
    };

    // Derive a deterministic build-time XOR key so no raw ASCII digit string for
    // the Client ID lives in source or plain `strings` scans of the binary.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in salt_seed.as_bytes().iter().chain(app_id.as_bytes()) {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    let key_bytes = hash.to_le_bytes();
    let masked: Vec<u8> = app_id
        .as_bytes()
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ key_bytes[i % key_bytes.len()] ^ ((i as u8).wrapping_mul(37).wrapping_add(0x5A)))
        .collect();

    let code = format!(
        "const MASK_KEY: [u8; 8] = {key_bytes:?};\n\
         const MASKED_APP_ID: &[u8] = &{masked:?};\n\
         pub fn default_client_id() -> Option<String> {{\n\
             let bytes: Vec<u8> = MASKED_APP_ID\n\
                 .iter()\n\
                 .enumerate()\n\
                 .map(|(i, b)| b ^ MASK_KEY[i % MASK_KEY.len()] ^ ((i as u8).wrapping_mul(37).wrapping_add(0x5A)))\n\
                 .collect();\n\
             String::from_utf8(bytes).ok()\n\
         }}\n"
    );
    fs::write(&dest, code).unwrap();
}

fn generate_preloaded_plugins(repo: &Path, out: &Path, expected_build_id: &str) {
    let plugins_dir = repo.join("packages/core/dist/plugins");
    println!("cargo:rerun-if-changed={}", plugins_dir.display());
    let dest = out.join("preloaded_plugins.rs");
    let is_release = env::var("PROFILE").as_deref() == Ok("release");

    if !plugins_dir.is_dir() {
        if is_release {
            panic!(
                "no built plugins at {} — run `pnpm build` before building release installer",
                plugins_dir.display()
            );
        }
        println!(
            "cargo:warning=no built plugins at {} yet; embedding empty list for debug/test build",
            plugins_dir.display()
        );
        fs::write(
            &dest,
            "#[derive(Debug, Clone, Copy)]\npub struct PreloadedPlugin {\n    pub folder: &'static str,\n    pub manifest_json: &'static str,\n    pub code_js: &'static str,\n}\npub const PRELOADED_PLUGINS: &[PreloadedPlugin] = &[];\n",
        )
        .unwrap();
        return;
    }

    let mut folders: Vec<(String, String, String)> = Vec::new();
    for entry in fs::read_dir(&plugins_dir).unwrap().flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let folder = entry.file_name().to_string_lossy().into_owned();
        let manifest_path = dir.join("plugin.json");
        let code_path = dir.join("index.js");
        if !manifest_path.is_file() || !code_path.is_file() {
            continue;
        }
        println!("cargo:rerun-if-changed={}", manifest_path.display());
        println!("cargo:rerun-if-changed={}", code_path.display());
        let manifest_json = fs::read_to_string(&manifest_path).unwrap();
        if !manifest_json.contains(expected_build_id) {
            if is_release {
                panic!(
                    "plugin manifest {} does not carry core build id {expected_build_id} — run `pnpm build`",
                    manifest_path.display()
                );
            }
            println!(
                "cargo:warning=plugin manifest {} is from an earlier core build; continuing debug/test build",
                manifest_path.display()
            );
        }
        let code_js = fs::read_to_string(&code_path).unwrap();
        folders.push((folder, manifest_json, code_js));
    }
    folders.sort_by(|a, b| a.0.cmp(&b.0));

    if folders.is_empty() && is_release {
        panic!("no preloaded plugins found in {}", plugins_dir.display());
    }

    let mut generated = String::from(
        "#[derive(Debug, Clone, Copy)]\npub struct PreloadedPlugin {\n    pub folder: &'static str,\n    pub manifest_json: &'static str,\n    pub code_js: &'static str,\n}\npub const PRELOADED_PLUGINS: &[PreloadedPlugin] = &[\n",
    );
    for (folder, manifest, code) in folders {
        generated.push_str(&format!(
            "    PreloadedPlugin {{\n        folder: {folder:?},\n        manifest_json: {manifest:?},\n        code_js: {code:?},\n    }},\n"
        ));
    }
    generated.push_str("];\n");
    fs::write(&dest, generated).unwrap();
}

fn write_resource_script(out: &Path, manifest_dir: &Path, icon: &Path) -> PathBuf {
    let manifest = manifest_dir.join("res/whatsforge.manifest");
    println!("cargo:rerun-if-changed={}", manifest.display());

    let version = env::var("CARGO_PKG_VERSION").unwrap();
    let mut parts = version.split('.').map(|p| p.parse::<u16>().unwrap_or(0));
    let (major, minor, patch) = (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    );

    // rc.exe treats a backslash in a string as an escape, so paths are doubled.
    let esc = |p: &Path| p.display().to_string().replace('\\', "\\\\");

    let rc = format!(
        r#"#include <winver.h>

1 ICON "{icon}"
1 24 "{manifest}"

VS_VERSION_INFO VERSIONINFO
FILEVERSION {major},{minor},{patch},0
PRODUCTVERSION {major},{minor},{patch},0
FILEFLAGSMASK 0x3fL
FILEFLAGS 0x0L
FILEOS 0x40004L
FILETYPE 0x1L
FILESUBTYPE 0x0L
BEGIN
    BLOCK "StringFileInfo"
    BEGIN
        BLOCK "040904b0"
        BEGIN
            VALUE "CompanyName", "WhatsForge"
            VALUE "FileDescription", "WhatsForge Setup"
            VALUE "FileVersion", "{version}"
            VALUE "InternalName", "whatsforge"
            VALUE "OriginalFilename", "whatsforge.exe"
            VALUE "ProductName", "WhatsForge"
            VALUE "ProductVersion", "{version}"
        END
    END
    BLOCK "VarFileInfo"
    BEGIN
        VALUE "Translation", 0x409, 1200
    END
END
"#,
        icon = esc(icon),
        manifest = esc(&manifest),
    );

    let path = out.join("whatsforge.rc");
    fs::write(&path, rc).unwrap();
    path
}

fn base64(bytes: &[u8]) -> String {
    const SET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = u32::from_be_bytes([0, b[0], b[1], b[2]]);
        out.push(SET[(n >> 18 & 63) as usize] as char);
        out.push(SET[(n >> 12 & 63) as usize] as char);
        out.push(if chunk.len() > 1 { SET[(n >> 6 & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { SET[(n & 63) as usize] as char } else { '=' });
    }
    out
}
