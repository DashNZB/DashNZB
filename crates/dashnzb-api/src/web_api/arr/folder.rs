//! Whether the program can read what DashNZB downloads. Containers and other machines often
//! have the same folder at another path, for which the program needs a path mapping.

use super::remote::{Arr, Refusal};
use dashnzb_core::config::Config;
use reqwest::Method;
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tempfile::TempDir;

/// A network share may show a new folder a little later.
const SECOND_LOOK: Duration = Duration::from_millis(if cfg!(test) { 10 } else { 1500 });
const SEARCH_TIME: Duration = Duration::from_secs(10);
const MAX_SEARCHED: usize = 40;
/// In the folder that DashNZB creates for the check.
const INSIDE: &str = "found";
/// Folders at the top of a system or container that never have downloads.
const SYSTEM: [&str; 18] = [
    "app", "bin", "boot", "command", "config", "defaults", "dev", "etc", "lib", "lib64", "package",
    "proc", "root", "run", "sbin", "sys", "usr", "var",
];

pub(super) struct Folder {
    /// Where the downloads of the category go.
    path: PathBuf,
    /// DashNZB creates it when it is needed.
    own: bool,
    state: State,
}

enum State {
    Readable,
    /// The program has it at another path, so it needs this path mapping.
    Elsewhere(Value),
    /// The program looks at this path because of a path mapping, and it is not there.
    WrongMapping(String),
    /// The program sees the folders that DashNZB creates in it, but not what is in them.
    Closed,
    Missing,
    /// DashNZB cannot create folders in it.
    Unwritable,
}

impl Folder {
    /// Creates a folder and looks for it through the program. `host` is where the program finds
    /// DashNZB, `local` the path that the user entered and `hints` are paths in the program that
    /// may be near it.
    pub(super) async fn check(
        arr: &Arr,
        cfg: &Config,
        (path, complete_dir): (PathBuf, &Path),
        host: &Value,
        local: &str,
        hints: Vec<String>,
    ) -> Result<Self, super::Failure> {
        let mappings = arr.list("remotepathmapping").await?;
        let own = path.starts_with(complete_dir);
        let folder = |state| Self {
            path: path.clone(),
            own,
            state,
        };
        // The folder of the category appears with its first download.
        let tried = if own && !path.is_dir() {
            complete_dir
        } else {
            &path
        };
        let (dir, permissions) = (tried.to_owned(), cfg.permissions.clone());
        let created = tokio::task::spawn_blocking(move || create(&dir, &permissions)).await;
        let Ok(Ok(created)) = created else {
            return Ok(folder(State::Unwritable));
        };
        let name = created
            .path()
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();

        let remote = as_directory(&tried.to_string_lossy());
        let mapped = map(&mappings, host, &remote);
        let expected = mapped.as_ref().unwrap_or(&remote);
        let mut state = look(arr, expected, &name).await;
        if state.is_none() {
            tokio::time::sleep(SECOND_LOOK).await;
            state = look(arr, expected, &name).await;
        }
        let state = match (state, mapped) {
            (Some(state), _) => state,
            (None, Some(mapped)) => State::WrongMapping(mapped),
            (None, None) => {
                let start = if local.is_empty() {
                    let known = mappings
                        .iter()
                        .filter_map(|mapping| mapping["localPath"].as_str())
                        .map(as_directory);
                    let near = hints
                        .iter()
                        .flat_map(|path| parents(path).into_iter().skip(1));
                    known.chain(near).collect()
                } else {
                    parents(local).into_iter().take(2).collect()
                };
                let search = search(arr, &name, &remote, start, local.is_empty());
                match tokio::time::timeout(SEARCH_TIME, search).await {
                    Ok(Some(found)) => {
                        let complete_dir = as_directory(&complete_dir.to_string_lossy());
                        let (remote, local) = shorten(remote, found, &complete_dir);
                        State::Elsewhere(
                            json!({ "host": host, "remotePath": remote, "localPath": local }),
                        )
                    }
                    _ => State::Missing,
                }
            }
        };
        let _ = tokio::task::spawn_blocking(move || drop(created)).await;
        Ok(folder(state))
    }

    pub(super) fn report(&self) -> Value {
        let mut report = json!({ "path": self.path.to_string_lossy() });
        report["state"] = match &self.state {
            State::Readable => "readable",
            State::Elsewhere(mapping) => {
                report["remote"] = mapping["remotePath"].clone();
                report["local"] = mapping["localPath"].clone();
                "elsewhere"
            }
            State::WrongMapping(local) => {
                report["local"] = local.as_str().into();
                "wrong_mapping"
            }
            State::Closed => "closed",
            State::Missing => "missing",
            State::Unwritable => "unwritable",
        }
        .into();
        report
    }

    /// The program warns about a folder that does not exist yet.
    pub(super) async fn create(&self) {
        if self.own {
            let path = self.path.clone();
            let _ = tokio::task::spawn_blocking(move || std::fs::create_dir_all(path)).await;
        }
    }

    pub(super) async fn add_mapping(&self, arr: &Arr) -> Result<(), Refusal> {
        match &self.state {
            State::Elsewhere(mapping) => {
                arr.change(Method::POST, "remotepathmapping", mapping).await
            }
            _ => Ok(()),
        }
    }
}

/// Where the program looks for a folder of this host that has a path mapping.
fn map(mappings: &[Value], host: &Value, remote: &str) -> Option<String> {
    let host = host.as_str()?;
    mappings.iter().find_map(|mapping| {
        let text = |name: &str| mapping[name].as_str().unwrap_or_default();
        let rest = below(text("remotePath"), remote)
            .filter(|_| host.eq_ignore_ascii_case(text("host")))?;
        Some(join(text("localPath"), &rest))
    })
}

/// A folder with the permissions of a finished download, and another one in it.
fn create(dir: &Path, permissions: &str) -> std::io::Result<TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("dashnzb-check-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o777));
    }
    let created = builder.tempdir_in(dir)?;
    std::fs::create_dir(created.path().join(INSIDE))?;
    #[cfg(unix)]
    if let Some(mode) = dashnzb_core::config::parse_publish_permissions(permissions) {
        use std::os::unix::fs::PermissionsExt;
        // DashNZB has to delete it again.
        let mode = std::fs::Permissions::from_mode(mode | 0o700);
        std::fs::set_permissions(created.path(), mode)?;
    }
    #[cfg(not(unix))]
    let _ = permissions;
    Ok(created)
}

/// Looks for the new folder at this path.
async fn look(arr: &Arr, path: &str, name: &str) -> Option<State> {
    let has = |folders: Vec<(String, String)>, name: &str| folders.iter().any(|(n, _)| n == name);
    if has(arr.folders(&join(path, &[name])).await, INSIDE) {
        return Some(State::Readable);
    }
    has(arr.folders(path).await, name).then_some(State::Closed)
}

/// The path at which the program has the folder with `name`, which DashNZB has at `remote`.
async fn search(
    arr: &Arr,
    name: &str,
    remote: &str,
    start: Vec<String>,
    everywhere: bool,
) -> Option<String> {
    let parts = split(remote);
    let mut todo: VecDeque<(String, usize)> = start.into_iter().map(|path| (path, 0)).collect();
    if everywhere {
        let top = arr.folders("").await.into_iter();
        let top = top.filter(|(name, _)| !SYSTEM.contains(&name.as_str()));
        todo.extend(top.map(|(_, path)| (path, 0)));
    }
    let mut searched = HashSet::new();
    while let Some((path, from)) = todo.pop_front() {
        if searched.len() == MAX_SEARCHED {
            break;
        }
        if !searched.insert(path.clone()) {
            continue;
        }
        let folders = arr.folders(&path).await;
        if folders.iter().any(|(n, _)| n == name) {
            return Some(path);
        }
        // Follow the end of our own path from here, the longest one first.
        for (at, part) in parts.iter().enumerate().skip(from).rev() {
            if let Some((_, path)) = folders.iter().find(|(n, _)| n == part) {
                todo.push_front((path.clone(), at + 1));
            }
        }
    }
    None
}

/// The mapping for the whole folder of finished downloads, so that it covers every category.
fn shorten(mut remote: String, mut local: String, complete_dir: &str) -> (String, String) {
    while below(complete_dir, &remote).is_some_and(|rest| !rest.is_empty())
        && split(&remote).last() == split(&local).last()
    {
        // The program does not accept a mapping to the top of its system.
        let (Some(shorter_remote), Some(shorter_local)) = (parent(&remote), parent(&local)) else {
            break;
        };
        (remote, local) = (shorter_remote, shorter_local);
    }
    (remote, local)
}

fn is_windows(path: &str) -> bool {
    path.starts_with(r"\\") || path.as_bytes().get(1) == Some(&b':')
}

/// The path with the separator of its system at the end.
fn as_directory(path: &str) -> String {
    join(path, &[])
}

fn join(path: &str, parts: &[&str]) -> String {
    let separator = if is_windows(path) { '\\' } else { '/' };
    let mut path = path.trim().trim_end_matches(['/', separator]).to_owned();
    path.push(separator);
    for part in parts {
        path.push_str(part);
        path.push(separator);
    }
    path
}

fn split(path: &str) -> Vec<&str> {
    let windows = is_windows(path);
    path.split(|c| c == '/' || (windows && c == '\\'))
        .filter(|part| !part.is_empty())
        .collect()
}

/// What follows after `base` in `path`, when it is in there.
fn below<'a>(base: &str, path: &'a str) -> Option<Vec<&'a str>> {
    let windows = is_windows(path);
    let (base_parts, parts) = (split(base), split(path));
    let same = |(a, b): (&&str, &&str)| a == b || (windows && a.eq_ignore_ascii_case(b));
    let inside = !base.is_empty()
        && windows == is_windows(base)
        && base_parts.len() <= parts.len()
        && base_parts.iter().zip(&parts).all(same);
    inside.then(|| parts[base_parts.len()..].to_vec())
}

/// The folder that this one is in, unless that is the top of the system.
fn parent(path: &str) -> Option<String> {
    let path = as_directory(path);
    let windows = is_windows(&path);
    let end = path[..path.len() - 1].rfind(|c| c == '/' || (windows && c == '\\'))?;
    let parent = &path[..=end];
    (split(parent).len() > usize::from(windows)).then(|| parent.to_owned())
}

/// The folder and all that it is in, except the top of the system.
fn parents(path: &str) -> Vec<String> {
    if !path.starts_with('/') && !is_windows(path) {
        return Vec::new();
    }
    std::iter::successors(Some(as_directory(path)), |path| parent(path)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_of_both_systems_are_understood() {
        assert_eq!(as_directory("/data"), "/data/");
        assert_eq!(as_directory(r"D:\Data"), r"D:\Data\");
        assert_eq!(as_directory("D:/Data/"), r"D:/Data\");
        assert_eq!(join("/", &["data", "tv"]), "/data/tv/");
        assert_eq!(join(r"\\nas\data\", &["tv"]), r"\\nas\data\tv\");
        assert_eq!(parents("/a/b/c"), ["/a/b/c/", "/a/b/", "/a/"]);
        assert_eq!(parents(r"D:\a\b"), [r"D:\a\b\", r"D:\a\"]);
        assert_eq!(parents("D:/a/b/"), [r"D:/a/b\", "D:/a/"]);
        assert_eq!(parents("a/b"), [""; 0]);

        assert_eq!(below("/data/", "/data/tv/"), Some(vec!["tv"]));
        assert_eq!(below("/data", "/data/"), Some(vec![]));
        assert_eq!(below("/data", "/database/tv/"), None);
        assert_eq!(below("/Data", "/data/tv/"), None);
        assert_eq!(below(r"d:\data\", r"D:\Data\tv\"), Some(vec!["tv"]));
        assert_eq!(below("", "/data/"), None);
    }

    #[test]
    fn a_mapping_covers_every_category_when_possible() {
        let shorten = |remote: &str, local: &str| {
            let (remote, local) = shorten(remote.into(), local.into(), "/data/complete/");
            format!("{remote} {local}")
        };
        for (remote, local, expected) in [
            (
                "/data/complete/tv/",
                "/downloads/tv/",
                "/data/complete/ /downloads/",
            ),
            (
                "/data/complete/tv/hd/",
                r"Z:\done\tv\hd\",
                r"/data/complete/ Z:\done\",
            ),
            // Never above the folder of finished downloads.
            (
                "/data/complete/",
                "/mnt/complete/",
                "/data/complete/ /mnt/complete/",
            ),
            (
                "/data/complete/tv/",
                "/series/",
                "/data/complete/tv/ /series/",
            ),
            ("/data/complete/tv/", "/tv/", "/data/complete/tv/ /tv/"),
            ("/other/tv/", "/mnt/tv/", "/other/tv/ /mnt/tv/"),
        ] {
            assert_eq!(shorten(remote, local), expected);
        }
    }
}
