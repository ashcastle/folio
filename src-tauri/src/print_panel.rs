//! Keep WebKit, mixed-size documents and PDFKit consistent in the Mac print panel.
use objc2_app_kit::{NSPrintOperation, NSPrintPanelOptions as Options};
use objc2_foundation::NSString;

fn job_name(name: Option<&str>) -> String {
    // AppKit may suggest this as the name when saving to PDF. Do not expose
    // directories, an embedded HTML URL, or the hidden printing window's title.
    let leaf = name
        .unwrap_or_default()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default();
    let clean: String = leaf.chars().filter(|c| !c.is_control()).take(200).collect();
    let clean = clean.trim();
    let stem = match clean.rsplit_once('.') {
        Some((base, ext))
            if matches!(
                ext.to_ascii_lowercase().as_str(),
                "docx" | "hwp" | "hwpx" | "xlsx" | "pptx" | "pdf" | "md"
            ) =>
        {
            base.trim()
        }
        _ => clean,
    };
    if stem.trim_matches('.').is_empty() {
        "Folio 문서".into()
    } else {
        stem.into()
    }
}

fn panel_options(defaults: Options, mixed_paper: bool) -> Options {
    let common = defaults
        | Options::ShowsPreview
        | Options::ShowsCopies
        | Options::ShowsPageRange
        | Options::ShowsScaling;
    // MixedPrintView selects paper and orientation per page as it draws.
    if mixed_paper {
        common
    } else {
        common | Options::ShowsPaperSize | Options::ShowsOrientation
    }
}

pub(crate) fn configure(operation: &NSPrintOperation, title: Option<&str>, mixed_paper: bool) {
    operation.setJobTitle(Some(&NSString::from_str(&job_name(title))));
    operation.setShowsPrintPanel(true);
    operation.setShowsProgressPanel(true);
    let panel = operation.printPanel();
    panel.setOptions(panel_options(panel.options(), mixed_paper));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn print_title_only_contains_the_document_name() {
        assert_eq!(
            job_name(Some("/private/업무/12.17 보고서.DOCX")),
            "12.17 보고서"
        );
        assert_eq!(job_name(Some("자료\\제안\n서.pdf")), "제안서");
        assert_eq!(job_name(Some("견적 1.2")), "견적 1.2");
        assert_eq!(job_name(None), "Folio 문서");
        assert_eq!(job_name(Some(".pptx")), "Folio 문서");
    }

    #[test]
    fn native_panels_keep_the_preview_and_respect_mixed_paper() {
        let common = Options::ShowsCopies
            | Options::ShowsPageRange
            | Options::ShowsPreview
            | Options::ShowsScaling;
        let paper = Options::ShowsPaperSize | Options::ShowsOrientation;
        let existing = Options::ShowsPageSetupAccessory;
        assert!(panel_options(existing, false).contains(common | paper | existing));
        assert!(panel_options(Options::empty(), true).contains(common));
        assert!(!panel_options(Options::empty(), true).intersects(paper));
    }
}
