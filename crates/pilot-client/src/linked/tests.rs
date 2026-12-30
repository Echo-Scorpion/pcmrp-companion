use super::*;
use std::{fs, path::PathBuf};

struct Sandbox(PathBuf);
impl Sandbox {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("companion-library-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn desk(&self, user: u32) -> LinkedFolders {
        LinkedFolders::new(
            &self.0,
            ServiceContext {
                instance_id: "6ea621e5-9cd2-44ea-a1c9-209281b8bf66".into(),
                actor_sid: format!("S-1-5-21-1-2-3-{user}"),
            },
        )
        .unwrap()
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn search_stays_below_the_selected_folder_and_preserves_each_files_location() {
    let case = Sandbox::new();
    let root = case.0.join("Engineering");
    let branch = root.join("Shop orders");
    for team in ["Weld", "Assembly"] {
        let fixtures = branch.join(team).join("Fixtures");
        fs::create_dir_all(&fixtures).unwrap();
        fs::write(fixtures.join("Check.xlsx"), team).unwrap();
    }
    fs::write(root.join("Outside.xlsx"), "different branch").unwrap();
    let desk = case.desk(8);
    let id = desk.link(&root).unwrap().id;
    let scope = [String::from("Shop orders")];
    assert!(case.desk(9).search(id, &scope).is_err());
    let results = desk.search(id, &scope).unwrap();
    assert!(!results.limited);
    assert_eq!(results.scanned_folders, 5);
    assert_eq!(
        results.items.iter().filter(|hit| !hit.item.folder).count(),
        2
    );
    for team in ["Weld", "Assembly"] {
        let hit = results
            .items
            .iter()
            .find(|hit| {
                hit.item.name == "Check.xlsx" && hit.folders == ["Shop orders", team, "Fixtures"]
            })
            .unwrap();
        assert_eq!(
            desk.read(id, &hit.folders, &hit.item).unwrap(),
            team.as_bytes()
        );
        fs::write(
            branch.join(team).join("Fixtures").join("Check.xlsx"),
            "new file contents",
        )
        .unwrap();
        assert_eq!(desk.read(id, &hit.folders, &hit.item).unwrap_err(), STALE);
    }
    desk.unlink(id).unwrap();
    assert!(desk.search(id, &scope).is_err());
}

#[test]
fn search_refreshes_directory_metadata_but_rejects_a_changed_file() {
    let case = Sandbox::new();
    let branch = case.0.join("Tooling");
    fs::create_dir(&branch).unwrap();
    let mut listed = LinkedItem::describe("Tooling".into(), &fs::metadata(&branch).unwrap());
    let file = branch.join("Tools.xlsx");
    fs::write(&file, "five").unwrap();
    // The parent's directory index can still report the folder's previous timestamp.
    listed.version = "1-0".into();
    let held = local::search_entry(&branch, &mut listed).unwrap();
    let live = LinkedItem::describe("Tooling".into(), &held.metadata().unwrap());
    assert_eq!(listed.version, live.version);
    let mut old = LinkedItem::describe("Tools.xlsx".into(), &fs::metadata(&file).unwrap());
    fs::write(&file, "a different quantity").unwrap();
    assert_eq!(local::search_entry(&file, &mut old).unwrap_err(), STALE);
}

#[test]
fn search_excludes_blocked_entries_and_rejects_hidden_or_forged_scopes() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_TEMPORARY,
    };

    let case = Sandbox::new();
    let root = case.0.join("Team");
    fs::create_dir_all(root.join("~$Draft")).unwrap();
    fs::write(root.join("~$Draft").join("Hidden.xlsx"), "draft").unwrap();
    fs::write(root.join("Visible.docx"), "fixture").unwrap();
    for name in [
        "macro.xlsm",
        "launch.lnk",
        "mail.url",
        "~$Shared.xlsx",
        "script.exe",
    ] {
        fs::write(root.join(name), "blocked").unwrap();
    }
    for (name, flags) in [
        ("Private.xlsx", FILE_ATTRIBUTE_HIDDEN),
        ("Temporary.pdf", FILE_ATTRIBUTE_TEMPORARY),
    ] {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .attributes(flags)
            .open(root.join(name))
            .unwrap();
    }
    let outside = case.0.join("Outside.txt");
    fs::write(&outside, "outside").unwrap();
    fs::hard_link(&outside, root.join("Blocked.txt")).unwrap();
    let desk = case.desk(7);
    let id = desk.link(&root).unwrap().id;
    let results = desk.search(id, &[]).unwrap();
    assert_eq!(results.items.len(), 1);
    assert_eq!(results.items[0].item.name, "Visible.docx");
    assert!(results.skipped >= 1);
    for unsafe_part in [
        "~$Draft",
        "..",
        "Team/Other",
        "data:stream",
        "CON",
        "Other.",
    ] {
        assert!(desk.search(id, &[unsafe_part.to_owned()]).is_err());
    }
    assert!(desk.search(id, &vec!["level".to_owned(); 65]).is_err());
    fs::rename(&root, case.0.join("Old team")).unwrap();
    fs::create_dir(&root).unwrap();
    assert!(matches!(desk.search(id, &[]), Err(STALE)));
}

#[test]
fn search_reports_partial_results_at_the_same_depth_limit_as_preview() {
    let case = Sandbox::new();
    let root = case.0.join("Depth");
    let mut path = root.clone();
    for _ in 0..65 {
        path.push("a");
    }
    fs::create_dir_all(&path).unwrap();
    fs::write(path.join("Too deep.pdf"), "fixture").unwrap();
    let desk = case.desk(7);
    let id = desk.link(&root).unwrap().id;
    let results = desk.search(id, &[]).unwrap();
    assert!(results.limited);
    assert!(results
        .items
        .iter()
        .all(|hit| hit.item.folder && hit.folders.len() < 64));
}

#[test]
fn employee_can_reopen_a_linked_library_and_unlink_without_removing_files() {
    let case = Sandbox::new();
    let folder = case.0.join("Fabrication – team");
    fs::create_dir_all(folder.join("Jigs")).unwrap();
    fs::write(
        folder.join("Jigs").join("450 Shop notes.txt"),
        "Leave two spares.",
    )
    .unwrap();
    let desk = case.desk(8);
    let linked = desk.link(&folder).unwrap();
    assert_eq!(linked.name, "Fabrication – team");
    assert_eq!(desk.link(&folder).unwrap().id, linked.id);
    let reopened = case.desk(8);
    assert_eq!(reopened.links().unwrap().len(), 1);
    assert!(case.desk(9).links().unwrap().is_empty());
    assert!(case.desk(9).browse(linked.id, &[]).is_err());
    let root = reopened.browse(linked.id, &[]).unwrap();
    assert_eq!(root.items[0].name, "Jigs");
    assert!(root.items[0].folder);
    let parts = vec![String::from("Jigs")];
    let rows = reopened.browse(linked.id, &parts).unwrap();
    assert_eq!(rows.items[0].name, "450 Shop notes.txt");
    let file = &rows.items[0];
    let preview = reopened.read(linked.id, &parts, file).unwrap();
    assert_eq!(preview, b"Leave two spares.");
    reopened.unlink(linked.id).unwrap();
    assert!(desk.links().unwrap().is_empty());
    assert!(reopened.read(linked.id, &parts, file).is_err());
    assert!(folder.join("Jigs").join(&file.name).exists());
}

#[test]
fn opens_only_the_selected_unchanged_document_in_the_local_desktop() {
    let case = Sandbox::new();
    let root = case.0.join("Drawings");
    fs::create_dir(&root).unwrap();
    let filename = root.join("Bracket #25.xlsx");
    fs::write(&filename, b"first").unwrap();
    let desk = case.desk(41);
    let id = desk.link(&root).unwrap().id;
    let selected = &desk.browse(id, &[]).unwrap().items[0];
    desk.open_with(id, &[], selected, |path| {
        assert_eq!(
            fs::canonicalize(path).unwrap(),
            fs::canonicalize(&filename).unwrap()
        );
        assert!(fs::rename(path, root.join("moved.xlsx")).is_err());
        Ok(())
    })
    .unwrap();
    fs::write(filename, b"changed").unwrap();
    assert_eq!(
        desk.open_with(id, &[], selected, |_| panic!("changed file"))
            .unwrap_err(),
        STALE
    );
    assert_eq!(desk.read(id, &[], selected).unwrap_err(), STALE);
    for part in [
        "..",
        r"C:\original",
        "aux",
        "Jigs/subfolder",
        "data:alternate",
        "bolt.",
    ] {
        assert!(desk.browse(id, &[part.to_owned()]).is_err());
    }
}

#[test]
fn handoff_uses_the_held_folder_and_never_retries_a_failed_launch() {
    let case = Sandbox::new();
    let root = case.0.join("Synced");
    fs::create_dir(&root).unwrap();
    let desk = case.desk(17);
    let id = desk.link(&root).unwrap().id;
    let other = case.desk(18);
    for branch in ["Press 1", "Press 10", "測定 📎"] {
        let folder = root.join(branch);
        fs::create_dir(&folder).unwrap();
        let parts = [branch.to_owned()];
        for suffix in ["xlsx", "DOCX", "pptx", "pdf", "csv", "PNG"] {
            let name = format!("Fixture 001.{suffix}");
            let path = folder.join(&name);
            fs::write(&path, branch).unwrap();
            let item = desk
                .browse(id, &parts)
                .unwrap()
                .items
                .into_iter()
                .find(|file| file.name == name)
                .unwrap();
            let expected = fs::canonicalize(&path).unwrap();
            let parent = desk.folder(id, &parts).unwrap();
            assert_eq!(parent.resolved().unwrap(), expected.parent().unwrap());
            assert!(other
                .open_with(id, &parts, &item, |_| panic!("wrong employee"))
                .is_err());
            for succeed in [true, false] {
                let mut calls = 0;
                let result = desk.open_with(id, &parts, &item, |chosen| {
                    calls += 1;
                    assert_eq!(fs::canonicalize(chosen).unwrap(), expected);
                    if succeed {
                        Ok(())
                    } else {
                        Err("test launch failed")
                    }
                });
                assert_eq!(calls, 1);
                assert_eq!(
                    result,
                    if succeed {
                        Ok(())
                    } else {
                        Err("library-editor")
                    }
                );
            }
            fs::write(path, b"changed to a different length").unwrap();
            assert_eq!(
                desk.open_with(id, &parts, &item, |_| panic!("changed original")),
                Err(STALE)
            );
        }
    }
}

#[test]
fn skips_hidden_temp_files_and_never_opens_unknown_or_macro_files() {
    let case = Sandbox::new();
    let root = case.0.join("Weld");
    fs::create_dir(&root).unwrap();
    for name in [
        "~$Temporary.docx",
        "tool.xlsm",
        "mail.url",
        "launch.lnk",
        "settings.exe",
        "hidden.ps1",
        "job.doc",
        "text.svg",
    ] {
        fs::write(root.join(name), b"sample").unwrap();
    }
    let desk = case.desk(7);
    let id = desk.link(&root).unwrap().id;
    let page = desk.browse(id, &[]).unwrap();
    assert!(page.items.iter().all(|f| !f.name.starts_with("~$")));
    for item in page.items {
        assert!(desk
            .open_with(id, &[], &item, |_| panic!("unsupported file"))
            .is_err());
        assert!(desk.read(id, &[], &item).is_err());
    }
}
