use super::*;
use craft_media::isobmff;
use image::{AnimationDecoder, Rgba};
use std::{
    fs,
    io::{BufReader, Cursor},
};

fn size() -> Size {
    Size {
        w: 820.,
        h: 570.,
        scale: 1.,
    }
}
fn mouse(phase: Phase, at: Point) -> Event {
    Event::Pointer(Pointer {
        phase,
        button: Button::Left,
        at,
        delta: [0., 0.],
        clicks: 1,
        ctrl: false,
        shift: false,
        alt: false,
    })
}
fn click(m: &mut Media, from: Point, to: Point) -> Result<()> {
    m.event(mouse(Phase::Down, from))?;
    m.event(mouse(Phase::Move, to))?;
    m.event(mouse(Phase::Up, to))
}
fn action(m: &mut Media, id: &str) -> Result<()> {
    m.event(Event::Action(id.into()))
}
fn set(m: &mut Media, id: &str, value: &str) -> Result<()> {
    m.event(Event::Value(id.into(), value.into()))
}
fn tiny(tool: Tool) -> Result<Media> {
    let mut m = Media::new(tool, None)?;
    m.session.doc.width = 128;
    m.session.doc.height = 72;
    m.session.doc.fps = 12;
    m.view(size())?;
    Ok(m)
}
// Intentionally aperiodic test impulses. No recordings, melodies or MIDI notes.
fn impulse(path: &Path) -> Result<()> {
    let mut samples = craft_audio::AudioBuffer::new(48_000, 2, 12_000);
    samples.channels[0][121] = 0.125;
    samples.channels[1][2316] = -0.25;
    samples.channels[0][8977] = -0.33;
    let bytes = craft_audio::encode(
        &samples,
        &craft_audio::EncodeOptions::new(craft_audio::EncodeFormat::Wav),
    )?;
    fs::write(path, bytes)?;
    Ok(())
}
fn image_bytes() -> Result<Vec<u8>> {
    let mut cursor = Cursor::new(vec![]);
    let img = RgbaImage::from_pixel(16, 16, Rgba([128, 0, 203, 255]));
    img.write_to(&mut cursor, image::ImageFormat::Png)?;
    Ok(cursor.into_inner())
}

#[test]
fn all_tools_open_without_hardware_then_save_restore_and_undo() -> Result<()> {
    let temp = tempfile::tempdir()?;
    for (id, ext, add) in [
        ("film", "ofvideo", "rect"),
        ("ani", "ofani", "ellipse"),
        ("effect", "ofmotion", "star"),
        ("sound", "ofaudio", "silence"),
    ] {
        let mut e = open(id, None)?;
        assert_eq!(e.extension(), ext);
        assert!(e.view(size())?.repaint_ms.is_none());
        assert_eq!(e.revision(), 0);
        e.event(Event::Action(add.into()))?;
        let revision = e.revision();
        assert_ne!(revision, 0);
        assert!(e.can_undo());
        e.event(Event::Undo)?;
        assert_eq!(e.revision(), 0);
        assert!(e.can_redo());
        e.event(Event::Redo)?;
        assert_eq!(e.revision(), revision);
        let path = temp.path().join(format!("편집.{ext}"));
        e.write(&path, "")?;
        let mut reopened = open(id, Some(&path))?;
        assert!(reopened.can_replace_source());
        assert_eq!(reopened.revision(), 0);
        assert!(reopened.view(size())?.status.contains("클립 1개"));
        reopened.event(Event::Action("play".into()))?;
        assert!(reopened.view(size())?.repaint_ms.is_some());
        let recovery = temp.path().join(format!("임시.{ext}"));
        assert!(reopened.autosave(&recovery)?);
        assert!(reopened.view(size())?.repaint_ms.is_some());
        reopened.event(Event::Visible(false))?;
        assert!(reopened.view(size())?.repaint_ms.is_none());
        let mut recovered = restore(id, &recovery)?;
        assert!(!recovered.can_replace_source());
        assert!(recovered.view(size())?.status.contains("클립 1개"));
        assert!(open(id, Some(&recovery)).is_err());
    }
    Ok(())
}

#[test]
fn keyframes_drag_and_trim_are_timed_and_undoable() -> Result<()> {
    let mut m = tiny(Tool::Effect)?;
    action(&mut m, "rect")?;
    set(&mut m, "color", "65b7fe")?;
    set(&mut m, "x", "20")?;
    action(&mut m, "key")?;
    set(&mut m, "time", "2")?;
    set(&mut m, "x", "80")?;
    set(&mut m, "time", "1")?;
    let c = m.session.clip().unwrap();
    assert_eq!(c.keys.len(), 2);
    assert_eq!(c.pose_at(1.).x, 50.);
    let img = m.preview(128, 72)?;
    assert_eq!(img.get_pixel(64, 36).0, [101, 183, 254, 255]);
    assert_ne!(img.get_pixel(10, 36).0, [101, 183, 254, 255]);
    assert!(Arc::ptr_eq(&img, &m.preview(128, 72)?));
    let rev = m.revision();
    let scene = m.view(size())?.scene;
    let area = scene
        .marks
        .iter()
        .find_map(|mark| {
            if let Mark::Image(r, _) = mark {
                Some(*r)
            } else {
                None
            }
        })
        .unwrap();
    let center = [area[0] + area[2] / 2., area[1] + area[3] / 2.];
    let end = [center[0] + area[2] / 10., center[1]];
    click(&mut m, center, end)?;
    assert!((m.session.clip().unwrap().pose_at(1.).x - 60.).abs() < 0.1);
    assert_eq!(m.session.clip().unwrap().keys.len(), 3);
    m.event(Event::Undo)?;
    assert_eq!(m.revision(), rev);
    action(&mut m, "split")?;
    assert_eq!(m.doc().clips.len(), 2);
    assert_eq!(m.doc().clips[1].pose_at(1.5).x, 65.);
    assert_eq!(m.doc().clips[0].pose_at(0.5).x, 35.);
    let before = m.revision();
    assert!(set(&mut m, "gain", "NaN").is_err());
    assert_eq!(m.revision(), before);
    assert!(set(&mut m, "speed", "0").is_err());
    assert_eq!(m.revision(), before);
    Ok(())
}

#[test]
fn pen_cels_and_transparent_png_gif_export_real_pixels() -> Result<()> {
    let mut m = tiny(Tool::Ani)?;
    let tmp = tempfile::tempdir()?;
    action(&mut m, "transparent")?;
    action(&mut m, "cel")?;
    action(&mut m, "pen")?;
    click(&mut m, [300., 185.], [460., 195.])?;
    let c = m.session.clip().unwrap();
    assert!(matches!(c.source, Source::Stroke(_)));
    assert!((c.length - 1. / 12.).abs() < EPS);
    let first = m.preview(128, 72)?;
    let painted = first.pixels().filter(|p| p[3] > 0).count();
    assert!(painted > 10 && painted < 2000);
    action(&mut m, "next-cel")?;
    set(&mut m, "color", "FF0122")?;
    let next = m.preview(128, 72)?;
    assert_ne!(first, next);
    let png = tmp.path().join("frame.png");
    m.write(&png, "png")?;
    assert_eq!(*next, image::open(&png)?.into_rgba8());
    let gif = tmp.path().join("cells.gif");
    m.write(&gif, "gif")?;
    let decoded = image::codecs::gif::GifDecoder::new(BufReader::new(fs::File::open(&gif)?))?
        .into_frames()
        .collect_frames()?;
    assert_eq!(decoded.len(), 2);
    assert_ne!(decoded[0].buffer(), decoded[1].buffer());
    let import = Media::new(Tool::Ani, Some(&gif))?;
    assert!(import.session.assets[0].length.is_some());
    Ok(())
}

#[test]
fn wav_clip_split_preserves_fade_and_reverse_then_exports_audio() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let wav = tmp.path().join("impulse.wav");
    impulse(&wav)?;
    let mut m = tiny(Tool::Sound)?;
    m.event(Event::Files("drop".into(), vec![wav]))?;
    assert_eq!(m.doc().duration(), 0.25);
    set(&mut m, "fade-in", "0.1")?;
    set(&mut m, "fade-out", "0.13")?;
    action(&mut m, "reverse")?;
    let original = audio::Mixer::new(&m.session).block(48_000, 0..12_000);
    set(&mut m, "time", "0.04")?;
    action(&mut m, "split")?;
    let split = audio::Mixer::new(&m.session).block(48_000, 0..12_000);
    for ch in 0..2 {
        let error = original[ch]
            .iter()
            .zip(&split[ch])
            .map(|(a, b)| (a - b).abs())
            .fold(0., f32::max);
        assert!(error < 1e-5, "{error}");
    }
    assert!(split[0][12_000 - 8978].abs() > 0.1);
    action(&mut m, "normalize")?;
    set(&mut m, "pan", "100")?;
    let output = audio::Mixer::new(&m.session).block(48_000, 0..12_000);
    assert!(output[0][12_000 - 8978].abs() < 1e-5);
    for ext in ["wav", "flac", "mp3", "m4a"] {
        let path = tmp.path().join(format!("mix.{ext}"));
        m.write(&path, ext)?;
        let data = fs::read(path)?;
        let (_, decoded) = craft_audio::decode(&data, Some(ext))?;
        assert_eq!(decoded.sample_rate, 48_000);
        assert_eq!(decoded.channels.len(), 2);
        assert!(decoded.frames() >= 11_900 && decoded.frames() < 15_000);
        assert!(decoded.peak() > 0.01);
    }
    Ok(())
}

#[test]
fn source_is_self_contained_and_recovery_deduplicates_verifies_and_confines() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let input = temp.path().join("원본.png");
    fs::write(&input, image_bytes()?)?;
    assert!(!open("film", Some(&input))?.can_replace_source());
    let mut m = tiny(Tool::Film)?;
    m.import(vec![input.clone()])?;
    fs::remove_file(input)?;
    let project = temp.path().join("movie.ofvideo");
    m.write(&project, "")?;
    let mut reopened = Media::new(Tool::Film, Some(&project))?;
    assert_eq!(
        reopened.preview(128, 72)?.get_pixel(64, 36).0,
        [128, 0, 203, 255]
    );
    let recover = temp.path().join("copy.ofvideo");
    reopened.autosave(&recover)?;
    set(&mut reopened, "gain", "-7")?;
    reopened.autosave(&recover)?;
    let files = fs::read_dir(temp.path().join("media"))?.collect::<std::io::Result<Vec<_>>>()?;
    assert_eq!(files.len(), 1);
    restore("film", &recover)?;
    fs::write(files[0].path(), b"altered")?;
    assert!(restore("film", &recover).is_err());
    let mut value: serde_json::Value = serde_json::from_slice(&fs::read(&recover)?)?;
    value["files"][0][1] = "../input".into();
    fs::write(&recover, serde_json::to_vec(&value)?)?;
    assert!(restore("film", &recover).is_err());
    Ok(())
}

#[test]
fn mp4_contains_h264_and_aac_and_reopens_with_reordered_seeks() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut m = tiny(Tool::Film)?;
    let wav = tmp.path().join("click.wav");
    impulse(&wav)?;
    m.import(vec![wav])?;
    action(&mut m, "rect")?;
    set(&mut m, "length", "0.25")?;
    set(&mut m, "color", "FF2309")?;
    set(&mut m, "x", "25")?;
    action(&mut m, "key")?;
    set(&mut m, "time", "0.1666667")?;
    set(&mut m, "x", "75")?;
    let path = tmp.path().join("clip.mp4");
    m.write(&path, "mp4")?;
    let file = isobmff::open(fs::File::open(&path)?)?;
    assert_eq!(file.tracks.len(), 2);
    assert_eq!(file.tracks[0].samples.len(), 3);
    assert_eq!(
        file.tracks[0].codec_params().codec,
        craft_media::CodecId::H264
    );
    assert_eq!(
        file.tracks[1].codec_params().codec,
        craft_media::CodecId::Aac
    );
    let s = Media::new(Tool::Film, Some(&path))?;
    let asset = &s.session.assets[0];
    assert!(asset.audio.is_some(), "{:?}", asset.warning);
    for (t, x) in [(0., 32), (0.2, 96), (0.09, 64), (0., 32), (0.17, 96)] {
        let img = asset.picture(t)?;
        let color = img.pixel(x, 36).unwrap();
        assert!(
            color.red() > 212 && color.blue() < 60,
            "at {t} got {color:?}"
        );
    }
    Ok(())
}

#[test]
fn import_legacy_keyframe_paths_caption_timecodes_and_unicode() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("project.anicraft");
    let ani = serde_json::json!({"format":"anicraft","version":3,"paths":["M0 0L40 0L40 40L0 40Z"],
       "document":{"stage":{"width":128,"height":72,"fps":24},"timeline":{"layers":[{"name":"벡터",
       "keyframes":[{"start":0,"duration":24,"elements":[{"transform":{"m":[1,0,0,1,20,10]},
       "kind":{"Shape":{"path":0,"fill":{"Solid":{"r":1,"g":0,"b":0,"a":1}}}}}]}]}]}}});
    fs::write(&path, serde_json::to_vec(&ani)?)?;
    let mut m = Media::new(Tool::Ani, Some(&path))?;
    assert_eq!(m.preview(128, 72)?.get_pixel(36, 23).0, [255, 0, 0, 255]);
    let mut fly = ani;
    let frames = fly["document"]["timeline"]["layers"][0]["keyframes"]
        .as_array_mut()
        .unwrap();
    let mut next = frames[0].clone();
    next["start"] = serde_json::json!(24);
    next["elements"][0]["transform"]["m"][4] = serde_json::json!(80);
    frames[0]["tween"] = serde_json::json!({"easing":"Linear"});
    frames[0]["label"] = serde_json::json!("도입");
    frames.push(next);
    fs::write(&path, serde_json::to_vec(&fly)?)?;
    let mut tween = Media::new(Tool::Ani, Some(&path))?;
    assert_eq!(tween.doc().markers[0].name, "도입");
    tween.seek(0.5);
    assert_eq!(
        tween.preview(128, 72)?.get_pixel(70, 23).0,
        [255, 0, 0, 255]
    );
    let path = tmp.path().join("subtitles.srt");
    fs::write(&path, "1\r\n00:00:00,050 --> 00:00:00,625\r\n화면 편집\r\n")?;
    let mut m = Media::new(Tool::Film, Some(&path))?;
    m.seek(0.2);
    assert!(m.preview(320, 180)?.pixels().any(|p| p[0] > 230));
    let vtt = tmp.path().join("subtitles.vtt");
    m.write(&vtt, "vtt")?;
    let text = fs::read_to_string(&vtt)?;
    assert!(text.contains("00:00:00.050 --> 00:00:00.625"));
    assert!(text.contains("화면 편집"));
    Ok(())
}

#[test]
fn sound_range_copy_cut_paste_and_timeline_drag_do_not_drop_audio() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let wav = tmp.path().join("impulse.wav");
    impulse(&wav)?;
    let mut m = tiny(Tool::Sound)?;
    m.import(vec![wav])?;
    m.view(size())?;
    click(&mut m, [110., 90.], [230., 90.])?;
    let [a, b] = m.range.unwrap();
    assert!(a > 0. && b > a && b < 0.25);
    let text = m.copy(true)?.unwrap();
    assert_eq!(m.doc().clips.len(), 2);
    assert!((m.doc().duration() - 0.25 + (b - a)).abs() < EPS);
    m.seek(m.doc().duration());
    m.paste(&text)?;
    assert_eq!(m.doc().clips.len(), 3);
    assert!((m.doc().duration() - 0.25).abs() < EPS);
    let mut mix = audio::Mixer::new(&m.session);
    let out = mix.block(48_000, 0..12_000);
    assert_eq!(out[0].iter().filter(|x| x.abs() > 0.1).count(), 2);
    assert_eq!(out[1].iter().filter(|x| x.abs() > 0.1).count(), 1);
    Ok(())
}

#[test]
fn portable_projects_lookup_embedded_sources_only_and_relink_by_explicit_choice() -> Result<()> {
    use serde_json::json;
    let d = tempfile::tempdir()?;
    let source = d.path().join("frame.png");
    let bytes = image_bytes()?;
    fs::write(&source, &bytes)?;
    let media = json!({"kind":{"Media":{"media":{"File":{"path":source.to_string_lossy()}}}},"name":"frame.png"});
    let sequence = json!({"kind":{"Sequence":{"settings":{"width":128,"height":72},
        "video_tracks":[{"items":[{"item":1,"name":"first","start":0,"duration":254016000000_u64,"source_in":0}]}]}}});
    let json = serde_json::to_vec(&json!({"format":"filmcraft.project","schema_version":22,
        "project":{"items":{"1":media,"2":sequence}}}))?;
    let plain = d.path().join("clip.fcproj");
    fs::write(&plain, &json)?;
    let mut m = Media::new(Tool::Film, Some(&plain))?;
    assert!(m.session.assets.is_empty());
    assert!(matches!(m.doc().clips[0].source, Source::Missing(_)));
    assert!(m.write(&d.path().join("blocked.png"), "png").is_err());
    m.event(Event::Files("relink".into(), vec![source]))?;
    assert_eq!(m.preview(128, 72)?.get_pixel(64, 36).0, [128, 0, 203, 255]);
    let header = serde_json::to_vec(&json!([
        ["clip.fcproj", json.len()],
        ["frame.png", bytes.len()]
    ]))?;
    let mut data = b"OFCFILM1".to_vec();
    data.extend_from_slice(&(header.len() as u32).to_le_bytes());
    data.extend(header);
    data.extend(json);
    data.extend(bytes);
    let portable = d.path().join("clip.fcpkg");
    fs::write(&portable, &data)?;
    let mut m = Media::new(Tool::Film, Some(&portable))?;
    assert_eq!(m.preview(128, 72)?.get_pixel(64, 36).0, [128, 0, 203, 255]);
    data.pop();
    fs::write(&portable, data)?;
    assert!(Media::new(Tool::Film, Some(&portable)).is_err());
    Ok(())
}

#[test]
fn xfl_shape_effect_key_and_soundcraft_bundle_become_native_clips() -> Result<()> {
    use serde_json::json;
    use std::io::Write;
    let d = tempfile::tempdir()?;
    let xfl = d.path().join("stage.xfl");
    fs::write(
        &xfl,
        r##"<DOMDocument width="128" height="72" frameRate="12">
      <timelines><DOMTimeline><layers><DOMLayer name="벡터"><frames><DOMFrame index="0" duration="12">
      <elements><DOMShape><fills><FillStyle><SolidColor color="#3195da"/></FillStyle></fills>
      <edges><Edge edges="!0 0|800 0|800 800|0 800|0 0"/></edges></DOMShape></elements>
      </DOMFrame></frames></DOMLayer></layers></DOMTimeline></timelines></DOMDocument>"##,
    )?;
    let mut m = Media::new(Tool::Ani, Some(&xfl))?;
    assert_eq!(m.preview(128, 72)?.get_pixel(20, 20).0, [49, 149, 218, 255]);
    let effect = d.path().join("layers.ecproj");
    let position = json!({"match":"position","keys":[{"time":0,"value":{"v":[20,36]}},
        {"time":254016000000_u64,"value":{"v":[100,36]}}]});
    let layer = json!({"source":{"type":"Solid","item":1},"in_point":0,"out_point":254016000000_u64,
        "props":{"children":[{"match":"transform","children":[position]}]}});
    fs::write(
        &effect,
        serde_json::to_vec(&json!({"activeComp":2,"items":{
        "1":{"kind":{"type":"Solid","color":[1,0,0],"width":20,"height":20}},
        "2":{"kind":{"type":"Comp","width":128,"height":72,"layers":[layer]}}}}))?,
    )?;
    let mut m = Media::new(Tool::Effect, Some(&effect))?;
    m.seek(0.5);
    assert_eq!(m.preview(128, 72)?.get_pixel(60, 36).0, [255, 0, 0, 255]);

    let wav = d.path().join("input.wav");
    impulse(&wav)?;
    let session = d.path().join("session.scraftz");
    let mut zip = zip::ZipWriter::new(fs::File::create(&session)?);
    let options = zip::write::SimpleFileOptions::default();
    zip.start_file("파일.scraft", options)?;
    let clip = json!({"name":"sample","content":{"Audio":{"source":10,"offset":0}},"start":0,"length":12000});
    zip.write_all(&serde_json::to_vec(&json!({"format_version":1,"sample_rate":48000,
        "sources":[{"id":10,"path":"Audio Files/a.wav"}],
        "markers":[{"name":"구간","kind":"Selection","start":1200,"end":4800}],
        "tracks":[{"name":"효과음","mixer":{"volume_db":-6,"pan":[-1.0]},"playlists":[{"clips":[clip]}]}]}))?)?;
    zip.start_file("Audio Files/a.wav", options)?;
    zip.write_all(&fs::read(wav)?)?;
    zip.finish()?;
    let mut m = Media::new(Tool::Sound, Some(&session))?;
    assert_eq!(m.doc().track(0).name, "효과음");
    assert_eq!(m.doc().track(0).pan, -100.);
    assert_eq!(m.doc().clips[0].gain, 0.);
    action(&mut m, "next-marker")?;
    assert_eq!(m.range, Some([0.025, 0.1]));
    let sample = audio::Mixer::new(&m.session).sample(121. / 48_000.);
    assert!((sample[0] - 0.125 * audio::gain(-6.)).abs() < 1e-4);
    Ok(())
}

#[test]
fn image_sequence_zip_keeps_frame_count_undo_and_transparency() -> Result<()> {
    let d = tempfile::tempdir()?;
    let mut m = tiny(Tool::Ani)?;
    action(&mut m, "transparent")?;
    let mut paths = vec![];
    for color in [0u8, 128, 255] {
        let path = d.path().join(format!("{color:03}.png"));
        RgbaImage::from_pixel(8, 8, Rgba([color, 3, 5, 255])).save(&path)?;
        paths.push(path);
    }
    paths.reverse();
    m.event(Event::Files("import-frames".into(), paths))?;
    assert_eq!(m.doc().clips.len(), 3);
    let output = d.path().join("frames.zip");
    m.write(&output, "frames")?;
    let mut zip = zip::ZipArchive::new(fs::File::open(output)?)?;
    assert_eq!(zip.len(), 3);
    for (index, color) in [0u8, 128, 255].into_iter().enumerate() {
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut zip.by_index(index)?, &mut bytes)?;
        let img = image::load_from_memory(&bytes)?.into_rgba8();
        assert_eq!(img.get_pixel(64, 36).0, [color, 3, 5, 255]);
        assert_eq!(img.get_pixel(0, 0).0[3], 0);
    }
    m.event(Event::Undo)?;
    assert!(m.doc().clips.is_empty());
    assert!(m.session.assets.is_empty());
    Ok(())
}

#[test]
fn cleaning_unused_media_remaps_sources_is_undoable_and_keeps_the_clipboard() -> Result<()> {
    let d = tempfile::tempdir()?;
    let mut m = tiny(Tool::Film)?;
    let mut paths = vec![];
    for color in [0u8, 128, 255] {
        let path = d.path().join(format!("{color:03}.png"));
        RgbaImage::from_pixel(8, 8, Rgba([color, 3, 5, 255])).save(&path)?;
        paths.push(path);
    }
    m.event(Event::Files("drop".into(), paths))?;
    m.session.selected = Some(1);
    let clipboard = m.copy(true)?.unwrap();
    assert_eq!(m.session.used_assets(), vec![true, false, true]);
    assert!(m.view(size())?.side.iter().any(|control| matches!(control,
        Control::Button {id,..} if id == "remove-unused"
    )));
    action(&mut m, "remove-unused")?;
    assert_eq!(m.session.assets.len(), 2);
    m.event(Event::Undo)?;
    assert_eq!(m.session.used_assets(), vec![true, false, true]);
    m.event(Event::Redo)?;
    let path = d.path().join("clean.ofvideo");
    m.write(&path, "")?;
    let saved = Media::new(Tool::Film, Some(&path))?;
    assert_eq!(saved.session.assets.len(), 2);
    assert_eq!(
        saved.doc().clips[1].asset(&saved.session).unwrap().name,
        "255.png"
    );
    assert_eq!(zip::ZipArchive::new(fs::File::open(&path)?)?.len(), 3);
    m.paste(&clipboard)?;
    assert_eq!(
        m.session.clip().unwrap().asset(&m.session).unwrap().name,
        "128.png"
    );
    Ok(())
}

#[test]
fn unsupported_animation_symbols_are_not_silently_lost() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let anim = dir.path().join("only-symbol.anicraft");
    fs::write(
        &anim,
        r#"{"format":"anicraft","version":1,"document":{"stage":{"width":800,"height":480},"timeline":{"layers":[{"keyframes":[{"elements":[{"kind":{"Symbol":0}}]}]}]}}}"#,
    )?;
    let err = Media::new(Tool::Ani, Some(&anim)).err().unwrap();
    assert!(err.to_string().contains("도형"));
    Ok(())
}

#[test]
#[ignore = "uses the default native audio output with digital silence"]
fn silent_device_clock_advances_and_closes_on_hidden_tab() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("silent.wav");
    let samples = craft_audio::AudioBuffer::new(48_000, 2, 96_000);
    fs::write(
        &path,
        craft_audio::encode(
            &samples,
            &craft_audio::EncodeOptions::new(craft_audio::EncodeFormat::Wav),
        )?,
    )?;
    let mut m = Media::new(Tool::Sound, Some(&path))?;
    m.view(size())?;
    action(&mut m, "play")?;
    for _ in 0..30 {
        std::thread::sleep(std::time::Duration::from_millis(25));
        m.event(Event::Tick)?;
        if m.time >= 0.1 {
            break;
        }
    }
    assert!(m.time >= 0.1);
    m.event(Event::Visible(false))?;
    assert!(m.player.is_none());
    assert!(m.view(size())?.repaint_ms.is_none());
    m.event(Event::Visible(true))?;
    m.range = Some([0.25, 0.4]);
    m.time = 0.;
    action(&mut m, "play")?;
    assert_eq!(m.time, 0.25);
    for _ in 0..48 {
        std::thread::sleep(std::time::Duration::from_millis(25));
        m.event(Event::Tick)?;
        if m.player.is_none() {
            break;
        }
    }
    assert!(m.player.is_none());
    assert!((m.time - 0.4).abs() < EPS);
    Ok(())
}

#[test]
fn repeated_frame_additions_keep_exact_cel_boundaries() {
    for fps in [24, 30, 60, 120] {
        let mut doc = Document::new(Tool::Ani);
        doc.fps = fps;
        let mut start = 0.;
        for i in 0..360 {
            let c = Clip::new(Source::Shape(Shape::Box), "cel", start, doc.frame());
            assert!(c.contains(i as f64 / fps as f64));
            assert!(!c.contains((i + 1) as f64 / fps as f64));
            start = c.end();
            doc.clips.push(c);
        }
        for c in &doc.clips {
            assert!(c.contains(doc.preview_time(c.start)));
        }
        assert!(doc.clips.last().unwrap().contains(doc.preview_time(start)));
    }
}

#[test]
fn audio_waveforms_follow_edits_scroll_and_window_size() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.wav");
    impulse(&path)?;
    let mut m = Media::new(Tool::Sound, Some(&path))?;
    let wave = |view: View| {
        view.scene
            .marks
            .into_iter()
            .find_map(|mark| match mark {
                Mark::Path(path, _, 0x69d5b8) => Some(path),
                _ => None,
            })
            .expect("selected waveform")
    };
    let original = wave(m.view(size())?);
    set(&mut m, "time", "0.1")?;
    assert_eq!(wave(m.view(size())?), original);
    set(&mut m, "gain", "-24")?;
    assert_ne!(wave(m.view(size())?), original);
    m.event(Event::Undo)?;
    assert_eq!(wave(m.view(size())?), original);
    let smaller = Size {
        w: size().w - 140.,
        ..size()
    };
    assert_ne!(wave(m.view(smaller)?), original);
    action(&mut m, "zoom+")?;
    let zoomed = wave(m.view(size())?);
    assert_ne!(zoomed, original);
    m.scroll += 0.03;
    assert_ne!(wave(m.view(size())?), zoomed);
    m.event(Event::Visible(false))?;
    m.event(Event::Visible(true))?;
    action(&mut m, "fit")?;
    assert_eq!(wave(m.view(size())?), original);
    Ok(())
}

#[test]
fn adjacent_one_sample_cuts_do_not_drop_or_double_an_impulse() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("sample.wav");
    impulse(&path)?;
    let mut m = Media::new(Tool::Sound, Some(&path))?;
    let mut cut = m.session.doc.clips.remove(0);
    cut.offset = 121. / 48_000.;
    cut.length = 1. / 48_000.;
    for _ in 0..480 {
        m.session.doc.clips.push(cut.clone());
        cut.start = cut.end();
    }
    let samples = audio::Mixer::new(&m.session).block(48_000, 0..481);
    assert!(samples[0][..480].iter().all(|s| (s - 0.125).abs() < 1e-5));
    assert_eq!(samples[0][480], 0.);
    let repeat = audio::Window::new(0.1, None, true)?;
    assert_eq!(repeat.position(0.3), (0., false));
    Ok(())
}

#[test]
fn selection_loop_export_mute_and_insert_have_exact_sample_boundaries() -> Result<()> {
    let d = tempfile::tempdir()?;
    let path = d.path().join("test.wav");
    impulse(&path)?;
    let mut m = Media::new(Tool::Sound, Some(&path))?;
    let original = audio::Mixer::new(&m.session).block(48_000, 0..12_000);
    let range = [0.02, 0.10];
    let window = audio::Window::new(0.25, Some(range), true)?;
    assert!((window.start(0.15) - range[0]).abs() < EPS);
    assert!((window.start(0.08) - 0.08).abs() < EPS);
    let (t, done) = window.position(0.19);
    assert!(!done && (t - 0.03).abs() < EPS);
    assert_eq!(
        audio::Window::new(0.25, Some(range), false)?.position(0.14),
        (0.10, true)
    );
    m.range = Some(range);
    let output = d.path().join("selection.wav");
    m.write(&output, "range-wav")?;
    let cut = Media::new(Tool::Sound, Some(&output))?;
    assert!((cut.doc().duration() - 0.08).abs() < EPS);
    let segment = audio::Mixer::new(&cut.session).block(48_000, 0..3840);
    for (actual, source) in segment.iter().zip(&original) {
        assert!(
            actual
                .iter()
                .zip(&source[960..4800])
                .all(|(a, b)| (a - b).abs() < 0.0001)
        );
    }
    action(&mut m, "silence")?;
    assert_eq!(m.doc().clips.len(), 3);
    assert!(m.session.clip().unwrap().muted);
    let quiet = audio::Mixer::new(&m.session).block(48_000, 0..12_000);
    assert!(quiet[1][2316].abs() < EPS as f32);
    assert!((quiet[0][8977] - original[0][8977]).abs() < 0.0001);
    assert!((m.doc().duration() - 0.25).abs() < EPS);
    m.event(Event::Undo)?;
    set(&mut m, "time", "0.02")?;
    action(&mut m, "silence")?;
    let pause = m.session.clip().unwrap().length;
    let extra = (pause * 48_000.).round() as u64;
    let after = audio::Mixer::new(&m.session).block(48_000, extra..extra + 12_000);
    assert!((m.doc().duration() - 0.25 - pause).abs() < EPS);
    assert!((after[1][2316] - original[1][2316]).abs() < 0.0001);
    action(&mut m, "ripple-delete")?;
    assert!((m.doc().duration() - 0.25).abs() < EPS);
    let restored = audio::Mixer::new(&m.session).block(48_000, 0..12_000);
    for (a, b) in restored.iter().flatten().zip(original.iter().flatten()) {
        assert!((a - b).abs() < 0.0001);
    }
    Ok(())
}

#[test]
fn cut_and_reinsert_at_cursor_restores_the_original_sound_track() -> Result<()> {
    let d = tempfile::tempdir()?;
    let path = d.path().join("test.wav");
    impulse(&path)?;
    let mut m = Media::new(Tool::Sound, Some(&path))?;
    let original = audio::Mixer::new(&m.session).block(48_000, 0..12_000);
    m.range = Some([0.015, 0.091]);
    let text = m.copy(true)?.unwrap();
    m.paste(&text)?;
    assert!((m.doc().duration() - 0.25).abs() < EPS);
    assert!(m.doc().clips.iter().all(|c| c.layer == 0));
    let result = audio::Mixer::new(&m.session).block(48_000, 0..12_000);
    for (a, b) in original.iter().flatten().zip(result.iter().flatten()) {
        assert!((a - b).abs() < 0.0001);
    }
    Ok(())
}

#[test]
fn media_cropping_preserves_source_and_composition_aspect_across_reopen() -> Result<()> {
    let d = tempfile::tempdir()?;
    let path = d.path().join("split.png");
    image::RgbaImage::from_fn(16, 8, |x, _| {
        if x < 8 {
            Rgba([250, 20, 8, 255])
        } else {
            Rgba([8, 20, 250, 255])
        }
    })
    .save(&path)?;
    let mut m = tiny(Tool::Film)?;
    m.import(vec![path.clone()])?;
    let original = m.preview(128, 72)?;
    assert!(original.get_pixel(22, 36)[0] > 220);
    set(&mut m, "crop-l", "50")?;
    action(&mut m, "fit-picture")?;
    let pose = m.session.clip().unwrap().pose;
    assert!((pose.w * 128. - pose.h * 72.).abs() < 0.1);
    let fit = m.preview(128, 72)?;
    assert!(fit.get_pixel(22, 36)[2] < 100);
    assert!(fit.get_pixel(64, 36)[2] > 220);
    let version = m.revision();
    assert!(set(&mut m, "crop-r", "50").is_err());
    assert_eq!(version, m.revision());
    action(&mut m, "fill-picture")?;
    let filled = m.preview(128, 72)?;
    assert!(filled.get_pixel(22, 36)[2] > 220);
    let save = d.path().join("movie.ofvideo");
    m.write(&save, "")?;
    let mut restored = Media::new(Tool::Film, Some(&save))?;
    assert_eq!(restored.preview(128, 72)?, filled);
    action(&mut restored, "reset-crop")?;
    action(&mut restored, "fit-picture")?;
    assert_eq!(restored.preview(128, 72)?, original);
    assert_eq!(
        image::open(path)?.to_rgba8().get_pixel(0, 0).0,
        [250, 20, 8, 255]
    );
    Ok(())
}

#[test]
fn film_detached_audio_matches_mix_and_identical_video_dissolve_stays_opaque() -> Result<()> {
    let d = tempfile::tempdir()?;
    let wav = d.path().join("test.wav");
    impulse(&wav)?;
    let mut composer = tiny(Tool::Film)?;
    composer.import(vec![wav])?;
    action(&mut composer, "rect")?;
    set(&mut composer, "color", "F32C08")?;
    set(&mut composer, "length", "0.25")?;
    let path = d.path().join("test.mp4");
    composer.write(&path, "mp4")?;
    let mut m = Media::new(Tool::Film, Some(&path))?;
    let original = audio::Mixer::new(&m.session).block(48_000, 0..12_000);
    assert!(original.iter().flatten().any(|f| f.abs() > 0.01));
    action(&mut m, "mute-audio")?;
    assert!(audio::Mixer::new(&m.session).silent());
    action(&mut m, "mute-audio")?;
    action(&mut m, "detach-audio")?;
    assert!(m.doc().clips[0].audio_off && m.doc().clips[1].picture_off);
    assert_eq!(m.session.assets.len(), 1);
    assert_eq!(
        audio::Mixer::new(&m.session).block(48_000, 0..12_000),
        original
    );
    let save = d.path().join("split.ofvideo");
    m.write(&save, "")?;
    let reopened = Media::new(Tool::Film, Some(&save))?;
    assert_eq!(
        audio::Mixer::new(&reopened.session).block(48_000, 0..12_000),
        original
    );
    m.event(Event::Undo)?;
    action(&mut m, "duplicate")?;
    action(&mut m, "duplicate")?;
    m.session.selected = Some(1);
    action(&mut m, "crossfade")?;
    let c = &m.doc().clips;
    assert!((c[2].start - c[1].end()).abs() < EPS);
    let halfway = (c[0].end() + c[1].start) / 2.;
    assert!((c[0].envelope(halfway) - 0.5).abs() < 0.001);
    assert!((c[1].envelope(halfway) - 0.5).abs() < 0.001);
    let frame = m.renderer.frame(&m.session, halfway, 128, 72, false)?;
    let reference = m.renderer.frame(&m.session, 0., 128, 72, false)?;
    assert!(frame.get_pixel(64, 36)[0].abs_diff(reference.get_pixel(64, 36)[0]) <= 3);
    Ok(())
}

#[test]
fn web_animations_keep_frame_alpha_timing_and_non_latin_markers() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut m = tiny(Tool::Ani)?;
    action(&mut m, "transparent")?;
    action(&mut m, "rect")?;
    set(&mut m, "length", "0.25")?;
    set(&mut m, "alpha", "50")?;
    set(&mut m, "x", "25")?;
    action(&mut m, "marker")?;
    set(&mut m, "marker-name", "열기")?;
    m.seek(2. / 12.);
    action(&mut m, "split")?;
    set(&mut m, "x", "75")?;
    let expected = (0..3)
        .map(|i| m.renderer.frame(&m.session, i as f64 / 12., 128, 72, true))
        .collect::<Result<Vec<_>>>()?;
    for format in ["apng", "webp"] {
        let path = tmp.path().join(format!("shot.{format}"));
        m.write(&path, format)?;
        let reader = BufReader::new(fs::File::open(&path)?);
        let frames = if format == "apng" {
            image::codecs::png::PngDecoder::new(reader)?
                .apng()?
                .into_frames()
        } else {
            image::codecs::webp::WebPDecoder::new(reader)?.into_frames()
        }
        .collect_frames()?;
        assert_eq!(frames.len(), 3);
        let mut total = 0.;
        for (decoded, reference) in frames.iter().zip(&expected) {
            let (n, d) = decoded.delay().numer_denom_ms();
            total += n as f64 / d as f64;
            assert_eq!(decoded.buffer(), reference);
        }
        assert!((total - 250.).abs() < 0.01);
        let reopened = Media::new(Tool::Ani, Some(&path))?;
        assert!((reopened.doc().duration() - 0.25).abs() < EPS);
    }
    let path = tmp.path().join("shot.json");
    m.write(&path, "lottie")?;
    let data: serde_json::Value = serde_json::from_slice(&fs::read(path)?)?;
    assert_eq!(data["op"], 3);
    assert_eq!(data["markers"][0]["cm"], "열기");
    assert_eq!(data["layers"][0]["op"], 2);
    assert_eq!(data["layers"][1]["refId"], data["assets"][1]["id"]);
    let uri = data["assets"][1]["p"].as_str().unwrap();
    let png =
        gridcraft_engine::io::base64_decode(uri.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
    assert_eq!(image::load_from_memory(&png)?.into_rgba8(), expected[2]);
    action(&mut m, "title")?;
    set(&mut m, "text", "그림 & <텍스트>")?;
    let path = tmp.path().join("frame.svg");
    m.write(&path, "svg")?;
    let xml = fs::read_to_string(path)?;
    let doc = roxmltree::Document::parse(&xml)?;
    let path = doc
        .descendants()
        .find(|n| n.has_tag_name("path"))
        .context("SVG shape")?;
    assert!(path.attribute("d").is_some_and(|d| d.starts_with('M')));
    assert!(doc.descendants().any(|n| n.has_tag_name("image")));
    Ok(())
}

#[test]
fn track_mixer_follows_lane_across_edits_save_and_import() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("transients.wav");
    impulse(&path)?;
    let mut m = tiny(Tool::Sound)?;
    m.import(vec![path])?;
    action(&mut m, "duplicate")?;
    set(&mut m, "track-name", "첫 트랙")?;
    set(&mut m, "track-gain", "-6")?;
    set(&mut m, "track-pan", "-100")?;
    let sample = |m: &Media, i: u64| audio::Mixer::new(&m.session).sample(i as f64 / 48_000.);
    for i in [0, 12000] {
        assert!((sample(&m, i + 121)[0] - 0.125 * audio::gain(-6.)).abs() < 1e-4);
        assert_eq!(sample(&m, i + 2316)[1], 0.);
    }
    assert!(set(&mut m, "track-pan", "101").is_err());
    action(&mut m, "up")?;
    assert!((sample(&m, 14316)[1] + 0.25).abs() < 1e-4);
    action(&mut m, "track-solo")?;
    assert_eq!(sample(&m, 121)[0], 0.);
    action(&mut m, "track-mute")?;
    assert!(audio::Mixer::new(&m.session).silent());
    m.event(Event::Undo)?;
    let save = tmp.path().join("mix.ofaudio");
    m.write(&save, "")?;
    let mut reopen = Media::new(Tool::Sound, Some(&save))?;
    assert_eq!(reopen.doc().track(0).name, "첫 트랙");
    assert_eq!(sample(&reopen, 14316), sample(&m, 14316));
    reopen.import(vec![save])?;
    assert_eq!(reopen.doc().track(2).name, "첫 트랙");
    assert_eq!(sample(&reopen, 38316), sample(&m, 14316));
    Ok(())
}

#[test]
fn stored_range_moves_markers_and_preserves_composite_timing() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut m = tiny(Tool::Film)?;
    action(&mut m, "rect")?;
    action(&mut m, "enter")?;
    action(&mut m, "ellipse")?;
    set(&mut m, "color", "ff0000")?;
    set(&mut m, "fade-in", "2")?;
    set(&mut m, "range-end", "1")?;
    m.seek(2.);
    action(&mut m, "range-in")?;
    assert_eq!(m.range, Some([2., 3.]));
    m.seek(0.5);
    action(&mut m, "range-out")?;
    assert_eq!(m.range, Some([0., 0.5]));
    set(&mut m, "range-start", "0.5")?;
    set(&mut m, "range-end", "1.5")?;
    action(&mut m, "marker")?;
    set(&mut m, "marker-name", "전환")?;
    action(&mut m, "clear-range")?;
    m.seek(2.);
    action(&mut m, "marker")?;
    let save = tmp.path().join("edit.ofvideo");
    m.write(&save, "")?;
    let mut m = Media::new(Tool::Film, Some(&save))?;
    action(&mut m, "next-marker")?;
    assert_eq!(m.range, Some([0.5, 1.5]));
    let frame = |m: &mut Media, t| m.renderer.frame(&m.session, t, 128, 72, false);
    let before = frame(&mut m, 1.5)?;
    let start = frame(&mut m, 0.5)?;
    action(&mut m, "range-delete")?;
    assert_eq!(m.doc().clips.len(), 4);
    assert_eq!(m.doc().markers[0].at, 1.);
    assert_eq!(frame(&mut m, 0.5)?, before);
    m.event(Event::Undo)?;
    action(&mut m, "home")?;
    action(&mut m, "next-marker")?;
    let mp4 = tmp.path().join("selection.mp4");
    m.write(&mp4, "range-mp4")?;
    let video = Media::new(Tool::Film, Some(&mp4))?;
    assert!((video.doc().duration() - 1.).abs() < EPS);
    action(&mut m, "range-keep")?;
    assert_eq!(m.doc().duration(), 1.);
    assert_eq!(m.doc().markers[0].at, 0.);
    assert_eq!(frame(&mut m, 0.)?, start);
    action(&mut m, "remove-marker")?;
    assert!(m.doc().markers.is_empty());
    Ok(())
}

#[test]
fn podcast_lanes_are_selectable_and_downmix_before_pan() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let source = tmp.path().join("mic.wav");
    impulse(&source)?;
    let mut m = tiny(Tool::Sound)?;
    action(&mut m, "podcast")?;
    assert_eq!(m.doc().tracks.len(), 3);
    assert!(m.doc().track(0).mono && m.doc().track(1).mono && !m.doc().track(2).mono);
    m.event(Event::Undo)?;
    assert!(m.doc().tracks.is_empty());
    m.event(Event::Redo)?;
    m.import(vec![source.clone()])?;
    let mut mix = audio::Mixer::new(&m.session);
    let [l, r] = mix.sample(121. / 48_000.);
    assert!((l - 0.0625).abs() < 1e-4 && l == r);
    m.view(size())?;
    click(&mut m, [20., 473.], [20., 473.])?;
    assert_eq!(m.session.layer(), Some(1));
    set(&mut m, "track-name", "두 번째 마이크")?;
    m.import(vec![source])?;
    assert_eq!(m.doc().clips[1].layer, 1);
    assert_eq!(m.doc().clips[1].start, 0.);
    assert_eq!(m.doc().duration(), 0.25);
    set(&mut m, "track-pan", "100")?;
    let [l, r] = audio::Mixer::new(&m.session).sample(121. / 48_000.);
    assert!((l - 0.0625).abs() < 1e-4 && (r - 0.125).abs() < 1e-4);
    let path = tmp.path().join("show.ofaudio");
    m.write(&path, "")?;
    let reopened = Media::new(Tool::Sound, Some(&path))?;
    assert_eq!(reopened.doc().track(1).name, "두 번째 마이크");
    assert!(reopened.doc().track(1).mono && !reopened.doc().track(2).mono);
    Ok(())
}

#[test]
fn animated_and_composited_titles_are_editable_in_one_history_step() -> Result<()> {
    let mut a = tiny(Tool::Ani)?;
    action(&mut a, "fly-title")?;
    assert_eq!(a.take_focus().as_deref(), Some("text"));
    set(&mut a, "text", "반가워요")?;
    set(&mut a, "frame-count", "16")?;
    set(&mut a, "frame", "1")?;
    let first = a.preview(128, 72)?;
    set(&mut a, "frame", "16")?;
    assert_ne!(first, a.preview(128, 72)?);
    assert_eq!(a.doc().clips[0].keys.len(), 2);
    assert!((a.doc().duration() - 16. / 12.).abs() < EPS);
    let mut e = tiny(Tool::Effect)?;
    action(&mut e, "title-card")?;
    assert_eq!(e.doc().clips.len(), 2);
    assert_eq!(e.doc().clips[0].color, 0x173762);
    e.seek(0.5);
    action(&mut e, "split-all")?;
    assert_eq!(e.doc().clips.len(), 4);
    assert_eq!(e.doc().clips.iter().filter(|c| c.start == 0.5).count(), 2);
    e.event(Event::Undo)?;
    assert_eq!(e.doc().clips.len(), 2);
    e.event(Event::Undo)?;
    assert!(e.doc().clips.is_empty());
    Ok(())
}

#[test]
fn camera_pan_zoom_inverse_and_topmost_camera_follow_the_playhead() -> Result<()> {
    let mut m = tiny(Tool::Effect)?;
    action(&mut m, "rect")?;
    set(&mut m, "x", "25")?;
    action(&mut m, "camera")?;
    set(&mut m, "x", "25")?;
    set(&mut m, "angle", "30")?;
    set(&mut m, "w", "150")?;
    action(&mut m, "push-in")?;
    let pose = m.doc().clips[0].pose;
    let a = m.doc().camera(0., false);
    let point = a.project(pose);
    assert_eq!((point.x, point.y), (50., 50.));
    assert!((point.w - 33.).abs() < 0.01);
    let mut moved = pose;
    moved.x = 40.;
    moved.y = 70.;
    let p = a.project(moved);
    let [u, v] = a.world([p.x / 100., p.y / 100.]);
    assert!((u - 0.4).abs() < 1e-5 && (v - 0.7).abs() < 1e-5);
    assert!(m.doc().camera(2., false).zoom > a.zoom);
    assert_eq!(m.preview(128, 72)?.get_pixel(64, 36)[0], 0x91);
    action(&mut m, "camera")?;
    assert_eq!(m.doc().camera(0., false).zoom, 1.);
    action(&mut m, "mute")?;
    assert_eq!(m.doc().camera(0., false).zoom, 1.5);
    m.event(Event::Undo)?;
    assert_eq!(m.doc().camera(0., false).zoom, 1.);
    Ok(())
}

#[test]
fn keyed_lights_and_partial_adjustments_composite_in_order_and_roundtrip() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut m = tiny(Tool::Effect)?;
    action(&mut m, "transparent")?;
    action(&mut m, "rect")?;
    set(&mut m, "w", "80")?;
    set(&mut m, "h", "80")?;
    set(&mut m, "color", "#c00000")?;
    action(&mut m, "adjustment")?;
    set(&mut m, "w", "50")?;
    set(&mut m, "x", "25")?;
    let image = m.preview(128, 72)?;
    let p = image.get_pixel(32, 36);
    assert_eq!(p[0], p[1]);
    assert_eq!(image.get_pixel(96, 36).0, [192, 0, 0, 255]);
    action(&mut m, "light")?;
    set(&mut m, "x", "25")?;
    action(&mut m, "key")?;
    let left = m.preview(128, 72)?;
    assert!(left.get_pixel(32, 36)[1] > p[1]);
    assert_eq!(left.get_pixel(0, 0)[3], 0);
    m.seek(1.);
    set(&mut m, "x", "75")?;
    let right = m.preview(128, 72)?;
    assert_eq!(right.get_pixel(32, 36), p);
    assert!(right.get_pixel(96, 36)[1] > 0);
    assert!(
        m.write(&tmp.path().join("no.json"), "vector-lottie")
            .is_err()
    );
    let path = tmp.path().join("lighting.ofmotion");
    m.write(&path, "")?;
    let mut n = Media::new(Tool::Effect, Some(&path))?;
    n.seek(1.);
    assert_eq!(right, n.preview(128, 72)?);
    Ok(())
}

#[test]
fn lottie_keeps_shape_layers_beziers_korean_outlines_and_camera_motion() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut m = tiny(Tool::Ani)?;
    action(&mut m, "ellipse")?;
    action(&mut m, "title")?;
    set(&mut m, "text", "그림")?;
    action(&mut m, "rise")?;
    action(&mut m, "camera")?;
    action(&mut m, "push-in")?;
    action(&mut m, "marker")?;
    set(&mut m, "marker-name", "시작")?;
    let path = tmp.path().join("shapes.json");
    m.write(&path, "vector-lottie")?;
    let v: serde_json::Value = serde_json::from_slice(&fs::read(path)?)?;
    assert!(v["assets"].as_array().unwrap().is_empty());
    assert_eq!(v["markers"][0]["cm"], "시작");
    let layers = v["layers"].as_array().unwrap();
    assert_eq!(layers.len(), 3);
    assert_eq!(layers[2]["ty"], 1);
    assert!(layers[0]["shapes"].as_array().unwrap().len() > 2);
    assert_eq!(layers[0]["ks"]["o"]["a"], 1);
    assert_eq!(layers[0]["ks"]["o"]["k"][0]["s"][0], 0.);
    assert_eq!(layers[1]["ks"]["s"]["a"], 1);
    let path = &layers[1]["shapes"][0]["ks"]["k"];
    assert_eq!(path["c"], true);
    assert_eq!(
        path["v"].as_array().unwrap().len(),
        path["o"].as_array().unwrap().len()
    );
    assert!(
        path["o"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v[0].as_f64().unwrap().abs() > 0.1)
    );
    Ok(())
}

#[test]
fn stereo_and_echo_are_seekable_and_survive_a_cut_and_reopen() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("snap.wav");
    impulse(&path)?;
    let mut m = tiny(Tool::Sound)?;
    m.event(Event::Files("drop".into(), vec![path]))?;
    set(&mut m, "echo-level", "50")?;
    set(&mut m, "echo-delay", "20")?;
    set(&mut m, "echo-count", "2")?;
    action(&mut m, "audio-invert")?;
    action(&mut m, "audio-swap")?;
    let first = 121. / 48000.;
    let mut mixer = audio::Mixer::new(&m.session);
    for (delay, v) in [(0.04, -0.03125), (0., -0.125), (0.02, -0.0625), (0.06, 0.)] {
        let [l, r] = mixer.sample(first + delay);
        assert!(l.abs() < 1e-5 && (r - v).abs() < 1e-5);
    }
    m.seek(0.01);
    action(&mut m, "split")?;
    let project = tmp.path().join("echo.ofaudio");
    m.write(&project, "")?;
    let m = Media::new(Tool::Sound, Some(&project))?;
    let [_, r] = audio::Mixer::new(&m.session).sample(first + 0.02);
    assert!((r + 0.0625).abs() < 1e-5);
    Ok(())
}

#[test]
fn panel_buttons_prioritize_the_chosen_group_and_retain_other_commands() -> Result<()> {
    let mut m = tiny(Tool::Effect)?;
    for (id, label) in [
        ("stage-panel", "장면과 효과"),
        ("timeline-panel", "재생 헤드"),
        ("output", "내보내기"),
        ("library-panel", "미디어 보관함"),
    ] {
        action(&mut m, id)?;
        let view = m.view(size())?;
        assert!(matches!(view.side.first(),Some(Control::Section(name)) if name==label));
        assert!(
            view.side
                .iter()
                .any(|c| matches!(c,Control::Button{id,..} if id=="camera"))
        );
    }
    assert_eq!(m.revision(), 0);
    assert!(
        m.toolbar()
            .iter()
            .any(|c| matches!(c, Control::Button {id,..} if id=="solid-layer"))
    );
    action(&mut m, "solid-layer")?;
    set(&mut m, "color", "#1A4BA5")?;
    let solid = m.preview(128, 72)?;
    for (x, y) in [(2, 2), (64, 36), (125, 69)] {
        assert_eq!(solid.get_pixel(x, y).0, [0x1A, 0x4B, 0xA5, 255]);
    }
    action(&mut m, "camera")?;
    assert!(
        matches!(m.view(size())?.side.first(),Some(Control::Section(name)) if name=="선택한 클립")
    );
    Ok(())
}

#[test]
fn film_track_gap_respects_sync_lock_and_preserves_other_lanes_on_save() -> Result<()> {
    let mut m = tiny(Tool::Film)?;
    action(&mut m, "rect")?;
    set(&mut m, "time", "5")?;
    action(&mut m, "ellipse")?;
    action(&mut m, "track-add")?;
    set(&mut m, "time", "4")?;
    action(&mut m, "title")?;
    assert_eq!(m.session.clip().unwrap().layer, 1);
    action(&mut m, "track-add")?;
    set(&mut m, "time", "6")?;
    action(&mut m, "rect")?;
    assert_eq!(m.session.clip().unwrap().layer, 2);
    m.session.selected = None;
    m.session.lane = Some(0);
    set(&mut m, "time", "4")?;
    let before = m.revision();
    let bar = m.toolbar();
    for name in [
        "prev-edit",
        "next-edit",
        "snap",
        "close-gap",
        "split-all",
        "range-in",
        "range-out",
    ] {
        assert!(
            bar.iter()
                .any(|c| matches!(c, Control::Button {id,..} if id==name))
        );
    }
    assert!(action(&mut m, "close-gap").is_err());
    assert_eq!(m.revision(), before);
    m.session.lane = Some(1);
    action(&mut m, "sync-lock")?;
    m.session.lane = Some(0);
    action(&mut m, "close-gap")?;
    let starts = |m: &Media| m.doc().clips.iter().map(|c| c.start).collect::<Vec<_>>();
    assert_eq!(starts(&m), [0., 3., 4., 4.]);
    assert_eq!(m.time, 3.);
    m.event(Event::Undo)?;
    assert_eq!(starts(&m), [0., 5., 4., 6.]);
    m.event(Event::Redo)?;
    action(&mut m, "next-edit")?;
    assert_eq!(m.time, 4.);
    action(&mut m, "prev-edit")?;
    assert_eq!(m.time, 3.);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("trim.ofvideo");
    m.write(&path, "")?;
    let restored = Media::new(Tool::Film, Some(&path))?;
    assert!(restored.doc().track(1).sync_unlocked);
    assert!(!restored.doc().track(2).sync_unlocked);
    assert_eq!(starts(&restored), starts(&m));
    Ok(())
}

#[test]
fn sound_transport_skips_five_seconds_and_stops_at_both_ends() -> Result<()> {
    let mut m = tiny(Tool::Sound)?;
    action(&mut m, "silence")?;
    set(&mut m, "length", "8")?;
    let revision = m.revision();
    for (id, time) in [
        ("forward", 5.),
        ("forward", 8.),
        ("rewind", 3.),
        ("rewind", 0.),
    ] {
        assert!(
            m.toolbar()
                .iter()
                .any(|c| matches!(c, Control::Button {id:name,..} if name==id))
        );
        action(&mut m, id)?;
        assert!((m.time - time).abs() < EPS);
    }
    assert_eq!(m.revision(), revision);
    Ok(())
}
