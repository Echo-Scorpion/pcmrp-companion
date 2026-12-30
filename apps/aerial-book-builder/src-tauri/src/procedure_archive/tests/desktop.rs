//! Exercise the real ZIP writer with the synthetic desktop export, not rebuilt rows.
use super::*;

#[test]
#[ignore = "supply the Playwright manual archive via COMPANION_TEST_ARCHIVE_COMMANDS"]
fn desktop_archive_contains_every_language_and_exact_original() {
    let input = std::env::var_os("COMPANION_TEST_ARCHIVE_COMMANDS").unwrap();
    let commands: Vec<Value> = serde_json::from_slice(&fs::read(input).unwrap()).unwrap();
    let window = Window::new();
    let destination = window.root.join("Training procedures.zip");
    let opening = window.call(commands[0].clone(), None).unwrap();
    let id = &opening["id"];
    let request_id = &commands[1]["id"];
    assert!(request_id.is_string());
    for original in &commands[1..] {
        let mut request = original.clone();
        let action = original["action"].as_str().unwrap();
        assert_eq!(request_id, &original["id"]);
        request["id"] = id.clone();
        let chosen = (action == "choose").then_some(destination.as_path());
        let response = window.call(request, chosen).unwrap_or_else(|err| {
            panic!(
                "Desktop {action} for {} failed: {err}",
                original["procedure_id"]
            )
        });
        if action == "finish" {
            assert_eq!(response, json!({"saved":true}));
        } else {
            assert!(!destination.exists());
        }
    }
    let mut archive = ZipArchive::new(File::open(destination).unwrap()).unwrap();
    let index: Value = serde_json::from_slice(&member(&mut archive, "index.json")).unwrap();
    let procedures = index["procedures"].as_array().unwrap();
    assert_eq!(procedures.len(), 21);
    let mut originals = 0;
    let mut docs = 0;
    let mut rows = 0;
    for request in &commands {
        let action = request["action"].as_str().unwrap();
        let number = match action {
            "content" => &request["content"]["procedure_id"],
            "manual" | "word" | "media" => &request["procedure_id"],
            _ => continue,
        };
        let row = procedures
            .iter()
            .find(|p| &p["procedure_id"] == number)
            .unwrap();
        assert_eq!(row["revision"], request["revision"]);
        if action == "content" {
            rows += 1;
            let source: Value =
                serde_json::from_slice(&member(&mut archive, row["source"].as_str().unwrap()))
                    .unwrap();
            assert_eq!(source, request["content"]);
            continue;
        }
        let field = match action {
            "word" => {
                docs += 1;
                &row["word"][request["language"].as_str().unwrap()]
            }
            "manual" => {
                originals += 1;
                &row["manual"]["file"]
            }
            "media" => &row["media"][request["sha256"].as_str().unwrap()]["file"],
            _ => unreachable!(),
        };
        let bytes = STANDARD.decode(request["data"].as_str().unwrap()).unwrap();
        assert_eq!(member(&mut archive, field.as_str().unwrap()), bytes);
    }
    assert_eq!((rows, docs, originals), (21, 41, 1));
}
