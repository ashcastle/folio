//! Walk a reviewed set of controls on the reopened test project. Never
//! dispatch file, device, clipboard, playback or export operations. Each
//! newly visible inspector is probed up to the command boundary only.
use super::*;
use crate::studio::api::Control;

fn route(tool: &str) -> &'static [&'static str] {
    match tool {
        "solid" => &[
            "view",
            "select",
            "tree",
            "params",
            "more",
            "assembly",
            "select",
            "measure",
            "export",
            "box",
            "component.new",
            "apply",
            "box",
            "component.new",
            "apply",
            "fit",
            "assembly",
            "first-part",
            "second-part",
            "kind:revolute",
            "joint.built",
            "motion",
            "assembly",
            "select",
            "sketch.xy",
            "sketch.more",
            "constraints",
        ],
        "grid" => &[
            "cells",
            "formulas",
            "data",
            "charts",
            "pivots",
            "sheet",
            "page-setup",
            "output",
            "find",
        ],
        "pdf" => &[
            "pages",
            "comments",
            "forms",
            "stamps",
            "compare-panel",
            "output",
            "tools",
            "find",
        ],
        "word" => &["moreFormat", "pageSetup", "find"],
        "hwp" => &["running.settings", "memo.list", "edit:find"],
        "deck" => &["find", "master"],
        "sound" => &[
            "timeline-panel",
            "mixer-panel",
            "library-panel",
            "output",
            "clip-panel",
        ],
        "film" | "ani" | "effect" => &[
            "timeline-panel",
            "stage-panel",
            "mixer-panel",
            "library-panel",
            "output",
            "clip-panel",
        ],
        "cad" | "vector" | "fig" => &["select.all", "layers", "export"],
        "design" => &["select.all", "export"],
        "photo" => &[
            "panel.adjust",
            "panel.size",
            "panel.filters",
            "panel.export",
            "panel.layers",
            "mask-add",
        ],
        "texture" => &[
            "panel.channels",
            "panel.size",
            "panel.bake",
            "panel.export",
            "panel.layers",
            "mask-add",
        ],
        "material" => &[
            "panel.graph",
            "panel.export",
            "panel.nodes",
            "select-all",
            "add-frame",
        ],
        "batch" => &["panel.adjust", "panel.size"],
        "light" => &["panel.adjust", "crop"],
        _ => &[],
    }
}

pub(super) fn click_button(
    handle: Handle,
    cx: &mut AsyncApp,
    tool: &str,
    key: &str,
) -> Result<String> {
    let (side, index, caption, scroll, list) = handle.read_with(cx, |d, cx| -> Result<_> {
        let p = d.pane().context("도구 탭 누락")?.read(cx);
        ensure!(p.id == tool, "{tool} 도구 탭이 바뀌었습니다.");
        let view = &p.frame.as_ref().context("화면 누락")?.view;
        for (side, items) in [(false, &view.toolbar), (true, &view.side)] {
            for (index, item) in items.iter().enumerate() {
                if let Control::Button { id, label, .. } = item
                    && id == key
                {
                    ensure!(
                        icons::action(tool, item, 17.).is_some(),
                        "{key} 아이콘 누락"
                    );
                    return Ok((
                        side,
                        index,
                        label.clone(),
                        p.toolbar_scroll.clone(),
                        p.properties.clone(),
                    ));
                }
            }
        }
        anyhow::bail!("{tool} · {key} 버튼 누락")
    })??;
    if !side {
        scroll.set_offset(Default::default());
    }
    let pos = loop {
        if let Some(point) = interactions::probe(handle, cx, side, index)? {
            break point;
        }
        if side {
            list.scroll_to(gpui::ListOffset {
                item_ix: index,
                offset_in_item: px(0.),
            });
            break interactions::probe(handle, cx, true, index)?
                .context("속성 단추가 가려졌습니다.")?;
        }
        let x = scroll.offset().x;
        ensure!(
            x > -scroll.max_offset().x,
            "{tool} · {key} 도구가 가려졌습니다."
        );
        interactions::click(handle, cx, "tools-down")?;
        ensure!(scroll.offset().x < x, "{tool} · {key} 스크롤 실패");
    };
    interactions::dispatch(handle, cx, pos)?;
    eprintln!("Folio button {key} click at {pos:?}");
    Ok(caption)
}

async fn activate(handle: Handle, cx: &mut AsyncApp, tool: &str, key: &str) -> Result<String> {
    let caption = click_button(handle, cx, tool, key)?;
    settle(handle, cx).await?;
    // An input that already owns focus renders its editor instead of the
    // button that enters it. Exercise the live input, then probe the row.
    if matches!(key, "find" | "edit:find") {
        use gpui::EntityInputHandler;
        let query = match tool {
            "word" | "grid" => "서울",
            "deck" => "발표",
            "hwp" | "pdf" => "한글",
            _ => anyhow::bail!("검색 예제 누락"),
        };
        handle.update(cx, |d, w, cx| -> Result<()> {
            let p = d.pane().context("도구 탭 누락")?.read(cx);
            let input = p.editing().context("찾기 입력란 누락")?.clone();
            input.update(cx, |e, cx| e.replace_text_in_range(None, query, w, cx));
            Ok(())
        })??;
        interactions::shortcut(handle, cx, "enter")?;
        settle(handle, cx).await?;
        ensure!(handle.read_with(cx, |d,cx| d.pane().is_some_and(|p| {
            p.read(cx).frame.as_ref().is_some_and(|frame| frame.view.side.iter().any(|row|
                matches!(row, Control::Field{id,value,..} if matches!(id.as_str(),"search"|"query"|"find") && value==query)
            ))
        }))?, "{tool}에서 검색어가 반영되지 않았습니다.");
    }
    if handle.read_with(cx, |d, cx| {
        d.pane().is_some_and(|p| p.read(cx).editing().is_some())
    })? {
        interactions::shortcut(handle, cx, "escape")?;
        settle(handle, cx).await?;
    }
    handle.read_with(cx, |d, cx| -> Result<()> {
        let p = d.pane().context("도구 탭 누락")?.read(cx);
        ensure!(
            p.id == tool && p.error.is_none(),
            "{tool} · {key} 패널 오류 {:?}",
            p.error
        );
        p.properties.scroll_to(gpui::ListOffset {
            item_ix: 0,
            offset_in_item: px(0.),
        });
        Ok(())
    })??;
    Ok(caption)
}

pub(super) async fn check(handle: Handle, cx: &mut AsyncApp, out: &Path, tool: &str) -> Result<()> {
    let root = out.join("panels").join(tool);
    let mut index = Vec::new();
    let mut checked = vec![tools::toolbar(handle, cx, tool)?];
    ensure!(!route(tool).is_empty(), "{tool} 속성 패널 검사 누락");
    for (n, key) in route(tool).iter().enumerate() {
        // The fixture creates two separate parts. Resolve their live IDs
        // from the inspector, as the numeric handles are model-specific.
        let command = if tool == "solid" && matches!(*key, "first-part" | "second-part") {
            let which = usize::from(*key == "second-part");
            handle
                .read_with(cx, |d, cx| {
                    d.pane()?
                        .read(cx)
                        .frame
                        .as_ref()?
                        .view
                        .side
                        .iter()
                        .filter_map(|item| match item {
                            Control::Button { id, .. } if id.starts_with("part:") => {
                                Some(id.clone())
                            }
                            _ => None,
                        })
                        .nth(which)
                })?
                .context("조인트의 대상 부품 누락")?
        } else {
            (*key).to_owned()
        };
        let label = activate(handle, cx, tool, &command)
            .await
            .with_context(|| format!("{tool} · {key} 열기"))?;
        if tool == "solid" && *key == "box" {
            let distance = 100 * route(tool)[..=n].iter().filter(|s| **s == "box").count();
            handle.update(cx, |d, _, cx| {
                d.pane().unwrap().update(cx, |p, cx| {
                    p.input(Event::Value("x".into(), distance.to_string()), cx)
                })
            })?;
            settle(handle, cx).await?;
        }
        let dir = root.join(n.to_string());
        std::fs::create_dir_all(&dir)?;
        let scroll = handle.read_with(cx, |d, cx| {
            d.pane().unwrap().read(cx).toolbar_scroll.clone()
        })?;
        scroll.set_offset(Default::default());
        capture(handle, cx, &dir, tool).await?;
        let buttons = tools::toolbar(handle, cx, tool)?;
        if !checked.contains(&buttons) {
            interactions::check_commands(handle, cx, &dir, tool, &scroll, &buttons).await?;
            checked.push(buttons);
        }
        interactions::check_properties(handle, cx, &dir, tool)
            .await
            .with_context(|| format!("{tool} · {key} 속성 확인"))?;
        index.push(serde_json::json!({"key":key,"label":label}));
        eprintln!("Folio context {tool} {key} OK");
    }
    std::fs::write(root.join("index.json"), serde_json::to_vec_pretty(&index)?)?;
    Ok(())
}
