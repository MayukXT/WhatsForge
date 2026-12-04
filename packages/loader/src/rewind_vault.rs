//! Durable Windows storage for Rewind message history & deduplicated media.
//!
//! Stored under `%LOCALAPPDATA%\WhatsForge\rewind\` outside WhatsApp's WebView cache:
//! - `config.json`: storage limit (default 8 GB), media mode ("smart" | "full"), safety flag
//! - `records.jsonl`: saved message history & edit versions
//! - `media/<sha256>`: deduplicated saved attachments referenced by `mediaHash`

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{sha256, state};

const MAX_ARCHIVE_JSONL_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ARCHIVE_MEDIA_FILES: u32 = 100_000;
const MAX_ARCHIVE_MEDIA_BYTES: u64 = 512 * 1024 * 1024;

pub const DEFAULT_LIMIT_BYTES: u64 = 8 * 1024 * 1024 * 1024; // 8 GB
pub const DEFAULT_NORMAL_MEDIA_DAYS: u64 = 3;
const ARCHIVE_MAGIC_FULL: &[u8] = b"WFRW0001\n";
const ARCHIVE_MAGIC_TEXT: &[u8] = b"#WFRW-TEXT-1\n";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultConfig {
    #[serde(default = "default_limit")]
    pub limit_bytes: u64,
    #[serde(default = "default_media_mode")]
    pub media_mode: String,
    #[serde(default = "default_true")]
    pub never_auto_delete_protected: bool,
    #[serde(default = "default_normal_days")]
    pub normal_media_days: u64,
}

fn default_limit() -> u64 {
    DEFAULT_LIMIT_BYTES
}
fn default_media_mode() -> String {
    "smart".into()
}
fn default_true() -> bool {
    true
}
fn default_normal_days() -> u64 {
    DEFAULT_NORMAL_MEDIA_DAYS
}

impl Default for VaultConfig {
    fn default() -> Self {
        Self {
            limit_bytes: DEFAULT_LIMIT_BYTES,
            media_mode: "smart".into(),
            never_auto_delete_protected: true,
            normal_media_days: DEFAULT_NORMAL_MEDIA_DAYS,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultStats {
    pub used_bytes: u64,
    pub limit_bytes: u64,
    pub message_count: usize,
    pub protected_count: usize,
    pub media_count: usize,
    pub media_mode: String,
    pub never_auto_delete_protected: bool,
    pub normal_media_days: u64,
    pub warning_level: String,
}

struct VaultInner {
    loaded: bool,
    records: HashMap<String, Value>,
    appended_lines: usize,
    last_cleanup_ms: u64,
    config: VaultConfig,
}

pub struct RewindVault {
    dir: PathBuf,
    inner: Mutex<VaultInner>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_protected(record: &Value) -> bool {
    record.get("isDeleted").and_then(Value::as_bool) == Some(true)
        || record.get("isEdited").and_then(Value::as_bool) == Some(true)
        || record
            .get("revisions")
            .and_then(Value::as_array)
            .is_some_and(|r| r.len() > 1)
}

fn parse_id_parts(id: &str) -> Option<(&str, &str, &str)> {
    let mut parts = id.split('_');
    let from_me = parts.next()?;
    if from_me != "true" && from_me != "false" {
        return None;
    }
    let chat = parts.next()?;
    if !chat.contains('@') {
        return None;
    }
    let mid = parts.next()?;
    if mid.is_empty() {
        return None;
    }
    Some((from_me, chat, mid))
}

fn resolve_record_key<'a>(records: &'a HashMap<String, Value>, id: &str) -> Option<&'a str> {
    if let Some((k, _)) = records.get_key_value(id) {
        return Some(k.as_str());
    }
    let (from_me, chat, mid) = parse_id_parts(id)?;
    if mid.len() < 6 {
        return None;
    }
    records
        .iter()
        .filter_map(|(cand_key, val)| {
            let (c_from_me, c_chat, c_mid) = parse_id_parts(cand_key)?;
            if c_from_me != from_me || c_mid != mid {
                return None;
            }
            if chat.ends_with("@g.us") && c_chat != chat {
                return None;
            }
            let same_chat = c_chat == chat;
            let prot = is_protected(val);
            let revs = val.get("revisions").and_then(Value::as_array).map_or(0, Vec::len);
            let upd = val.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
            Some(((same_chat, prot, revs, upd), cand_key.as_str()))
        })
        .max_by_key(|(rank, _)| *rank)
        .map(|(_, key)| key)
}

fn record_media_hash(record: &Value) -> Option<&str> {
    record
        .get("attachment")
        .and_then(|a| a.get("mediaHash"))
        .and_then(Value::as_str)
        .filter(|h| is_valid_hash(h))
}

fn clear_media_hash(record: &mut Value) -> bool {
    let Some(att) = record.get_mut("attachment").and_then(Value::as_object_mut) else {
        return false;
    };
    att.remove("mediaHash").is_some()
}

fn merge_record(existing: Option<&Value>, incoming: &Value) -> Value {
    let Some(base) = existing.and_then(Value::as_object) else {
        let mut copy = incoming.clone();
        if let Some(obj) = copy.as_object_mut() {
            if let Some(att) = obj.get_mut("attachment").and_then(Value::as_object_mut) {
                att.remove("blobBase64");
            }
        }
        return copy;
    };
    let Some(next) = incoming.as_object() else {
        return existing.unwrap().clone();
    };

    let mut out = base.clone();
    let existing_revs = base
        .get("revisions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let incoming_revs = next
        .get("revisions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let incoming_edited = next.get("isEdited").and_then(Value::as_bool) == Some(true);
    let revs = merge_revision_arrays(&existing_revs, &incoming_revs, incoming_edited);

    if let Some(first_text) = revs.first().and_then(|r| r.get("text")).and_then(Value::as_str) {
        out.insert("originalText".into(), Value::String(first_text.to_string()));
    }
    if let Some(last_text) = revs.last().and_then(|r| r.get("text")).and_then(Value::as_str) {
        out.insert("currentText".into(), Value::String(last_text.to_string()));
    }
    out.insert("revisions".into(), Value::Array(revs));

    let is_del = base.get("isDeleted").and_then(Value::as_bool) == Some(true)
        || next.get("isDeleted").and_then(Value::as_bool) == Some(true);
    let is_ed = base.get("isEdited").and_then(Value::as_bool) == Some(true)
        || incoming_edited
        || out.get("revisions").and_then(Value::as_array).is_some_and(|r| r.len() > 1);
    out.insert("isDeleted".into(), Value::Bool(is_del));
    out.insert("isEdited".into(), Value::Bool(is_ed));

    if let Some(deleted_at) = base.get("deletedAt").or_else(|| next.get("deletedAt")) {
        out.insert("deletedAt".into(), deleted_at.clone());
    }
    let b_upd = base.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
    let n_upd = next.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
    out.insert("updatedAt".into(), Value::Number(b_upd.max(n_upd).into()));

    // Merge attachment metadata while keeping recovery descriptor and deduplicated media hash.
    if let Some(next_att) = next.get("attachment").and_then(Value::as_object) {
        let mut att = out
            .get("attachment")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        for (k, v) in next_att {
            if k == "blobBase64" {
                continue;
            }
            if k == "mediaHash" && att.contains_key("mediaHash") && !v.as_str().is_some_and(is_valid_hash) {
                continue;
            }
            att.insert(k.clone(), v.clone());
        }
        out.insert("attachment".into(), Value::Object(att));
    }

    Value::Object(out)
}

fn rev_text(v: &Value) -> &str {
    v.get("text").and_then(Value::as_str).unwrap_or("")
}

fn rev_ts(v: &Value) -> u64 {
    v.get("timestamp").and_then(Value::as_u64).unwrap_or(0)
}

fn is_ordered_subsequence(haystack: &[Value], needle: &[Value]) -> bool {
    if needle.is_empty() {
        return true;
    }
    if needle.len() > haystack.len() {
        return false;
    }
    let mut hi = 0usize;
    for n in needle {
        let nt = rev_text(n);
        let nts = rev_ts(n);
        let mut found = false;
        while hi < haystack.len() {
            let h = &haystack[hi];
            hi += 1;
            if rev_text(h) == nt && (nts == 0 || rev_ts(h) == 0 || rev_ts(h) == nts) {
                found = true;
                break;
            }
        }
        if !found {
            return false;
        }
    }
    true
}

fn merge_revision_arrays(existing: &[Value], incoming: &[Value], incoming_edited: bool) -> Vec<Value> {
    if existing.is_empty() {
        return incoming.to_vec();
    }
    if incoming.is_empty() || is_ordered_subsequence(existing, incoming) {
        return existing.to_vec();
    }
    let mut overlap = 0;
    let max_k = existing.len().min(incoming.len());
    for k in (1..=max_k).rev() {
        let offset = existing.len() - k;
        if (0..k).all(|i| rev_text(&existing[offset + i]) == rev_text(&incoming[i])) {
            overlap = k;
            break;
        }
    }
    if overlap == 0
        && !incoming_edited
        && incoming.len() == 1
        && existing.iter().any(|r| rev_text(r) == rev_text(&incoming[0]))
    {
        return existing.to_vec();
    }
    let mut merged = existing.to_vec();
    for rev in &incoming[overlap..] {
        if merged.last().is_none_or(|last| rev_text(last) != rev_text(rev)) {
            merged.push(rev.clone());
        }
    }
    if merged.len() > 2 && merged[1..].iter().all(|r| rev_ts(r) > 0) {
        merged[1..].sort_by_key(rev_ts);
        let mut deduped: Vec<Value> = Vec::with_capacity(merged.len());
        for rev in merged {
            if deduped
                .last()
                .is_none_or(|last| rev_text(last) != rev_text(&rev))
            {
                deduped.push(rev);
            }
        }
        return deduped;
    }
    merged
}

impl RewindVault {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            inner: Mutex::new(VaultInner {
                loaded: false,
                records: HashMap::new(),
                appended_lines: 0,
                last_cleanup_ms: 0,
                config: VaultConfig::default(),
            }),
        }
    }

    fn media_dir(&self) -> PathBuf {
        self.dir.join("media")
    }

    fn records_path(&self) -> PathBuf {
        self.dir.join("records.jsonl")
    }

    fn config_path(&self) -> PathBuf {
        self.dir.join("config.json")
    }

    fn ensure_loaded(&self, inner: &mut VaultInner) -> Result<()> {
        if inner.loaded {
            return Ok(());
        }
        fs::create_dir_all(self.media_dir())
            .with_context(|| format!("could not create {}", self.dir.display()))?;
        if let Ok(raw) = fs::read_to_string(self.config_path()) {
            if let Ok(cfg) = serde_json::from_str::<VaultConfig>(&raw) {
                inner.config = cfg;
            }
        }
        let path = self.records_path();
        if path.is_file() {
            let file = File::open(&path)?;
            for line in BufReader::new(file).lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                    if let Some(id) = val.get("id").and_then(Value::as_str).map(str::to_string) {
                        let merged = merge_record(inner.records.get(&id), &val);
                        inner.records.insert(id, merged);
                        inner.appended_lines += 1;
                    }
                }
            }
        }
        inner.loaded = true;
        Ok(())
    }

    fn rewrite_records(&self, inner: &mut VaultInner) -> Result<()> {
        let mut out = String::new();
        for rec in inner.records.values() {
            if let Ok(line) = serde_json::to_string(rec) {
                out.push_str(&line);
                out.push('\n');
            }
        }
        state::write_atomic_bytes(&self.records_path(), out.as_bytes())?;
        inner.appended_lines = inner.records.len();
        Ok(())
    }

    fn append_record(&self, inner: &mut VaultInner, record: &Value) -> Result<()> {
        let line = serde_json::to_string(record)?;
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.records_path())?;
        writeln!(file, "{line}")?;
        inner.appended_lines += 1;
        if inner.appended_lines > inner.records.len().saturating_add(500).max(1000) {
            self.rewrite_records(inner)?;
        }
        Ok(())
    }

    fn prune_unreferenced_media(&self, inner: &VaultInner) {
        let referenced: HashSet<&str> = inner
            .records
            .values()
            .filter_map(record_media_hash)
            .collect();
        let Ok(entries) = fs::read_dir(self.media_dir()) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if is_valid_hash(name) && !referenced.contains(name) {
                let _ = fs::remove_file(path);
            }
        }
    }

    fn compute_stats_locked(&self, inner: &VaultInner) -> VaultStats {
        let records_bytes = fs::metadata(self.records_path()).map(|m| m.len()).unwrap_or(0);
        let mut media_bytes = 0u64;
        let mut media_count = 0usize;
        if let Ok(entries) = fs::read_dir(self.media_dir()) {
            for entry in entries.flatten() {
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        media_bytes = media_bytes.saturating_add(meta.len());
                        media_count += 1;
                    }
                }
            }
        }
        let used_bytes = records_bytes.saturating_add(media_bytes);
        let protected_count = inner.records.values().filter(|r| is_protected(r)).count();
        let limit = inner.config.limit_bytes;
        let warning_level = if limit == 0 {
            "none"
        } else if used_bytes >= limit {
            "full"
        } else if used_bytes.saturating_mul(100) >= limit.saturating_mul(95) {
            "95"
        } else if used_bytes.saturating_mul(100) >= limit.saturating_mul(80) {
            "80"
        } else {
            "none"
        };
        VaultStats {
            used_bytes,
            limit_bytes: limit,
            message_count: inner.records.len(),
            protected_count,
            media_count,
            media_mode: inner.config.media_mode.clone(),
            never_auto_delete_protected: inner.config.never_auto_delete_protected,
            normal_media_days: inner.config.normal_media_days,
            warning_level: warning_level.into(),
        }
    }

    fn count_media_refs(inner: &VaultInner) -> HashMap<String, usize> {
        let mut refs = HashMap::new();
        for r in inner.records.values() {
            if let Some(h) = record_media_hash(r) {
                *refs.entry(h.to_string()).or_insert(0) += 1;
            }
        }
        refs
    }

    fn strip_media_until_limit(
        &self,
        inner: &mut VaultInner,
        limit: u64,
        include_protected: bool,
    ) -> Result<()> {
        let mut hash_refs = Self::count_media_refs(inner);
        let mut est_used = self.compute_stats_locked(inner).used_bytes;
        let mut media_ids: Vec<(u64, String)> = inner
            .records
            .iter()
            .filter(|(_, r)| (include_protected || !is_protected(r)) && record_media_hash(r).is_some())
            .map(|(id, r)| (r.get("updatedAt").and_then(Value::as_u64).unwrap_or(0), id.clone()))
            .collect();
        media_ids.sort_by_key(|a| a.0);

        let mut modified = false;
        for (_, id) in media_ids {
            if est_used <= limit {
                break;
            }
            let Some(rec) = inner.records.get_mut(&id) else {
                continue;
            };
            let hash_opt = record_media_hash(rec).map(str::to_string);
            if clear_media_hash(rec) {
                modified = true;
                if let Some(hash) = hash_opt {
                    if let Some(count) = hash_refs.get_mut(&hash) {
                        *count = count.saturating_sub(1);
                        if *count == 0 {
                            let blob_bytes = fs::metadata(self.media_dir().join(&hash))
                                .map(|m| m.len())
                                .unwrap_or(0);
                            est_used = est_used.saturating_sub(blob_bytes);
                        }
                    }
                }
            }
        }
        if modified {
            self.rewrite_records(inner)?;
            self.prune_unreferenced_media(inner);
        }
        Ok(())
    }

    fn run_cleanup(&self, inner: &mut VaultInner, now: u64) -> Result<()> {
        inner.last_cleanup_ms = now;
        let mut modified = false;

        // Tier 1: In Smart mode, drop duplicate media files from older untouched messages
        // past the Delete-for-Everyone window (keeping text & recovery details intact).
        if inner.config.media_mode != "full" {
            let cutoff = now.saturating_sub(inner.config.normal_media_days * 86_400_000);
            for rec in inner.records.values_mut() {
                if is_protected(rec) {
                    continue;
                }
                let updated = rec.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
                if updated > 0 && updated < cutoff && clear_media_hash(rec) {
                    modified = true;
                }
            }
        }
        if modified {
            self.rewrite_records(inner)?;
            self.prune_unreferenced_media(inner);
        }

        let limit = inner.config.limit_bytes;
        if limit == 0 || self.compute_stats_locked(inner).used_bytes <= limit {
            return Ok(());
        }

        // Tier 2: Drop remaining non-protected media (oldest first), then non-protected rows.
        self.strip_media_until_limit(inner, limit, false)?;
        if self.compute_stats_locked(inner).used_bytes <= limit {
            return Ok(());
        }

        let mut normal_ids: Vec<(u64, String)> = inner
            .records
            .iter()
            .filter(|(_, r)| !is_protected(r))
            .map(|(id, r)| (r.get("updatedAt").and_then(Value::as_u64).unwrap_or(0), id.clone()))
            .collect();
        normal_ids.sort_by_key(|a| a.0);
        let mut rows_modified = false;
        for (_, id) in normal_ids {
            inner.records.remove(&id);
            rows_modified = true;
            if inner.records.len().is_multiple_of(16) {
                self.rewrite_records(inner)?;
                rows_modified = false;
                if self.compute_stats_locked(inner).used_bytes <= limit {
                    self.prune_unreferenced_media(inner);
                    return Ok(());
                }
            }
        }
        if rows_modified {
            self.rewrite_records(inner)?;
            self.prune_unreferenced_media(inner);
        }
        if self.compute_stats_locked(inner).used_bytes <= limit || inner.config.never_auto_delete_protected {
            return Ok(());
        }

        // Only if the user explicitly turned OFF protection: trim oldest protected media first, then rows.
        self.strip_media_until_limit(inner, limit, true)?;
        if self.compute_stats_locked(inner).used_bytes <= limit {
            return Ok(());
        }

        let mut prot_hash_refs = Self::count_media_refs(inner);
        let mut protected_ids: Vec<(u64, String)> = inner
            .records
            .iter()
            .map(|(id, r)| (r.get("updatedAt").and_then(Value::as_u64).unwrap_or(0), id.clone()))
            .collect();
        protected_ids.sort_by_key(|a| a.0);
        let mut row_est_used = self.compute_stats_locked(inner).used_bytes;
        let mut dropped_any = false;
        let mut remaining_after_batch = Vec::new();
        for (ts, id) in protected_ids {
            if row_est_used <= limit {
                remaining_after_batch.push((ts, id));
                continue;
            }
            if let Some(removed) = inner.records.remove(&id) {
                dropped_any = true;
                let line_len = serde_json::to_string(&removed)
                    .map(|s| s.len() as u64 + 1)
                    .unwrap_or(0);
                row_est_used = row_est_used.saturating_sub(line_len);
                if let Some(hash) = record_media_hash(&removed) {
                    if let Some(count) = prot_hash_refs.get_mut(hash) {
                        *count = count.saturating_sub(1);
                        if *count == 0 {
                            let blob_bytes = fs::metadata(self.media_dir().join(hash))
                                .map(|m| m.len())
                                .unwrap_or(0);
                            row_est_used = row_est_used.saturating_sub(blob_bytes);
                        }
                    }
                }
            }
        }
        if dropped_any {
            self.rewrite_records(inner)?;
            self.prune_unreferenced_media(inner);
        }
        for (_, id) in remaining_after_batch {
            if self.compute_stats_locked(inner).used_bytes <= limit {
                break;
            }
            inner.records.remove(&id);
            self.rewrite_records(inner)?;
            self.prune_unreferenced_media(inner);
        }
        Ok(())
    }

    fn insert_payload_locked(&self, inner: &mut VaultInner, payload: &Value) -> Result<Value> {
        let Some(id) = payload.get("id").and_then(Value::as_str).map(str::to_string) else {
            bail!("missing message id");
        };

        let mut incoming = payload.clone();
        if let Some(b64) = incoming
            .get("attachment")
            .and_then(|a| a.get("blobBase64"))
            .and_then(Value::as_str)
            .map(str::to_string)
        {
            if let Ok(raw) = decode_base64(&b64) {
                if !raw.is_empty() {
                    let hash = sha256::sha256_hex(&raw);
                    let media_path = self.media_dir().join(&hash);
                    if !media_path.is_file() {
                        state::write_atomic_bytes(&media_path, &raw)?;
                    }
                    if let Some(att) = incoming
                        .get_mut("attachment")
                        .and_then(Value::as_object_mut)
                    {
                        att.insert("mediaHash".into(), Value::String(hash));
                    }
                }
            }
        }

        let merged = merge_record(inner.records.get(&id), &incoming);
        inner.records.insert(id, merged.clone());
        Ok(merged)
    }

    pub fn save_record(&self, payload: &Value) -> Result<VaultStats> {
        let mut inner = self.inner.lock().unwrap();
        self.ensure_loaded(&mut inner)?;
        let merged = self.insert_payload_locked(&mut inner, payload)?;
        self.append_record(&mut inner, &merged)?;

        let now = now_ms();
        let old_media_due = inner.config.media_mode != "full"
            && !is_protected(&merged)
            && record_media_hash(&merged).is_some()
            && merged
                .get("updatedAt")
                .and_then(Value::as_u64)
                .is_some_and(|u| {
                    u > 0 && u < now.saturating_sub(inner.config.normal_media_days * 86_400_000)
                });
        if inner.last_cleanup_ms == 0
            || now.saturating_sub(inner.last_cleanup_ms) >= 10_000
            || old_media_due
        {
            self.run_cleanup(&mut inner, now)?;
        }
        Ok(self.compute_stats_locked(&inner))
    }

    pub fn save_batch(&self, items: &[Value]) -> Result<VaultStats> {
        let mut inner = self.inner.lock().unwrap();
        self.ensure_loaded(&mut inner)?;
        if items.is_empty() {
            return Ok(self.compute_stats_locked(&inner));
        }

        let prev_appended_lines = inner.appended_lines;
        let mut undo: Vec<(String, Option<Value>)> = Vec::new();
        let mut touched: HashSet<String> = HashSet::new();

        let result: Result<VaultStats> = (|| {
            let mut lines = String::new();
            let mut written = 0usize;
            for payload in items {
                let Some(id) = payload.get("id").and_then(Value::as_str).map(str::to_string) else {
                    continue;
                };
                if touched.insert(id.clone()) {
                    let prev = inner.records.get(&id).cloned();
                    undo.push((id, prev));
                }
                let merged = self.insert_payload_locked(&mut inner, payload)?;
                if let Ok(line) = serde_json::to_string(&merged) {
                    lines.push_str(&line);
                    lines.push('\n');
                    written += 1;
                }
            }
            if written > 0 {
                inner.appended_lines += written;
                if inner.appended_lines > inner.records.len().saturating_add(500).max(1000) {
                    self.rewrite_records(&mut inner)?;
                } else {
                    let mut file = OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(self.records_path())?;
                    file.write_all(lines.as_bytes())?;
                }
            }
            self.run_cleanup(&mut inner, now_ms())?;
            Ok(self.compute_stats_locked(&inner))
        })();

        if result.is_err() {
            for (id, prev) in undo.into_iter().rev() {
                match prev {
                    Some(v) => {
                        inner.records.insert(id, v);
                    }
                    None => {
                        inner.records.remove(&id);
                    }
                }
            }
            inner.appended_lines = prev_appended_lines;
        }
        result
    }

    pub fn list_protected(&self) -> Result<Vec<Value>> {
        let mut inner = self.inner.lock().unwrap();
        self.ensure_loaded(&mut inner)?;
        let mut out: Vec<Value> = inner
            .records
            .values()
            .filter(|rec| is_protected(rec))
            .cloned()
            .collect();
        out.sort_by(|a, b| {
            let ta = a.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
            let tb = b.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
            tb.cmp(&ta)
        });
        Ok(out)
    }

    pub fn read_record(&self, id: &str) -> Result<Option<Value>> {
        let mut inner = self.inner.lock().unwrap();
        self.ensure_loaded(&mut inner)?;
        let Some(matched_key) = resolve_record_key(&inner.records, id).map(str::to_string) else {
            return Ok(None);
        };
        let Some(mut rec) = inner.records.get(&matched_key).cloned() else {
            return Ok(None);
        };
        if let Some(hash) = record_media_hash(&rec).map(str::to_string) {
            let media_path = self.media_dir().join(&hash);
            if let Ok(bytes) = fs::read(media_path) {
                let encoded = encode_base64(&bytes);
                if let Some(att) = rec.get_mut("attachment").and_then(Value::as_object_mut) {
                    att.insert("blobBase64".into(), Value::String(encoded));
                }
            }
        }
        Ok(Some(rec))
    }

    pub fn stats(&self) -> Result<VaultStats> {
        let mut inner = self.inner.lock().unwrap();
        self.ensure_loaded(&mut inner)?;
        Ok(self.compute_stats_locked(&inner))
    }

    pub fn update_config(&self, patch: &Value) -> Result<VaultStats> {
        let mut inner = self.inner.lock().unwrap();
        self.ensure_loaded(&mut inner)?;
        if let Some(limit) = patch.get("limitBytes").and_then(Value::as_u64) {
            inner.config.limit_bytes = limit;
        }
        if let Some(mode) = patch.get("mediaMode").and_then(Value::as_str) {
            if matches!(mode, "smart" | "full") {
                inner.config.media_mode = mode.into();
            }
        }
        if let Some(protect) = patch.get("neverAutoDeleteProtected").and_then(Value::as_bool) {
            inner.config.never_auto_delete_protected = protect;
        }
        if let Some(days) = patch.get("normalMediaDays").and_then(Value::as_u64) {
            inner.config.normal_media_days = days.clamp(1, 30);
        }
        let cfg_bytes = serde_json::to_vec_pretty(&inner.config)?;
        state::write_atomic_bytes(&self.config_path(), &cfg_bytes)?;
        self.run_cleanup(&mut inner, now_ms())?;
        Ok(self.compute_stats_locked(&inner))
    }

    pub fn export_archive(&self, dest: &Path, include_media: bool) -> Result<Value> {
        let mut inner = self.inner.lock().unwrap();
        self.ensure_loaded(&mut inner)?;
        let tmp_dest = state::unique_temp_path(dest);
        let mut writer = BufWriter::new(
            File::create(&tmp_dest)
                .with_context(|| format!("could not create {}", tmp_dest.display()))?,
        );

        let write_result: Result<Value> = (|| {
            let mut jsonl = Vec::new();
            for rec in inner.records.values() {
                let mut copy = rec.clone();
                if !include_media {
                    clear_media_hash(&mut copy);
                }
                serde_json::to_writer(&mut jsonl, &copy)?;
                jsonl.push(b'\n');
            }

            if !include_media {
                writer.write_all(ARCHIVE_MAGIC_TEXT)?;
                writer.write_all(&jsonl)?;
                writer.flush()?;
                let file = writer
                    .into_inner()
                    .map_err(|e| anyhow::anyhow!("flush failed: {}", e.error()))?;
                file.sync_all()?;
                return Ok(json!({
                    "messages": inner.records.len(),
                    "mediaFiles": 0
                }));
            }

            let hashes: Vec<String> = inner
                .records
                .values()
                .filter_map(record_media_hash)
                .map(str::to_string)
                .collect::<HashSet<_>>()
                .into_iter()
                .filter(|h| self.media_dir().join(h).is_file())
                .collect();

            writer.write_all(ARCHIVE_MAGIC_FULL)?;
            writer.write_all(&(jsonl.len() as u64).to_le_bytes())?;
            writer.write_all(&jsonl)?;
            writer.write_all(&(hashes.len() as u32).to_le_bytes())?;

            for hash in &hashes {
                let path = self.media_dir().join(hash);
                let size = fs::metadata(&path)?.len();
                let h_bytes = hash.as_bytes();
                writer.write_all(&(h_bytes.len() as u32).to_le_bytes())?;
                writer.write_all(h_bytes)?;
                writer.write_all(&size.to_le_bytes())?;
                std::io::copy(&mut File::open(path)?, &mut writer)?;
            }
            writer.flush()?;
            let file = writer
                .into_inner()
                .map_err(|e| anyhow::anyhow!("flush failed: {}", e.error()))?;
            file.sync_all()?;
            Ok(json!({
                "messages": inner.records.len(),
                "mediaFiles": hashes.len()
            }))
        })();

        match write_result {
            Ok(summary) => {
                if let Err(err) = state::replace_file(&tmp_dest, dest) {
                    let _ = fs::remove_file(&tmp_dest);
                    return Err(err);
                }
                Ok(summary)
            }
            Err(err) => {
                let _ = fs::remove_file(&tmp_dest);
                Err(err)
            }
        }
    }

    pub fn import_archive(&self, src: &Path) -> Result<Value> {
        let mut inner = self.inner.lock().unwrap();
        self.ensure_loaded(&mut inner)?;
        let file = File::open(src).with_context(|| format!("could not open {}", src.display()))?;
        let file_len = file.metadata().map(|m| m.len()).unwrap_or(u64::MAX);
        let mut reader = BufReader::new(file);

        let mut head = [0u8; 9];
        reader.read_exact(&mut head).context("backup file is empty or invalid")?;
        let mut imported_messages = 0usize;
        let mut imported_media = 0usize;

        let jsonl_bytes = if &head == ARCHIVE_MAGIC_FULL {
            let mut len_buf = [0u8; 8];
            reader.read_exact(&mut len_buf)?;
            let raw_jsonl_len = u64::from_le_bytes(len_buf);
            if raw_jsonl_len > MAX_ARCHIVE_JSONL_BYTES || raw_jsonl_len > file_len {
                bail!("backup header claims invalid text size ({raw_jsonl_len} bytes)");
            }
            let jsonl_len = usize::try_from(raw_jsonl_len).context("backup text size overflows usize")?;
            let mut data = vec![0u8; jsonl_len];
            reader.read_exact(&mut data)?;

            let mut count_buf = [0u8; 4];
            reader.read_exact(&mut count_buf)?;
            let count = u32::from_le_bytes(count_buf);
            if count > MAX_ARCHIVE_MEDIA_FILES {
                bail!("backup header claims too many media files ({count})");
            }
            for _ in 0..count {
                let mut hlen_buf = [0u8; 4];
                reader.read_exact(&mut hlen_buf)?;
                let hlen = u32::from_le_bytes(hlen_buf) as usize;
                if hlen != 64 {
                    bail!("invalid media hash length ({hlen}) in backup");
                }
                let mut hbytes = vec![0u8; hlen];
                reader.read_exact(&mut hbytes)?;
                let hash = String::from_utf8(hbytes).context("invalid media name in backup")?;
                let mut sz_buf = [0u8; 8];
                reader.read_exact(&mut sz_buf)?;
                let size = u64::from_le_bytes(sz_buf);
                if size > MAX_ARCHIVE_MEDIA_BYTES || size > file_len {
                    bail!("backup media blob size ({size} bytes) exceeds allowed bounds");
                }
                let size_usize = usize::try_from(size).context("media blob size overflows usize")?;
                let mut media_bytes = vec![0u8; size_usize];
                reader.read_exact(&mut media_bytes)?;
                if is_valid_hash(&hash) && sha256::sha256_hex(&media_bytes) == hash {
                    let target = self.media_dir().join(&hash);
                    if !target.is_file() {
                        state::write_atomic_bytes(&target, &media_bytes)?;
                        imported_media += 1;
                    }
                }
            }
            data
        } else {
            let mut rest = Vec::new();
            rest.extend_from_slice(&head);
            reader.read_to_end(&mut rest)?;
            if let Some(stripped) = rest.strip_prefix(ARCHIVE_MAGIC_TEXT) {
                stripped.to_vec()
            } else {
                rest
            }
        };

        for line in BufReader::new(jsonl_bytes.as_slice()).lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            let Some(id) = val.get("id").and_then(Value::as_str).map(str::to_string) else {
                continue;
            };
            let merged = merge_record(inner.records.get(&id), &val);
            inner.records.insert(id, merged);
            imported_messages += 1;
        }
        self.rewrite_records(&mut inner)?;
        let stats = self.compute_stats_locked(&inner);
        Ok(json!({
            "importedMessages": imported_messages,
            "importedMedia": imported_media,
            "stats": stats
        }))
    }
}

pub fn handle_rpc(vault: &RewindVault, raw_payload: &str) -> Value {
    let Ok(req) = serde_json::from_str::<Value>(raw_payload) else {
        return json!({ "ok": false, "error": "Invalid backup request." });
    };
    let op = req.get("op").and_then(Value::as_str).unwrap_or("");
    match op {
        "saveRecord" => match req.get("record") {
            Some(rec) => match vault.save_record(rec) {
                Ok(stats) => json!({ "ok": true, "stats": stats }),
                Err(err) => json!({ "ok": false, "error": format!("{err}") }),
            },
            None => json!({ "ok": false, "error": "Missing record." }),
        },
        "saveBatch" => match req.get("records").and_then(Value::as_array) {
            Some(items) => match vault.save_batch(items) {
                Ok(stats) => json!({ "ok": true, "stats": stats }),
                Err(err) => json!({ "ok": false, "error": format!("{err}") }),
            },
            None => json!({ "ok": false, "error": "Missing records." }),
        },
        "listProtected" => match vault.list_protected() {
            Ok(records) => json!({ "ok": true, "records": records }),
            Err(err) => json!({ "ok": false, "error": format!("{err}") }),
        },
        "readRecord" => {
            let id = req.get("id").and_then(Value::as_str).unwrap_or("");
            match vault.read_record(id) {
                Ok(record) => json!({ "ok": true, "record": record }),
                Err(err) => json!({ "ok": false, "error": format!("{err}") }),
            }
        }
        "stats" => match vault.stats() {
            Ok(stats) => json!({ "ok": true, "stats": stats }),
            Err(err) => json!({ "ok": false, "error": format!("{err}") }),
        },
        "updateConfig" => match req.get("config") {
            Some(cfg) => match vault.update_config(cfg) {
                Ok(stats) => json!({ "ok": true, "stats": stats }),
                Err(err) => json!({ "ok": false, "error": format!("{err}") }),
            },
            None => json!({ "ok": false, "error": "Missing config." }),
        },
        "export" => {
            let include_media = req.get("includeMedia").and_then(Value::as_bool) == Some(true);
            let default_name = if include_media {
                "whatsforge-rewind-full.wfrw"
            } else {
                "whatsforge-rewind-history.wfrw"
            };
            let Some(path) = crate::win::pick_save_file(
                "Back up Rewind history",
                default_name,
                "WhatsForge Rewind Backup",
                "*.wfrw",
                "wfrw",
            ) else {
                return json!({ "ok": false, "cancelled": true });
            };
            match vault.export_archive(&path, include_media) {
                Ok(summary) => json!({ "ok": true, "summary": summary }),
                Err(err) => json!({ "ok": false, "error": format!("{err}") }),
            }
        }
        "import" => {
            let Some(path) = crate::win::pick_open_file(
                "Restore Rewind backup",
                "WhatsForge Rewind Backup",
                "*.wfrw;*.jsonl",
            ) else {
                return json!({ "ok": false, "cancelled": true });
            };
            match vault.import_archive(&path) {
                Ok(summary) => json!({ "ok": true, "summary": summary }),
                Err(err) => json!({ "ok": false, "error": format!("{err}") }),
            }
        }
        _ => json!({ "ok": false, "error": "Unknown operation." }),
    }
}

pub fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a' + 26) as u32),
            b'0'..=b'9' => Some((c - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if !clean.len().is_multiple_of(4) {
        bail!("invalid base64 length");
    }
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for chunk in clean.chunks_exact(4) {
        let a = val(chunk[0]).context("invalid base64")?;
        let b = val(chunk[1]).context("invalid base64")?;
        out.push(((a << 2) | (b >> 4)) as u8);
        if chunk[2] != b'=' {
            let c = val(chunk[2]).context("invalid base64")?;
            out.push((((b & 15) << 4) | (c >> 2)) as u8);
            if chunk[3] != b'=' {
                let d = val(chunk[3]).context("invalid base64")?;
                out.push((((c & 3) << 6) | d) as u8);
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "whatsforge-rewind-vault-{name}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn defaults_to_8gb_deduplicates_media_and_preserves_protected_records() {
        let dir = temp_vault_dir("dedup");
        let vault = RewindVault::new(dir.clone());
        let stats = vault.stats().unwrap();
        assert_eq!(stats.limit_bytes, 8 * 1024 * 1024 * 1024);
        assert!(stats.never_auto_delete_protected);

        let b64 = encode_base64(b"same-image-bytes");
        for id in ["false_a@c.us_1", "false_b@c.us_2"] {
            vault
                .save_record(&json!({
                    "id": id,
                    "originalText": "pic",
                    "currentText": "pic",
                    "isDeleted": false,
                    "isEdited": false,
                    "updatedAt": now_ms(),
                    "revisions": [{ "text": "pic", "timestamp": 1 }],
                    "attachment": { "kind": "image", "blobBase64": b64 }
                }))
                .unwrap();
        }
        let s2 = vault.stats().unwrap();
        assert_eq!(s2.message_count, 2);
        assert_eq!(s2.media_count, 1);

        // Saving an old untouched record cleans its media past 3 days without losing protected records.
        let old_ts = now_ms().saturating_sub(5 * 86_400_000);
        vault
            .save_record(&json!({
                "id": "false_c@c.us_3",
                "originalText": "old video",
                "currentText": "old video",
                "isDeleted": false,
                "isEdited": false,
                "updatedAt": old_ts,
                "revisions": [{ "text": "old video", "timestamp": old_ts }],
                "attachment": { "kind": "video", "blobBase64": encode_base64(b"old-video"), "descriptor": { "directPath": "/v/1" } }
            }))
            .unwrap();
        let old_rec = vault.read_record("false_c@c.us_3").unwrap().unwrap();
        assert!(old_rec["attachment"].get("mediaHash").is_none());
        assert_eq!(old_rec["attachment"]["descriptor"]["directPath"], "/v/1");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn computes_warning_levels_and_round_trips_full_archive() {
        let dir1 = temp_vault_dir("exp1");
        let dir2 = temp_vault_dir("exp2");
        let v1 = RewindVault::new(dir1.clone());
        let data = vec![42u8; 900];
        v1.update_config(&json!({ "limitBytes": 1200, "neverAutoDeleteProtected": true })).unwrap();
        let stats = v1
            .save_record(&json!({
                "id": "false_g@g.us_DEL1",
                "originalText": "v1",
                "currentText": "v2",
                "isDeleted": true,
                "isEdited": true,
                "updatedAt": now_ms(),
                "revisions": [{ "text": "v1", "timestamp": 1 }, { "text": "v2", "timestamp": 2 }],
                "attachment": { "kind": "image", "blobBase64": encode_base64(&data) }
            }))
            .unwrap();
        assert_eq!(stats.warning_level, "full");
        assert_eq!(stats.protected_count, 1);

        let archive = dir1.join("backup.wfrw");
        v1.export_archive(&archive, true).unwrap();

        let v2 = RewindVault::new(dir2.clone());
        let res = v2.import_archive(&archive).unwrap();
        assert_eq!(res["importedMessages"], 1);
        assert_eq!(res["importedMedia"], 1);
        let restored = v2.read_record("false_g@g.us_DEL1").unwrap().unwrap();
        assert_eq!(
            decode_base64(restored["attachment"]["blobBase64"].as_str().unwrap()).unwrap(),
            data
        );

        let _ = fs::remove_dir_all(&dir1);
        let _ = fs::remove_dir_all(&dir2);
    }

    #[test]
    fn recovers_alternate_lid_and_participant_keys_by_from_me_and_mid() {
        let dir = temp_vault_dir("altkeys");
        let vault = RewindVault::new(dir.clone());
        let now = now_ms();

        vault
            .save_batch(&[
                json!({
                    "id": "false_111111@lid_3EB0ALTKEY99",
                    "originalText": "before edit",
                    "currentText": "after edit",
                    "isDeleted": false,
                    "isEdited": true,
                    "updatedAt": now,
                    "revisions": [{ "text": "before edit", "timestamp": 1 }, { "text": "after edit", "timestamp": 2 }]
                }),
                json!({
                    "id": "false_12036399@g.us_3EB0GRPMID88_222@lid",
                    "originalText": "group secret",
                    "currentText": "group secret",
                    "isDeleted": true,
                    "isEdited": false,
                    "updatedAt": now,
                    "revisions": [{ "text": "group secret", "timestamp": 3 }]
                }),
                json!({
                    "id": "false_other@c.us_1",
                    "originalText": "short mid",
                    "currentText": "short mid",
                    "isDeleted": false,
                    "isEdited": false,
                    "updatedAt": now,
                    "revisions": [{ "text": "short mid", "timestamp": 4 }]
                }),
            ])
            .unwrap();

        let dm_rec = vault
            .read_record("false_999999@c.us_3EB0ALTKEY99")
            .unwrap()
            .expect("should match DM record across @lid <-> @c.us");
        assert_eq!(dm_rec["originalText"], "before edit");

        let grp_rec = vault
            .read_record("false_12036399@g.us_3EB0GRPMID88")
            .unwrap()
            .expect("should match group record when participant suffix differs");
        assert_eq!(grp_rec["originalText"], "group secret");
        assert!(vault.read_record("false_another@c.us_1").unwrap().is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lists_only_protected_records_and_saves_batches_via_rpc() {
        let dir = temp_vault_dir("batch");
        let vault = RewindVault::new(dir.clone());
        let now = now_ms();

        let res = handle_rpc(
            &vault,
            &json!({
                "op": "saveBatch",
                "records": [
                    {
                        "id": "false_a@c.us_3EB0NORMAL11",
                        "originalText": "plain",
                        "currentText": "plain",
                        "isDeleted": false,
                        "isEdited": false,
                        "updatedAt": now,
                        "revisions": [{ "text": "plain", "timestamp": 1 }]
                    },
                    {
                        "id": "false_a@c.us_3EB0DELET11",
                        "originalText": "gone",
                        "currentText": "gone",
                        "isDeleted": true,
                        "isEdited": false,
                        "updatedAt": now + 10,
                        "revisions": [{ "text": "gone", "timestamp": 2 }],
                        "attachment": { "kind": "image", "blobBase64": encode_base64(b"img") }
                    },
                    {
                        "id": "false_a@c.us_3EB0EDITED1",
                        "originalText": "v1",
                        "currentText": "v2",
                        "isDeleted": false,
                        "isEdited": true,
                        "updatedAt": now + 20,
                        "revisions": [{ "text": "v1", "timestamp": 3 }, { "text": "v2", "timestamp": 4 }]
                    }
                ]
            })
            .to_string(),
        );
        assert_eq!(res["ok"], true);
        assert_eq!(res["stats"]["messageCount"], 3);
        assert_eq!(res["stats"]["protectedCount"], 2);

        let list = handle_rpc(&vault, r#"{"op":"listProtected"}"#);
        assert_eq!(list["ok"], true);
        let arr = list["records"].as_array().unwrap();
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["id"], "false_a@c.us_3EB0EDITED1");
        assert_eq!(arr[1]["id"], "false_a@c.us_3EB0DELET11");
        // Attachment blob is omitted from listProtected and loaded on demand via readRecord.
        assert!(arr[1]["attachment"].get("blobBase64").is_none());

        let full = handle_rpc(&vault, r#"{"op":"readRecord","id":"false_a@c.us_3EB0DELET11"}"#);
        assert_eq!(
            decode_base64(full["record"]["attachment"]["blobBase64"].as_str().unwrap()).unwrap(),
            b"img"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tier2_stops_early_and_tier3_strips_protected_media_before_rows() {
        let dir = temp_vault_dir("tier23");
        let vault = RewindVault::new(dir.clone());
        let now = now_ms();

        // Insert two large normal records with unique media (only oldest needs dropping)
        // plus two protected deleted records with media.
        let blob1 = encode_base64(&vec![0x11u8; 2400]);
        let blob2 = encode_base64(&vec![0x22u8; 2400]);
        let blob3 = encode_base64(&vec![0x33u8; 2000]);
        vault
            .save_batch(&[
                json!({
                    "id": "false_a@c.us_3EB0NORM1",
                    "originalText": "n1",
                    "currentText": "n1",
                    "isDeleted": false,
                    "isEdited": false,
                    "updatedAt": now - 1000,
                    "revisions": [{ "text": "n1", "timestamp": 1 }],
                    "attachment": { "kind": "image", "blobBase64": blob1 }
                }),
                json!({
                    "id": "false_a@c.us_3EB0NORM2",
                    "originalText": "n2",
                    "currentText": "n2",
                    "isDeleted": false,
                    "isEdited": false,
                    "updatedAt": now,
                    "revisions": [{ "text": "n2", "timestamp": 2 }],
                    "attachment": { "kind": "image", "blobBase64": blob2 }
                }),
                json!({
                    "id": "false_a@c.us_3EB0PROT1",
                    "originalText": "p1",
                    "currentText": "p1",
                    "isDeleted": true,
                    "isEdited": false,
                    "updatedAt": now - 500,
                    "revisions": [{ "text": "p1", "timestamp": 3 }],
                    "attachment": { "kind": "image", "blobBase64": blob3 }
                }),
            ])
            .unwrap();

        // Set limit so dropping the oldest normal media fits without wiping NORM2 media.
        vault.update_config(&json!({ "limitBytes": 5600 })).unwrap();
        let n1 = vault.read_record("false_a@c.us_3EB0NORM1").unwrap().unwrap();
        let n2 = vault.read_record("false_a@c.us_3EB0NORM2").unwrap().unwrap();
        assert!(n1["attachment"].get("mediaHash").is_none(), "oldest normal media dropped");
        assert!(n2["attachment"].get("mediaHash").is_some(), "newer normal media preserved");

        // Now turn off protection with a tight limit that fits rows once PROT1 media is dropped.
        vault
            .update_config(&json!({ "neverAutoDeleteProtected": false, "limitBytes": 1800 }))
            .unwrap();
        let p1 = vault.read_record("false_a@c.us_3EB0PROT1").unwrap().expect("protected row preserved after stripping its media");
        assert!(p1["attachment"].get("mediaHash").is_none(), "protected media stripped before protected row");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_revisions_prevents_subsequence_dups_and_orders_timestamps() {
        let existing = vec![
            json!({ "text": "v1", "timestamp": 10 }),
            json!({ "text": "v3", "timestamp": 30 }),
        ];
        // Ordered subsequence should not duplicate.
        let sub = merge_revision_arrays(&existing, &[json!({ "text": "v1", "timestamp": 10 })], true);
        assert_eq!(sub.len(), 2);

        // Out-of-order revision sorts chronologically by timestamp.
        let ordered = merge_revision_arrays(
            &existing,
            &[json!({ "text": "v2", "timestamp": 20 })],
            true,
        );
        let texts: Vec<&str> = ordered.iter().filter_map(|v| v["text"].as_str()).collect();
        assert_eq!(texts, vec!["v1", "v2", "v3"]);
    }

    #[test]
    fn import_archive_rejects_oversized_wfrw_headers_and_export_writes_atomically() {
        let dir = temp_vault_dir("archive-bounds");
        let vault = RewindVault::new(dir.clone());
        vault
            .save_record(&json!({
                "id": "false_a@c.us_3EB0EXPORT1",
                "originalText": "keep",
                "currentText": "keep",
                "isDeleted": true,
                "isEdited": false,
                "updatedAt": now_ms(),
                "revisions": [{ "text": "keep", "timestamp": 1 }],
                "attachment": { "kind": "image", "blobBase64": encode_base64(b"hello") }
            }))
            .unwrap();

        let export_path = dir.join("backup.wfrw");
        vault.export_archive(&export_path, true).unwrap();
        assert!(export_path.is_file());

        // Corrupt header claiming 500 MB text in a tiny file.
        let bad_path = dir.join("corrupt.wfrw");
        let mut raw = Vec::new();
        raw.extend_from_slice(ARCHIVE_MAGIC_FULL);
        raw.extend_from_slice(&(100_000_000u64).to_le_bytes());
        fs::write(&bad_path, raw).unwrap();
        assert!(vault.import_archive(&bad_path).is_err());

        // Invalid hash length (not 64).
        let bad_hash = dir.join("bad-hash.wfrw");
        let mut raw2 = Vec::new();
        raw2.extend_from_slice(ARCHIVE_MAGIC_FULL);
        raw2.extend_from_slice(&0u64.to_le_bytes());
        raw2.extend_from_slice(&1u32.to_le_bytes());
        raw2.extend_from_slice(&5u32.to_le_bytes());
        fs::write(&bad_hash, raw2).unwrap();
        assert!(vault.import_archive(&bad_hash).is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
