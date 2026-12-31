use super::*;

fn parameter<'a>(fx: &'a Value, key: &str) -> &'a Value {
    &fx["params"][key]["value"]
}
fn film_effects(c: &mut Clip, effects: &[Value], doc: &Document) {
    for fx in effects.iter().filter(|e| boolean(&e["enabled"], true)) {
        let value = |key| &parameter(fx, key)["Float"];
        match title(&fx["effect"], "") {
            "motion" => {
                let p = &parameter(fx, "position")["Vec2"];
                c.pose.x = n(&p["x"], doc.width as f64 / 2.) as f32 * 100. / doc.width as f32;
                c.pose.y = n(&p["y"], doc.height as f64 / 2.) as f32 * 100. / doc.height as f32;
                c.pose.angle = n(value("rotation"), 0.) as f32;
                let scale = n(value("scale"), 100.) as f32 / 100.;
                c.pose.w *= scale;
                c.pose.h *= scale;
            }
            "opacity" => c.pose.alpha = n(value("opacity"), 100.) as f32,
            "volume" => c.gain += n(value("level"), 0.) as f32,
            "panner" => c.pan = n(value("balance"), 0.) as f32,
            _ => {}
        }
    }
}

pub(super) fn film(s: &mut Session, value: &Value) -> Result<()> {
    let project = value.get("project").unwrap_or(value);
    let items = object(project, "items")?;
    let active = value["view"]["active_sequence"]
        .as_u64()
        .or_else(|| project["active_sequence"].as_u64());
    let seq = active
        .and_then(|id| items.get(&id.to_string()))
        .and_then(|item| item["kind"].get("Sequence"))
        .or_else(|| items.values().find_map(|v| v["kind"].get("Sequence")));
    let Some(seq) = seq else {
        ensure!(
            items.is_empty() || !s.assets.is_empty(),
            "편집 가능한 시퀀스가 없습니다."
        );
        return Ok(());
    };
    settings(s, &seq["settings"])?;
    for m in list(&seq["markers"]) {
        s.doc.markers.push(Marker {
            at: sec(&m["start"]),
            length: sec(&m["duration"]),
            name: title(&m["name"], title(&m["comment"], "마커")).into(),
        });
    }
    let mut layer = 0;
    for (kind, audio) in [("video_tracks", false), ("audio_tracks", true)] {
        for track in list(&seq[kind]) {
            ensure!(layer < MAX_LAYERS, "트랙 수가 너무 많습니다.");
            s.doc.tracks.insert(
                layer,
                Track {
                    name: title(&track["name"], "").into(),
                    muted: !boolean(&track["enabled"], true) || boolean(&track["muted"], false),
                    solo: boolean(&track["solo"], false),
                    mono: audio && track["channels"] == "Mono",
                    sync_unlocked: !boolean(&track["sync_lock"], true),
                    gain: n(&track["volume_db"], 0.).clamp(-96., 24.) as f32,
                    pan: n(&track["pan"], 0.).clamp(-100., 100.) as f32,
                },
            );
            for entry in list(&track["items"]) {
                let id = entry["item"].as_u64().context("잘못된 클립 ID입니다.")?;
                let item = items
                    .get(&id.to_string())
                    .context("클립을 찾을 수 없습니다.")?;
                let name = title(&entry["name"], title(&item["name"], "클립"));
                let media = &item["kind"]["Media"]["media"];
                let file = title(&media["File"]["path"], title(&item["name"], name));
                let generator = &media["Generator"];
                let start = sec(&entry["start"]);
                let len = sec(&entry["duration"]);
                let mut c = match source(s, file) {
                    Source::Media(index) => s.media_clip(index, start)?,
                    _ if generator.get("ColorMatte").is_some() || generator == "BlackVideo" => {
                        let mut c = Clip::new(Source::Shape(Shape::Box), name, start, len);
                        c.color = rgb(&generator["ColorMatte"]["color"], 0);
                        c
                    }
                    _ if generator == "TransparentVideo" => continue,
                    input => Clip::new(input, name, start, len),
                };
                c.name = name.to_owned();
                c.length = len;
                c.layer = layer;
                c.offset = sec(&entry["source_in"]);
                c.speed = n(&entry["speed"], 1.).abs();
                c.reverse = boolean(&entry["reverse"], false);
                c.picture_off = audio;
                c.audio_off = !audio;
                c.muted = !boolean(&entry["enabled"], true);
                c.gain = n(&entry["gain_db"], 0.) as f32;
                let effects = list(&entry["effects"]);
                film_effects(&mut c, effects, &s.doc);
                if item["kind"].get("Graphic").is_some() {
                    for effect in effects {
                        let mut g = c.clone();
                        match title(&effect["effect"], "") {
                            "graphic_text" => {
                                let text = title(&parameter(effect, "text")["Text"], name);
                                g.source = Source::Title(text.into());
                                g.color = 0xffffff;
                                g.pose.w = 52.;
                                g.pose.h = 14.;
                            }
                            "graphic_shape" => {
                                g.source =
                                    Source::Shape(if parameter(effect, "shape")["Choice"] == 1 {
                                        Shape::Ellipse
                                    } else {
                                        Shape::Box
                                    });
                                g.pose.w = 30.;
                                g.pose.h = 30.;
                            }
                            _ => continue,
                        }
                        add(s, g)?;
                    }
                } else {
                    add(s, c)?;
                }
            }
            layer += 1;
        }
    }
    for track in list(&seq["caption_tracks"]) {
        for entry in list(&track["captions"]) {
            let text = title(&entry["text"], "");
            let mut c = Clip::new(
                Source::Title(text.into()),
                short_label(text),
                sec(&entry["start"]),
                sec(&entry["duration"]),
            );
            c.layer = layer;
            c.pose.y = 85.;
            c.pose.w = 70.;
            c.pose.h = 8.;
            c.color = 0xffffff;
            c.muted = !boolean(&track["enabled"], true);
            add(s, c)?;
        }
        layer += 1;
    }
    Ok(())
}

fn bundle(s: &mut Session, path: &Path) -> Result<Value> {
    use zip::ZipArchive;
    let mut zip = ZipArchive::new(File::open(path)?)?;
    ensure!(
        zip.len() <= MAX_ASSETS + 8,
        "오디오 묶음에 파일이 너무 많습니다."
    );
    let mut size = 0;
    let mut document = None;
    for i in 0..zip.len() {
        let entry = zip.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        ensure!(
            entry.enclosed_name().is_some() && !entry.is_symlink() && !entry.encrypted(),
            "묶음 파일 이름이 잘못되었습니다."
        );
        let name = file_label(entry.name());
        let len = entry.size();
        ensure!(len <= (1 << 30) - size, "오디오 묶음이 너무 큽니다.");
        size += len;
        if project::extension(Path::new(&name)) == "scraft" {
            ensure!(
                document.is_none() && len <= LIMIT,
                "편집 정보가 잘못되었습니다."
            );
            let mut json = vec![];
            entry.take(len + 1).read_to_end(&mut json)?;
            ensure!(json.len() as u64 == len, "오디오 묶음이 손상되었습니다.");
            document = Some(serde_json::from_slice(&json)?);
        } else if name.to_ascii_lowercase().ends_with(".wav") {
            ensure!(
                !s.assets.iter().any(|a| a.name == name),
                "같은 이름의 오디오가 중복되었습니다."
            );
            s.add_source(name, entry, len)?;
        }
    }
    document.context("SoundCraft 편집 정보가 없습니다.")
}
pub(super) fn sound(s: &mut Session, path: &Path) -> Result<()> {
    let v: Value = if project::extension(path) == "scraftz" {
        bundle(s, path)?
    } else {
        serde_json::from_slice(&file(path, LIMIT)?)?
    };
    ensure!(
        v["tracks"].is_array() && v["sources"].is_array(),
        "SoundCraft 프로젝트를 확인하세요."
    );
    let rate = n(&v["sample_rate"], 48_000.);
    ensure!(
        (1.0..=768_000.0).contains(&rate),
        "잘못된 샘플 레이트입니다."
    );
    if rate == 44_100. {
        s.doc.rate = 44_100;
    }
    let samples = |v: &Value| n(v, 0.) / rate;
    for m in list(&v["markers"]) {
        if m["kind"] == "None" {
            continue;
        }
        let at = samples(&m["start"]);
        let length = if m["kind"] == "Selection" {
            (samples(&m["end"]) - at).max(0.)
        } else {
            0.
        };
        s.doc.markers.push(Marker {
            at,
            length,
            name: title(&m["name"], "마커").into(),
        });
    }
    let mut skipped = 0;
    for (i, track) in list(&v["tracks"]).iter().enumerate() {
        ensure!(i < MAX_LAYERS as usize, "트랙 수가 너무 많습니다.");
        let mixer = &track["mixer"];
        let pan = match list(&mixer["pan"]) {
            [a] => n(a, 0.),
            [l, r] => (n(l, -1.) + n(r, 1.)) / 2.,
            _ => 0.,
        };
        s.doc.tracks.insert(
            i as u16,
            Track {
                name: title(&track["name"], "").into(),
                gain: n(&mixer["volume_db"], 0.).clamp(-96., 24.) as f32,
                pan: (pan * 100.).clamp(-100., 100.) as f32,
                muted: boolean(&mixer["mute"], false) || boolean(&track["inactive"], false),
                solo: boolean(&mixer["solo"], false),
                mono: track["format"] == "Mono",
                sync_unlocked: false,
            },
        );
        let active = track["active_playlist"].as_u64().unwrap_or(0) as usize;
        let clips = list(&track["playlists"][active]["clips"]);
        for entry in clips {
            let Some(audio) = entry["content"].get("Audio") else {
                skipped += 1;
                continue;
            };
            let input = list(&v["sources"])
                .iter()
                .find(|src| src["id"] == audio["source"])
                .context("클립의 원본 정보가 없습니다.")?;
            let file = title(&input["path"], title(&input["name"], "오디오"));
            let mut c = Clip::new(
                source(s, file),
                title(&entry["name"], file),
                samples(&entry["start"]),
                samples(&entry["length"]),
            );
            c.layer = i as u16;
            c.offset = samples(&audio["offset"]);
            c.gain = n(&entry["gain_db"], 0.).clamp(-96., 24.) as f32;
            c.fade_in = samples(&entry["fade_in"]["len"]);
            c.fade_out = samples(&entry["fade_out"]["len"]);
            c.muted = boolean(&entry["muted"], false);
            add(s, c)?;
        }
    }
    ensure!(
        skipped == 0 || !s.doc.clips.is_empty(),
        "선택한 프로젝트에 편집할 오디오 클립이 없습니다."
    );
    Ok(())
}
