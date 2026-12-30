use super::*;
use serde_json::{json, Value};

fn search_terms() -> Search {
    Search {
        query: "steel washer".into(),
        offset: 0,
        consent: true,
    }
}

#[test]
fn kanban_thumbnail_alias_and_metadata_tags_preserve_one_bounded_raster_path() {
    // Exercise the same listing boundary that hands the local transport its path.
    // The closure observes requests only. Nothing here opens a connection.
    for (file, mime) in [
        ("Washer.jpg", "image/jpeg"),
        ("Washer.JPEG", "image/jpeg"),
        ("Blue_clip.png", "image/png"),
    ] {
        for width in [20, 21, 499, 500, 501, 1024] {
            let path = format!("/wikipedia/commons/thumb/a/ab/{file}/{width}px-{file}");
            for host in ["upload", "thumb"] {
                for suffix in [
                    "",
                    "?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
                ] {
                    let mut row = page();
                    row["title"] = json!(format!("File:{file}"));
                    let info = &mut row["imageinfo"][0];
                    info["mime"] = json!(mime);
                    info["thumbmime"] = json!(mime);
                    info["thumbwidth"] = json!(width);
                    info["thumburl"] = json!(format!("https://{host}.wikimedia.org{path}{suffix}"));
                    let reply = json!({"query":{"pages":[row.clone(),row]}});
                    let mut requests = Vec::new();
                    let result = assemble(&search_terms(), &reply, |requested, kind| {
                        requests.push((requested.to_owned(), kind.to_owned()));
                        Ok(vec![1])
                    })
                    .expect("valid fixture thumbnail");
                    assert_eq!(requests, [(path.clone(), mime.to_owned())]);
                    assert_eq!(result.items.len(), 1);
                    assert_eq!(result.items[0].id, 123);
                    assert!(result.skipped);
                }
            }
        }
    }
}

#[test]
fn kanban_busy_image_stops_at_its_rank_without_fetching_the_next_candidate() {
    for count in 1..=6 {
        for stop in 1..=count {
            let pages: Vec<_> = (1..=count)
                .rev()
                .map(|rank| {
                    let mut row = page();
                    row["index"] = json!(rank);
                    row["pageid"] = json!(rank);
                    let file = format!("Part{rank}.jpg");
                    row["title"] = json!(format!("File:{file}"));
                    let root = "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab";
                    row["imageinfo"][0]["thumburl"] = json!(format!("{root}/{file}/500px-{file}"));
                    row
                })
                .collect();
            let mut fetched = 0;
            let reply = json!({"query":{"pages":pages}});
            let result = assemble(&search_terms(), &reply, |path, _| {
                fetched += 1;
                assert!(path.ends_with(&format!("/500px-Part{fetched}.jpg")));
                if fetched == stop {
                    Err(RATE_LIMIT)
                } else {
                    Ok(vec![1])
                }
            });
            assert!(matches!(result, Err(RATE_LIMIT)));
            assert_eq!(fetched, stop);
        }
    }
}

#[test]
fn busy_catalog_results_pause_search_without_requesting_images() {
    for response in [
        json!({"error":{"code":"cirrussearch-too-busy-error"}}),
        json!({"errors":[{"code":"cirrussearch-too-busy-error"}]}),
        json!({"errors":[{"code":"maxlag"}]}),
        json!({"error":{"code":"ratelimited"}}),
    ] {
        let result = assemble(&search_terms(), &response, |_, _| unreachable!());
        assert!(matches!(result, Err(RATE_LIMIT)));
    }
    let other = assemble(
        &search_terms(),
        &json!({"error":{"code":"badrequest"}}),
        |_, _| unreachable!(),
    );
    assert!(matches!(other, Err(SERVICE)));
}

#[test]
fn verified_cc0_declaration_needs_matching_waiver_and_machine_license_fields() {
    let mut source = page();
    let metadata = &mut source["imageinfo"][0]["extmetadata"];
    for key in [
        "Copyrighted",
        "LicenseShortName",
        "LicenseUrl",
        "Restrictions",
        "AttributionRequired",
    ] {
        metadata[key]["source"] = json!("commons-desc-page");
    }
    metadata["Copyrighted"]["value"] = json!("True");
    metadata["License"] = json!({"source":"commons-templates","value":"cc0"});
    metadata["LicenseUrl"]["value"] =
        json!("http://creativecommons.org/publicdomain/zero/1.0/deed.en");
    assert!(candidate(&source).is_some());
    for key in [
        "AttributionRequired",
        "License",
        "Restrictions",
        "LicenseShortName",
        "LicenseUrl",
        "Copyrighted",
    ] {
        let mut broken = source.clone();
        broken["imageinfo"][0]["extmetadata"][key]["source"] = json!("unspecified");
        assert!(candidate(&broken).is_none(), "unverified {key}");
    }
    for (field, value) in [
        ("License", "by-sa"),
        ("AttributionRequired", "true"),
        ("Restrictions", "personality"),
        ("Copyrighted", "unknown"),
        ("LicenseUrl", ""),
    ] {
        let mut broken = source.clone();
        broken["imageinfo"][0]["extmetadata"][field]["value"] = json!(value);
        assert!(candidate(&broken).is_none(), "unexpected {field}");
    }
}

#[test]
fn imageinfo_can_identify_its_own_fixed_metadata_suffix_but_never_forward_it() {
    let suffix = "?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=";
    let original = "/wikipedia/commons/9/97/Anchor_Channels.png";
    let preview = "/wikipedia/commons/thumb/9/97/Anchor_Channels.png/500px-Anchor_Channels.png";
    for (host, path, tag, thumb) in [
        ("thumb", preview, "thumbnail", true),
        ("upload", original, "original", false),
    ] {
        let url = format!("https://{host}.wikimedia.org{path}{suffix}{tag}");
        assert_eq!(image_path(&url, "image/png", thumb).as_deref(), Some(path));
        for wrong in [
            format!("{url}&other=1"),
            url.replace("imageinfo", "campaign"),
            url.replace("utm_source=commons", "utm_source=internal"),
        ] {
            assert!(image_path(&wrong, "image/png", thumb).is_none());
        }
    }
}

#[test]
fn no_public_transport_in_unit_tests() {
    assert!(matches!(
        search(&search_terms()),
        Err(SERVICE | UNAVAILABLE)
    ));
}

fn page() -> Value {
    json!({
        "ns":6,"pageid":123,"index":1,"title":"File:Steel washer.jpg",
        "imageinfo":[{
            "mime":"image/jpeg","thumbmime":"image/jpeg","thumbwidth":500,"thumbheight":250,
            "thumburl":"https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Steel_washer.jpg/500px-Steel_washer.jpg",
            "extmetadata":{
                "LicenseShortName":{"value":"CC0"},
                "LicenseUrl":{"value":"https://creativecommons.org/publicdomain/zero/1.0/deed.en"},
                "License":{"value":"cc-zero"},
                "AttributionRequired":{"value":"false"},"Copyrighted":{"value":"False"},
                "Restrictions":{"value":""},"Artist":{"value":"<span>Public Workshop</span>"}
            }
        }]
    })
}

#[test]
fn accepts_only_deliberate_generic_search_words_in_a_bounded_request() {
    let terms = search_terms();
    let path = terms.path().expect("plain text");
    assert!(path.starts_with("/w/api.php?action=query&"));
    assert!(path.contains("gsrsearch=steel%20washer%20"));
    assert!(path.contains("incategory%3ACC-Zero"));
    for text in [
        "",
        "P-141",
        "alice@office",
        "line\nitem",
        " C:\\work",
        "https://example.org",
        "nut&url=",
        "a b c d e f",
        "card 123",
    ] {
        assert!(
            Search {
                query: text.into(),
                ..search_terms()
            }
            .path()
            .is_err(),
            "{text}"
        );
    }
    assert!(Search {
        consent: false,
        ..terms
    }
    .path()
    .is_err());
    assert!(Search {
        offset: 700,
        ..search_terms()
    }
    .path()
    .is_err());
    assert!(serde_json::from_value::<Search>(
        json!({"query":"nut","offset":0,"consent":true,"price":9})
    )
    .is_err());
}

#[test]
fn requires_a_public_contact_and_does_not_echo_tokens_or_internal_hosts() {
    assert!(contact("https://example.org/"));
    for address in [
        "https://intranet",
        "https://10.2.0.1",
        "http://example.org",
        "https://a@example.org",
        "https://example.org/private?token=test",
        "https://example.org/#x",
        "https://example.net\r\nAuthorization: abc",
        "https://test.local",
        "https://staff.example.org:8080",
    ] {
        assert!(!contact(address), "{address}");
    }
}

#[test]
fn accepts_only_a_fixed_commons_raster_path_with_consistent_type() {
    let photo = candidate(&page()).expect("CC0 file");
    assert_eq!(photo.id, 123);
    assert_eq!(photo.title, "Steel washer");
    assert_eq!(photo.creator.as_deref(), Some("Public Workshop"));
    assert!(photo.path.starts_with("/wikipedia/commons/thumb/"));
    for wrong in [
        "https://upload.wikimedia.org.evil.invalid/wikipedia/commons/a/ab/p.png",
        "https://upload.wikimedia.org@host/wikipedia/commons/a/ab/p.jpg",
        "http://upload.wikimedia.org/wikipedia/commons/a/ab/p.jpg",
        "https://upload.wikimedia.org/wikipedia/commons/a/ab/p.jpg?file=x",
        "https://upload.wikimedia.org/wikipedia/commons/a/ab/..%2Fp.jpg",
        "https://upload.wikimedia.org/wikipedia/commons/a/ab/%252f.jpg",
        "https://upload.wikimedia.org/wikipedia/commons/a/ab/%+ap.jpg",
        "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/p.jpg/+1px-p.jpg",
        "https://upload.wikimedia.org/wikipedia/commons/a/ab/%0d%0ap.jpg",
        "https://upload.wikimedia.org/wikipedia/commons/a/ab/../p.jpg",
        "https://upload.wikimedia.org/wikipedia/commons/a/ab/p.png",
        "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/x.svg/500px-x.svg.jpg",
        "https://upload.wikimedia.org/not-commons.jpg",
    ] {
        let mut source = page();
        source["imageinfo"][0]["thumburl"] = json!(wrong);
        assert!(candidate(&source).is_none(), "{wrong}");
    }
}

#[test]
fn canonical_thumbnail_metadata_uses_only_the_existing_upload_path() {
    for (name, mime) in [
        ("Steel_washer.jpg", "image/jpeg"),
        ("Bolt.png", "image/png"),
    ] {
        let path = format!("/wikipedia/commons/thumb/a/ab/{name}/500px-{name}");
        let mut source = page();
        source["title"] = json!(format!("File:{name}"));
        let info = &mut source["imageinfo"][0];
        info["url"] = json!(format!(
            "https://upload.wikimedia.org/wikipedia/commons/a/ab/{name}"
        ));
        info["thumburl"] = json!(format!("https://thumb.wikimedia.org{path}"));
        info["mime"] = json!(mime);
        info["thumbmime"] = json!(mime);
        let mut fetched = 0;
        let reply = json!({"query":{"pages":[source]}});
        let list = assemble(&search_terms(), &reply, |requested, kind| {
            assert_eq!(requested, path);
            assert_eq!(kind, mime);
            fetched += 1;
            Ok(vec![1])
        })
        .expect("fake thumbnail");
        assert_eq!(list.items.len(), 1);
        assert_eq!(fetched, 1);
    }
}

#[test]
fn rejects_thumbnail_host_for_originals_or_untrusted_paths_before_transport() {
    let path = "/wikipedia/commons/thumb/a/ab/p.jpg/500px-p.jpg";
    let host = "https://thumb.wikimedia.org";
    for invalid in [
        format!("https://thumb.wikimedia.org.evil.invalid{path}"),
        format!("{host}@example.org{path}"),
        format!("{host}:443{path}"),
        format!("http://thumb.wikimedia.org{path}"),
        format!("{host}{path}?q=x"),
        format!("{host}/wikipedia/commons/a/ab/p.jpg"),
        format!("{host}/wikipedia/en/thumb/a/ab/p.jpg/500px-p.jpg"),
        format!("{host}/wikipedia/commons/thumb/a/ab/p.jpg/501px-q.jpg"),
        format!("{host}/wikipedia/commons/thumb/a/ab/p.jpg/4096px-p.jpg"),
        format!("{host}/wikipedia/commons/thumb/a/ab/%2Fp.jpg/500px-%2Fp.jpg"),
    ] {
        let mut source = page();
        source["imageinfo"][0]["thumburl"] = json!(invalid);
        let reply = json!({"query":{"pages":[source]}});
        let list = assemble(&search_terms(), &reply, |_, _| {
            panic!("requested {invalid}")
        })
        .expect("filtered");
        assert!(list.items.is_empty(), "{invalid}");
    }
    let mut original = page();
    let info = &mut original["imageinfo"][0];
    info.as_object_mut().unwrap().remove("thumburl");
    info["width"] = json!(500);
    info["height"] = json!(250);
    info["size"] = json!(125);
    info["url"] = json!(format!("{host}{path}"));
    assert!(candidate(&original).is_none());
}

#[test]
fn rejects_unclear_rights_non_rasters_and_personality_restrictions() {
    for (field, value) in [
        ("LicenseShortName", "CC BY-SA 4.0"),
        ("LicenseUrl", "https://invalid.org"),
        ("License", "cc-by"),
        ("Copyrighted", "True"),
        ("AttributionRequired", "true"),
        ("Restrictions", "personality rights"),
    ] {
        let mut source = page();
        source["imageinfo"][0]["extmetadata"][field]["value"] = json!(value);
        assert!(candidate(&source).is_none(), "{field}");
    }
    for (field, value) in [
        ("mime", json!("image/svg+xml")),
        ("thumbmime", json!("text/html")),
        ("thumbwidth", json!(999999)),
        ("filehidden", json!(true)),
        ("suppressed", json!(true)),
        ("extmetadata", Value::Null),
    ] {
        let mut source = page();
        source["imageinfo"][0][field] = value;
        assert!(candidate(&source).is_none(), "{field}");
    }
}

#[test]
fn filters_before_downloading_sorts_by_provider_rank_and_deduplicates_keys() {
    let mut other = page();
    other["pageid"] = json!(902);
    other["index"] = json!(2);
    let mut denied = page();
    denied["pageid"] = json!(456);
    denied["imageinfo"][0]["extmetadata"]["LicenseShortName"]["value"] = json!("CC BY 3.0");
    let response =
        json!({"query":{"pages":[other,denied,page(),page()]},"continue":{"gsroffset":6}});
    let mut fetched = 0;
    let list = assemble(&search_terms(), &response, |_, kind| {
        assert_eq!(kind, "image/jpeg");
        fetched += 1;
        Ok(vec![255, 216, 255])
    })
    .expect("fake downloads");
    assert_eq!(
        list.items.iter().map(|p| p.id).collect::<Vec<_>>(),
        [123, 902]
    );
    assert!(list.skipped);
    assert_eq!(list.next_offset, Some(6));
    assert_eq!(fetched, 2);
    assert!(assemble(
        &search_terms(),
        &json!({"error":{"code":"ratelimited"}}),
        |_, _| unreachable!()
    )
    .is_err());
    let rejected = assemble(
        &search_terms(),
        &json!({"query":{"pages":[page()]}}),
        |_, _| Err(RATE_LIMIT),
    );
    assert!(matches!(rejected, Err(RATE_LIMIT)));
}
