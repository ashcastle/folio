"""Build the Solid toolbar from open v0.30.1 artwork and original Folio paths.

Only the *names* of newer masters are used. Never include icons/design/svg in
the application. Unknown names and changes of inventory must stop the build.
All new paths below are drawn in the engine's role palette, on a 64-unit grid.
"""

from hashlib import sha256
import json
from pathlib import Path
import re
import sys
from xml.etree import ElementTree

BASE = "a96af8931b1a344a15d05087961fe4fe3c8e5fa63c954dffd34b5db62fbc9e10"
LINE = "currentColor"
FACE = "#b9ddf8"
BLUE = "#236ead"
LIT = "#e2e8ef"
SHADE = "#8e9faf"
INK = "#34465b"


def line(d, color=LINE, size=4, fill="none"):
    return (f'<path d="{d}" fill="{fill}" stroke="{color}" stroke-width="{size}" '
            'stroke-linecap="round" stroke-linejoin="round"/>')


def disc(x, y, radius, color=LINE, size=4, fill="none"):
    return (f'<circle cx="{x}" cy="{y}" r="{radius}" fill="{fill}" '
            f'stroke="{color}" stroke-width="{size}"/>')


def window(name, small):
    edge = 6 if small else 4
    box = line("M6 12L58 12L58 52L6 52Z M7 23L57 23", size=edge)
    return box + line({
        "window_here": "M21 37L29 44L43 30",
        "window_other": "M20 43L43 31M32 31L43 31L43 42",
    }[name], size=edge)


def drag(scope, color=LINE):
    cursor = line("M12 6L12 47L22 38L31 56L39 52L30 34L43 33Z", color)
    return cursor + {
        "none": line("M41 6L56 21M56 6L41 21", color),
        "assembly": line("M37 14L47 7L58 14L47 21Z M37 14L37 24M58 14L58 26L50 31M47 21L47 25", color),
        "joint": disc(43, 13, 6, color) + line("M48 17L54 22", color) + disc(55, 25, 4, color),
        "subassembly": line("M37 7L57 7L57 22L37 22Z M47 23L47 30L56 30", color),
    }[scope]


# Joint diagrams. Shared geometry for a flat annotation and a bevelled part.
SYMBOLS = {
    "bevel": "M17 10L17 47L47 16", "edge": "M12 13Q28 14 28 30L28 47M52 13Q36 14 36 30L36 47",
    "fillet": "M16 47L16 15L49 47Z", "flare_bevel": "M22 11L22 47Q22 20 51 14",
    "flare_v": "M8 14Q32 18 32 47Q32 18 56 14", "hy": "M18 10L18 48M18 33L48 12",
    "j": "M22 10L22 48L22 36Q53 36 48 10", "jj": "M21 6L21 56M21 31Q49 31 48 9M21 31Q49 31 48 53",
    "k": "M18 8L18 56M48 8L18 31L48 56", "plug": "M12 46L12 26L52 26L52 46",
    "seam": "M7 24L57 24M7 34L57 34M32 12A17 17 0 1 1 31 12Z",
    "spot": "M32 15A16 16 0 1 1 31 15Z", "square": "M22 14L22 48M42 14L42 48",
    "stud": "M15 24L49 24M32 24L32 48M24 15L40 15", "surfacing": "M10 47Q12 21 32 40Q53 20 54 47",
    "tack": "M13 46L34 17L34 46M46 28L46 46", "u": "M14 11Q14 35 32 35Q50 35 50 11M32 35L32 48",
    "uu": "M13 8Q13 25 32 25Q51 25 51 8M32 25L32 39M13 55Q13 39 32 39Q51 39 51 55",
    "v": "M10 12L32 47L54 12", "x": "M12 8L52 56M52 8L12 56",
    "y": "M10 12L32 34L54 12M32 34L32 48",
}


def weld_detail(key):
    if key.startswith("symbol_"):
        name = key[7:]
        axis = 31 if name in {"jj", "k", "uu", "x", "spot"} else 47
        return line(f"M5 {axis}L59 {axis}" + SYMBOLS[name])
    if key.startswith("contour_") or key.startswith("face_"):
        group, profile = key.rsplit("_", 1)
        joint = {
            "face": "M7 49L57 49M15 39L49 39",
            "contour_butt": "M5 37L16 37L32 54L48 37L59 37",
            "contour_fillet": "M12 29L12 53L53 53M18 35L46 48",
            "contour_plug": "M5 37L18 37L18 52L46 52L46 37L59 37",
            "contour_edge": "M8 31Q27 29 27 44L27 55M56 31Q37 29 37 44L37 55",
        }[group]
        curve = {
            "standard": "M12 26L24 15L40 15L52 26", "flat": "M12 17L52 17",
            "concave": "M12 10Q32 33 52 10", "convex": "M12 24Q32 1 52 24",
            "blended": "M7 22C20 22 18 10 32 10C46 10 44 22 57 22",
            "none": "M12 16L22 16M42 16L52 16M27 22L37 10",
        }[profile]
        return line(joint) + line(curve, size=5)
    return line({
        "both_sides": "M5 32L59 32M16 24L32 8L48 24ZM16 40L32 56L48 40Z",
        "corner_mitre": "M8 53L8 9L55 9L55 25L24 25L24 53ZM8 9L24 25",
        "corner_wrap": "M8 53L8 9L55 9L55 25L24 25L24 53ZM8 25L24 25",
        "end_rounded": "M8 19L43 19C61 19 61 45 43 45L8 45", "end_square": "M8 19L53 19L53 45L8 45",
        "end_tapered": "M8 19L33 19L57 32L33 45L8 45",
        "extent_chain": "M6 22L19 22M26 22L39 22M46 22L59 22M6 42L19 42M26 42L39 42M46 42L59 42",
        "extent_staggered": "M6 22L19 22M32 22L45 22M19 42L32 42M45 42L58 42",
        "flag_all_around": "M7 53L28 32L58 32M28 22A10 10 0 1 0 29 22Z",
        "flag_field": "M7 53L28 32L58 32M28 32L28 7L50 14L28 21",
        "flag_tack": "M7 53L28 32L58 32M28 7L28 30M28 7L47 27",
        "flip_side": "M6 33L58 33M30 24L19 24L19 12M46 42L46 54L34 54M13 17Q31 0 51 20L41 20",
        "show_passes": "M7 12L32 52L57 12M20 31Q32 18 44 31M25 40Q32 31 39 40",
        "show_penetration": "M6 20L58 20M6 40L22 40L32 51L42 40L58 40M32 6L32 32M25 26L32 33L39 26",
        "show_section": "M6 49L6 21L18 21L32 41L46 21L58 21L58 49ZM11 39L20 30M43 39L53 29",
        "side_arrow": "M6 48L22 32L57 32M26 32L26 52L46 32M6 37L6 48L17 48",
        "side_both": "M6 48L22 32L57 32M26 32L26 52L46 32L26 12ZM6 37L6 48L17 48",
        "side_other": "M6 48L22 32L57 32M26 32L26 12L46 32M6 37L6 48L17 48",
        "tangent_chain": "M7 46L30 46Q52 46 52 14M23 38L30 46L23 54M44 22L52 14L60 22",
        "tint_concave": "M9 12Q32 41 55 12L32 53ZM27 27L20 34M40 27L28 44",
    }[key])


def flat(key):
    if key.startswith("weld_"):
        return weld_detail(key[5:])
    if key.startswith("drag_"):
        return drag(key[5:])
    panel = "M7 11L57 11L57 53L7 53Z"
    if key.startswith("panel_"):
        return line(panel + {
            "dock_bottom": "M8 37L56 37M16 45L48 45", "dock_left": "M23 12L23 52M15 21L15 43",
            "dock_right": "M41 12L41 52M49 21L49 43",
            "float": "M17 23L45 23L45 44L17 44ZM18 30L44 30",
            "popout": "M15 44L40 19M28 19L40 19L40 31", "reset_height": "M13 32L51 32M32 18L32 46M24 39L32 46L40 39",
        }[key[6:]])
    if key.startswith("prefs_"):
        return line({
            "appearance": "M32 9A23 23 0 1 1 31 9ZM32 9L32 55M33 17L42 17M33 27L49 27M33 37L49 37M33 47L42 47",
            "assistant": "M10 19L54 19L54 51L10 51ZM32 8L32 18M23 29L23 33M41 29L41 33M24 42L40 42",
            "design": "M7 47L45 9L55 19L17 57L7 57ZM37 17L46 26M9 8L25 8L9 24Z",
            "general": "M8 16L20 16M32 16L56 16M8 32L34 32M46 32L56 32M8 48L14 48M26 48L56 48",
            "graphics": panel+"M8 43L21 27L32 38L39 30L56 47M41 19L48 19",
            "layout": panel+"M8 23L56 23M27 24L27 51M27 37L56 37",
            "mouse3d": "M7 39L32 25L57 39L32 54ZM20 32L20 20C20 8 44 8 44 20L44 32Q32 43 20 32M20 20Q32 30 44 20",
            "navigation": "M6 31L57 8L34 56L28 36Z",
            "pen": "M12 54L15 25L43 8L57 22L40 49ZM34 15L49 30M12 54L29 37M26 34L31 39",
            "plugins": "M16 21L48 21L48 35L33 47L33 57M16 21L16 35L33 47M23 7L23 21M41 7L41 21",
            "shortcuts": "M5 15L59 15L59 49L5 49ZM14 25L16 25M25 25L27 25M36 25L38 25M47 25L49 25M19 38L45 38",
            "sketch": "M7 54L7 10L51 54ZM17 45L17 35L27 45ZM29 16L54 41M44 11L53 20",
            "tools": "M12 53L8 49L29 28Q25 11 41 8L37 18L46 27L56 23Q53 39 36 35L16 57Z",
        }[key[6:]]) + (disc(26, 16, 6)+disc(40, 32, 6)+disc(20, 48, 6) if key == "prefs_general" else "")
    return line({
        "briefcase": "M6 19L58 19L58 51L6 51ZM22 18L22 10L42 10L42 18M6 31L58 31M28 32L28 38L36 38L36 32",
        "discord": "M8 10L56 10L56 44L28 44L15 55L15 44L8 44ZM18 23L46 23M18 33L37 33",
        "kofi": "M32 55L11 33C-4 11 22 1 32 19C42 1 68 11 53 33Z",
        "document_browser": "M13 6L38 6L49 17L49 27M13 6L13 55L28 55M22 18L34 18M22 28L28 28M40 29A11 11 0 1 1 39 29ZM48 48L57 57",
        "find_kinds": "M7 7L24 7L24 24L7 24ZM43 6L55 24L31 24ZM30 32A11 11 0 1 0 31 32ZM39 50L52 59",
        "isolate": "M6 19L6 7L19 7M45 7L58 7L58 19M58 45L58 57L45 57M19 57L6 57L6 45M22 22L42 22L42 42L22 42Z",
        "unisolate": "M6 7L25 7L25 26L6 26ZM39 7L58 7L58 26L39 26ZM6 38L25 38L25 57L6 57ZM39 38L58 38L58 57L39 57Z",
        "line_width_ideal": "M8 15L56 15M8 32L56 32M8 49L56 49", "line_width_paper": "M8 14L56 14M8 29L56 29L56 34L8 34ZM8 46L56 46L56 54L8 54Z",
        "link": "M24 21L34 11C50 -3 69 17 51 32L42 41M40 43L30 53C14 67 -5 47 13 32L22 23M23 41L41 23",
        "link_broken": "M29 16L34 11C50 -3 69 17 51 32L46 37M35 48L30 53C14 67 -5 47 13 32L18 27M12 10L22 19M42 44L52 53",
        "refresh": "M55 27C53 9 24 0 11 23M11 11L11 23L24 23M9 37C11 55 40 64 53 41M41 41L53 41L53 53",
        "reload": "M50 20C28 -9 -7 26 17 49C36 67 58 46 54 32M50 7L50 20L37 20",
        "reset": "M12 20C32 -8 69 26 46 48C30 66 8 49 8 35M12 7L12 20L25 20M32 22L32 35L42 39",
        "review_mark": "M7 28L18 39L41 14M22 44L30 52L58 22",
        "sort_by": "M10 13L36 13M10 29L30 29M10 45L23 45M47 10L47 53M37 43L47 53L57 43",
        "swap": "M7 20L55 20L45 10M55 44L7 44L17 54",
        "turn_around": "M8 50L8 28C8 0 53 0 53 28L53 50M42 39L53 50L63 39",
    }[key])


def drawing(name):
    page = line("M6 5L38 5L48 15L48 57L6 57Z", INK, 3, LIT)
    page += line("M37 6L37 16L47 16M13 48L23 48M13 41L18 41", INK, 3)
    detail = {
        "align_annotations": "M14 24L55 24M17 32L29 32L29 39L17 39ZM39 32L51 32L51 47L39 47Z",
        "align_views": "M15 24L29 24L29 39L15 39ZM38 27L56 27L56 36L38 36ZM12 45L58 45",
        "auto_balloon": "M31 19A12 12 0 1 1 30 19ZM39 40L54 53M52 8L52 20M46 14L58 14",
        "balloon": "M29 18A13 13 0 1 1 28 18ZM38 40L54 54M26 29L30 25L30 37",
        "base_view": "M16 24L54 24L54 50L16 50ZM16 39L34 39L34 24M44 31L44 42",
        "centre_line": "M12 34L25 34M32 34L35 34M42 34L57 34M20 23L48 23M20 45L48 45",
        "centre_mark": "M35 19A14 14 0 1 1 34 19ZM12 33L57 33M35 12L35 54",
        "chamfer_note": "M17 42L17 32L29 20L45 20M24 28L39 43L57 43M24 37L24 28L33 28",
        "check": "M14 33L27 46L56 17",
        "datum": "M14 51L55 51M26 51L35 42L44 51M35 42L35 33M23 14L47 14L47 33L23 33Z",
        "detail_view": "M30 17A14 14 0 1 1 29 17ZM40 41L55 54M22 31L38 31M30 23L30 39",
        "dimension": "M15 21L15 45M55 21L55 45M15 33L55 33M23 25L15 33L23 41M47 25L55 33L47 41",
        "dimension_chain": "M14 18L14 43M35 18L35 43M56 18L56 43M14 31L56 31M22 24L14 31M43 24L35 31",
        "dimension_suggest": "M15 26L15 44M55 26L55 44M15 35L55 35M35 9L35 23M28 16L42 16",
        "dimension_tidy": "M15 22L15 45M55 22L55 45M15 26L55 26M15 41L55 41M27 18L20 25L27 32",
        "edit_table": "M12 18L42 18L42 39L12 39ZM12 28L42 28M26 18L26 39M28 54L31 45L51 25L58 32L38 52Z",
        "gdt": "M12 23L57 23L57 44L12 44ZM30 23L30 44M43 23L43 44M16 37L25 28M16 28L25 37",
        "hatch": "M14 23L54 23L54 48L14 48ZM15 35L26 24M17 47L40 24M31 47L54 24M45 47L54 38",
        "hole_callout": "M25 20A11 11 0 1 1 24 20ZM15 41L35 21M33 39L46 52L58 52",
        "image": "M14 19L55 19L55 48L14 48ZM14 42L28 31L36 39L43 33L55 44M39 26L44 26",
        "issue_revision": "M13 26L32 26M13 36L27 36M25 51L40 22L57 51ZM40 33L40 38M40 45L40 46",
        "leader": "M14 47L37 24L56 24M14 33L14 47L28 47",
        "model_dimensions": "M19 32L36 24L53 32L36 40ZM19 32L19 44L36 52L53 44L53 32M13 15L57 15M13 10L13 20M57 10L57 20",
        "note": "M16 20L55 20M16 31L55 31M16 42L38 42",
        "parts_list": "M16 20L17 20M16 31L17 31M16 42L17 42M26 20L55 20M26 31L55 31M26 42L55 42",
        "parts_renumber": "M12 20L17 17L17 28M12 37Q20 31 21 37L13 45L22 45M30 23L54 23M30 40L54 40",
        "print": "M23 26L23 15L46 15L46 26M21 44L15 44L15 26L55 26L55 44L49 44M23 36L47 36L47 52L23 52Z",
        "projected_view": "M15 17L31 17L31 31L15 31ZM15 38L31 38L31 52L15 52ZM39 38L55 38L55 52L39 52Z",
        "replace_model": "M13 24L51 24L42 15M55 43L17 43L26 52",
        "resources": "M14 18L28 18L35 25L56 25L56 49L14 49ZM15 32L55 32",
        "revision": "M17 31Q23 9 44 20L50 26M50 14L50 26L38 26M50 35Q44 57 23 46L17 40M17 52L17 40L29 40",
        "revision_table": "M13 19L51 19L51 39L13 39ZM13 29L51 29M25 19L25 39M30 54L43 33L57 54Z",
        "revision_tag": "M14 48L35 14L56 48ZM29 39L35 27L41 39M31 35L39 35",
        "section_view": "M15 50L15 24L54 24L54 50L42 50L42 37L27 37L27 50ZM16 36L27 25M33 36L44 25M43 40L53 30",
        "sheet_sketch": "M14 25L23 15L32 25L23 35ZM21 53L24 43L49 18L57 26L32 51ZM43 25L49 31",
        "space_annotations": "M14 23L24 23L24 43L14 43ZM46 23L56 23L56 43L46 43ZM25 33L45 33M31 27L25 33L31 39M39 27L45 33L39 39",
        "surface_texture": "M12 30L24 48L44 14M36 27L57 27M41 37L54 37",
        "update": "M15 32Q20 10 43 18L51 25M51 12L51 25L38 25M47 42Q33 58 17 41M31 30L31 36L39 39",
        "view_auxiliary": "M15 37L42 17L54 33L27 53ZM17 18L26 29M43 41L52 52",
        "view_break": "M14 22L30 22L25 35L30 47L14 47ZM55 22L40 22L35 35L40 47L55 47Z",
        "view_copy_to_sheet": "M15 18L42 18L42 41L15 41ZM28 29L55 29L55 52L28 52ZM42 35L42 46M36 41L48 41",
        "view_draft": "M16 22L54 22L54 48L16 48ZM22 34L30 34M39 34L47 34",
        "view_flat_pattern": "M16 25L28 25L28 15L43 15L43 25L55 25L55 38L43 38L43 53L28 53L28 38L16 38Z",
        "view_move_to_sheet": "M14 17L41 17L41 25M14 17L14 36L22 36M27 28L56 28L56 53L27 53M15 42L46 42L38 34M46 42L38 50",
        "view_pictorial": "M15 26L35 17L55 26L35 35ZM15 26L15 43L35 52L55 43L55 26M35 35L35 52",
        "weld": "M13 48L29 32L57 32M29 48L29 15L46 32Z",
    }
    return page + line(detail[name], BLUE, 4)


def bead(kind):
    # Each process has its own pictogram above the joint.
    seam = line("M5 39L22 39L32 50L42 39L59 39L59 56L5 56Z", INK, 3, LIT)
    seam += line("M23 39Q32 29 41 39L32 49Z", BLUE, 3, FACE)
    return seam + line({
        "bead_line": "M8 24Q16 9 24 24Q32 9 40 24Q48 9 56 24",
        "cold_pressure": "M6 18L25 18L17 10M25 18L17 26M58 18L39 18L47 10M39 18L47 26",
        "diffusion": "M10 14L12 14M25 14L27 14M40 14L42 14M18 24L20 24M33 24L35 24M48 24L50 24",
        "edge": "M9 9Q27 9 27 28M55 9Q37 9 37 28",
        "explosion": "M8 29L18 20L11 7L27 16L33 5L38 16L53 8L46 22L56 29",
        "fillet": "M17 28L17 6L45 28Z",
        "flanged_butt": "M6 27L18 27Q27 27 27 19L27 8M58 27L46 27Q37 27 37 19L37 8",
        "flanged_corner": "M7 28L32 28L32 8L53 8M24 8L24 20L7 20",
        "friction": "M10 14L52 14L44 6M54 23L12 23L20 31",
        "friction_stir": "M22 6L42 6L42 19L22 19ZM32 19L32 30M11 19Q32 32 53 19L48 28",
        "fusion_seam": "M14 27Q9 14 21 7L21 19L33 9L40 20L48 9Q56 22 49 27Z",
        "fusion_spot": "M30 5Q33 16 46 20Q43 31 32 31Q15 31 20 20ZM32 20L33 24",
        "groove": "M8 9L18 9L32 28L46 9L56 9",
        "groove_fillet": "M6 10L16 10L28 27L40 10L40 27L57 27L40 10",
        "magnetic_pulse": "M9 15L22 15L27 6L35 28L40 15L55 15",
        "overlay": "M12 28L32 18L52 28M12 18L32 8L52 18",
        "plug_slot": "M8 26L8 11L23 11L23 26L41 26L41 11L56 11L56 26",
        "projection": "M8 26L22 26L32 13L42 26L56 26M8 7L56 7",
        "resistance_seam": "M8 12L56 12M8 23L56 23M32 6A12 12 0 1 1 31 6Z",
        "root_gap": "M6 10L21 10L21 27M58 10L43 10L43 27M29 18L35 18",
        "seam_only": "M8 20L56 20M8 10L56 10",
        "sheet_rip": "M7 9L29 9L22 19L28 29L7 29ZM56 9L42 9L35 19L41 29L56 29Z",
        "spot": "M32 6A12 12 0 1 1 31 6Z",
        "stake": "M15 27L26 27L26 8L38 8L38 27L49 27",
        "stud": "M14 7L50 7L50 15L38 15L38 28L26 28L26 15L14 15Z",
        "ultrasonic": "M10 27Q32 6 54 27M10 16Q32 -4 54 16M28 29Q32 25 36 29",
    }[kind], BLUE, 4)


def model_weld(key):
    if key.startswith("groove_"):
        return (line("M5 47L59 47L59 56L5 56Z", INK, 3, LIT)
                + line(SYMBOLS[key[7:]], BLUE, 5))
    if key.startswith("type_"):
        return bead(key[5:])
    if key.startswith("folder"):
        return (line("M5 14L24 14L32 21L58 21L58 52L5 52Z", INK, 4, LIT)
                + line("M13 44L23 32L33 44L43 32L51 44" if key == "folder"
                       else "M11 44L22 31L22 44M36 44L47 31L47 44", BLUE, 4))
    base = line("M6 44L18 32L29 43L40 32L58 47L47 57L6 57Z", INK, 3, LIT)
    return base + line({
        "weld": "M21 34L43 12L51 20L29 42ZM37 18L45 26M12 23L19 26M12 38L17 35M22 14L25 21",
        "backing_run": "M8 22L23 22Q32 9 41 22L56 22M19 28L45 28",
        "convert": "M9 16L50 16L43 9M55 25L15 25L22 32",
        "define": "M20 35L23 24L43 4L51 12L31 32ZM36 11L44 19",
        "new_bead": "M6 24Q14 7 22 24Q30 7 38 24M50 8L50 28M40 18L60 18",
        "state_clash": "M19 7L45 32M45 7L19 32",
        "state_lost_reference": "M20 14C20 2 46 1 43 13Q43 19 32 21L32 24M32 31L32 32",
        "state_no_mass": "M16 31L21 15L43 15L48 31ZM27 13L27 7L37 7L37 13M12 33L52 5",
        "state_tight": "M7 16L23 16L17 10M23 16L17 22M57 16L41 16L47 10M41 16L47 22M32 6L32 27",
        "symbol": "M8 27L21 16L58 16M27 6L27 28L43 16Z",
    }[key], BLUE, 4)


def model(name):
    if name.startswith("drawing_"):
        return drawing(name[8:])
    if name.startswith("drag_scope_"):
        return drag(name[11:], BLUE)
    if name == "weld" or name.startswith("weld_"):
        return model_weld(name.removeprefix("weld_"))
    if name.startswith("constraint_") or name.startswith("c_") or name == "constrain":
        ref = line("M8 8L8 56L56 56", SHADE, 3)
        return ref + line({
            "c_group": "M16 16L31 16L31 31L16 31ZM37 35L52 35L52 50L37 50ZM36 23L45 23L45 30",
            "c_pierce": "M13 32L33 21L57 32L33 43ZM33 7L33 54M29 32L37 32",
            "c_horizontal": "M16 32L54 32M16 26L16 38M54 26L54 38",
            "c_vertical": "M32 9L32 48M26 9L38 9M26 48L38 48",
            "constrain": "M15 26L52 26L52 49L15 49ZM23 24L23 16C23 3 44 3 44 16L44 24M33 34L33 40",
            "constraint_angle": "M15 46L54 46M15 46L45 10M32 25Q45 32 45 46",
            "constraint_concentric": "M33 8A21 21 0 1 1 32 8ZM33 19A10 10 0 1 1 32 19Z",
            "constraint_distance": "M14 14L14 49M56 14L56 49M14 31L56 31M22 23L14 31L22 39M48 23L56 31L48 39",
            "constraint_flush": "M15 9L15 44L30 44L30 9ZM39 21L39 44L54 44L54 21ZM14 50L55 50",
            "constraint_insert": "M16 31L16 47L51 47L51 31M33 8L33 36M23 26L33 36L43 26",
            "constraint_mate": "M13 8L13 49M55 8L55 49M14 28L28 28L22 22M28 28L22 34M54 28L40 28L46 22M40 28L46 34",
            "constraint_point_on_axis": "M13 31L57 31M33 23A8 8 0 1 1 32 23ZM33 7L33 15M33 46L33 49",
            "constraint_tangent": "M31 11A16 16 0 1 1 30 11ZM14 43L57 43",
        }[name], BLUE, 4)
    if name.startswith("tspline"):
        grid = line("M7 13Q32 -1 57 13L48 54Q32 42 16 54Z", INK, 3, FACE)
        grid += line("M11 33Q32 18 53 33M32 7L32 48", INK, 3)
        return grid + line({
            "tspline": "M21 28L39 28M30 28L30 45", "tspline_merge": "M14 18L32 28L48 17M32 28L32 42",
            "tspline_split": "M8 45L56 13", "tspline_split_crosswise": "M10 22Q32 10 54 22",
            "tspline_split_lengthwise": "M19 10L24 50",
        }[name], BLUE, 5)
    # Principal outline and the changed feature, in the same order in both themes.
    outline, changed = {
        "airfoil": ("M5 32C10 11 39 21 59 35Q3 52 5 32Z", "M10 32L56 35"),
        "collision_auto": ("M5 24L25 14L40 25L20 36ZM5 24L5 45L20 55L40 43L40 25M20 36L20 55", "M30 22L46 13L59 22L44 31ZM30 22L30 42L44 50L59 42L59 22M44 31L44 50"),
        "corner_join": ("M8 8L8 56L25 56L25 25L56 25L56 8Z", "M8 8L25 25M33 40L54 40M44 30L44 50"),
        "dogbone": ("M6 8L6 56L56 56L56 34L28 34L28 8Z", "M22 26A9 9 0 1 1 21 26Z"),
        "dome": ("M7 42Q32 27 57 42Q32 59 7 42Z", "M7 42C7 1 57 1 57 42M32 12Q15 30 32 50"),
        "end_cap": ("M5 20L55 20L55 45L5 45Z", "M47 13L57 13L57 52L47 52Z"),
        "end_cap_inward": ("M5 20L55 20L55 45L5 45Z", "M47 13L47 51M38 32L14 32L22 24M14 32L22 40"),
        "end_cap_outward": ("M5 20L44 20L44 45L5 45Z", "M53 13L53 51M13 32L38 32L30 24M38 32L30 40"),
        "end_plate": ("M5 25L41 18L41 45L5 52Z", "M40 7L56 12L56 51L40 56ZM48 19L48 22M48 41L48 44"),
        "eraser": ("M7 39L37 8L57 27L29 55L22 55Z", "M21 25L40 44M20 55L54 55"),
        "extend_law": ("M8 51L8 13L34 13L34 51Z", "M10 43Q29 7 54 24L45 29M54 24L49 14M43 36L43 50L55 50"),
        "extrude_cut": ("M8 21L31 10L56 21L56 47L33 57L8 47ZM8 21L33 32L56 21M33 32L33 57", "M20 21L32 16L44 21L32 26ZM32 4L32 19M25 12L32 19L39 12"),
        "face_offset_curve": ("M6 14L56 9L56 49L6 55Z", "M12 37Q23 7 50 23M12 47Q23 17 50 33"),
        "favorite_look": ("M32 5L41 23L60 25L46 39L49 57L32 48L15 57L18 39L4 25L23 23Z", "M22 35L29 42L44 27"),
        "finger_joint": ("M7 8L30 8L30 19L43 19L43 31L30 31L30 42L43 42L43 55L7 55Z", "M38 9L57 9L57 55L51 55M30 15L30 40"),
        "frame_cope": ("M8 8L25 8L25 55L8 55ZM26 32L55 32L55 50L26 50Z", "M35 23Q18 33 35 56"),
        "frame_plate": ("M9 8L25 8L25 55L9 55ZM25 8L55 8L55 24L25 24Z", "M14 14L44 14L44 34L14 34ZM21 23L22 23M35 23L36 23"),
        "frame_trim": ("M8 14L57 14L57 31L8 31ZM21 32L37 32L37 57L21 57Z", "M38 6L38 51M31 12L45 12"),
        "gusset": ("M8 6L18 6L18 46L57 46L57 56L8 56Z", "M18 16L48 46L18 46Z"),
        "gusset_side_center": ("M7 6L17 6L17 46L57 46L57 56L7 56Z", "M17 18L45 46L17 46ZM39 18L55 18M47 10L47 26"),
        "gusset_side_negative": ("M7 6L17 6L17 46L57 46L57 56L7 56Z", "M17 18L45 46L17 46ZM56 18L39 18L46 11M39 18L46 25"),
        "gusset_side_positive": ("M7 6L17 6L17 46L57 46L57 56L7 56Z", "M17 18L45 46L17 46ZM39 18L56 18L49 11M56 18L49 25"),
        "helix": ("M32 5L32 59", "M13 16C13 1 54 2 52 15C50 28 12 15 12 30C12 45 52 30 52 44C52 59 13 59 13 46"),
        "insert_mesh": ("M8 49L19 11L48 20L55 53ZM8 49L48 20M19 11L55 53", "M40 42L60 42M50 32L50 52"),
        "jog": ("M6 8L24 8L24 24L53 24L53 56L35 56L35 40L6 40Z", "M7 25L24 25M35 40L53 40"),
        "joint_folder": ("M6 14L24 14L32 21L57 21L57 53L6 53Z", "M19 28A7 7 0 1 0 20 28ZM44 28A7 7 0 1 0 45 28ZM26 35L37 35"),
        "living_hinge": ("M6 11L58 11L58 53L6 53Z", "M20 20L20 50M28 12L28 42M36 20L36 50M44 12L44 42"),
        "merge_lines": ("M7 8L31 32L7 56", "M31 32L56 32L47 23M56 32L47 41"),
        "mesh_reduce": ("M7 13L34 13L34 49L7 49ZM7 13L34 49M7 49L34 13", "M42 13L57 13L57 49L42 49ZM42 13L57 49"),
        "midsurface": ("M9 18L31 6L55 18L32 30ZM9 46L31 34L55 46L32 58Z", "M9 32L31 20L55 32L32 44Z"),
        "morph": ("M6 19Q31 6 57 19L46 46Q30 58 17 46Z", "M8 29Q27 51 56 29M21 14Q41 32 22 49"),
        "overhang_analysis": ("M6 9L57 9L57 24L22 24L22 55L6 55Z", "M32 32L57 32M32 32L38 42M44 32L50 42"),
        "plane_auto": ("M5 37L22 17L59 27L42 47Z", "M43 6L43 22M35 14L51 14M52 23L59 16"),
        "plane_square_to_line": ("M18 9L45 20L45 55L18 44Z", "M5 43L57 20M32 31L32 20L42 16"),
        "press_in_hardware": ("M6 35L22 35L22 47L42 47L42 35L58 35L58 56L6 56Z", "M24 10L40 10L40 25L24 25ZM32 25L32 40M26 34L32 40L38 34"),
        "rect_edge_center": ("M8 14L56 14L56 51L8 51Z", "M32 7A7 7 0 1 1 31 7ZM32 28L32 41M25 35L39 35"),
        "rotate_member": ("M6 24L58 24L58 41L6 41Z", "M22 47C0 0 58 0 40 52L33 44M40 52L51 47"),
        "shaft_spline": ("M21 8L41 8L41 16L55 16L55 47L41 47L41 56L21 56L21 47L8 47L8 16L21 16Z", "M32 20A12 12 0 1 1 31 20Z"),
        "sheet_corner_butt": ("M7 6L19 6L19 56L7 56ZM19 44L56 44L56 56L19 56Z", "M19 38L19 58"),
        "sheet_corner_overlap": ("M7 6L20 6L20 52L7 52ZM7 43L57 43L57 56L7 56Z", "M7 43L29 43M33 32L13 32L21 24"),
        "sheet_corner_overlap_flipped": ("M7 6L20 6L20 56L7 56ZM13 43L57 43L57 56L13 56Z", "M20 37L20 56M37 25L37 49L45 41"),
        "sheet_tab": ("M7 23L23 23L23 7L41 7L41 23L57 23L57 54L7 54Z", "M23 23L41 23M32 33L32 46"),
        "sketch3d": ("M8 40L31 52L55 40L33 28ZM32 50L32 8", "M9 39L15 21L33 28L51 12L56 41"),
        "tab_slot": ("M6 8L56 8L56 21L40 21L40 34L24 34L24 21L6 21ZM6 39L56 39L56 55L6 55Z", "M22 47L42 47M24 32L40 32"),
        "timeline_1d": ("M6 17L58 17L58 49L6 49Z", "M12 32L51 32M19 26L19 39M43 26L43 39"),
        "timeline_2d": ("M6 11L58 11L58 54L6 54Z", "M13 25L39 25M22 40L51 40M32 15L32 52"),
        "wedge": ("M6 44L39 10L57 18L57 52L24 55ZM6 44L40 42L40 10M40 42L57 52", "M6 44L39 10L57 18"),
    }[name]
    return line(outline, INK if "Z" in outline else LINE, 3, LIT if "Z" in outline else "none") + line(changed, BLUE, 4)


def master(family, name):
    if name in ("window_here", "window_other"):
        shapes = window(name, family == "small")
    else:
        shapes = {"model": model, "flat": flat}[family](name)
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' + shapes + "</svg>\n"


FOLIO_MARK = """/// Folio page monogram, also used for the monochrome application badge.
pub fn brand_mark(p: &egui::Painter, c: Pos2) {
    brand_mark_silhouette(p, c, 20.0, Color32::from_rgb(47, 130, 215));
}

pub fn brand_mark_silhouette(p: &egui::Painter, c: Pos2, height: f32, ink: Color32) {
    let scale = height / 20.0;
    let pt = |x: f32, y: f32| pos2(c.x + x * scale, c.y + y * scale);
    let edge = Stroke::new(1.6 * scale, ink);
    let letter = Stroke::new(2.1 * scale, ink);
    p.add(egui::Shape::closed_line(
        vec![pt(-7., -9.), pt(2., -9.), pt(7., -4.), pt(7., 9.), pt(-7., 9.)],
        edge,
    ));
    p.line_segment([pt(2., -9.), pt(2., -4.)], edge);
    p.line_segment([pt(2., -4.), pt(7., -4.)], edge);
    p.line_segment([pt(-3., 6.), pt(-3., -3.)], letter);
    p.line_segment([pt(-3., -3.), pt(0., -3.)], letter);
    p.line_segment([pt(-3., 1.), pt(2., 1.)], letter);
}

"""


def replace(path, old, new):
    text = path.read_text()
    if text.count(old) != 1:
        raise ValueError(f"Review Solid icon source {path}")
    path.write_text(text.replace(old, new))


def prepare(repo):
    files = Path(__file__).resolve().parent / "dependencies" / "solid-icons.json"
    data = files.read_bytes()
    if sha256(data).hexdigest() != BASE:
        raise ValueError("Check v0.30.1 icon archive")
    legacy = json.loads(data)["icons"]
    look = repo / "crates/look"
    design = look / "icons/design"
    original = design / "svg"
    # Do not load later upstream icon data: the list of paths is the API.
    keys = sorted(p.relative_to(original).as_posix() for p in original.rglob("*.svg"))
    if len(keys) != 633 or len(legacy) != 363 or legacy.keys() - set(keys):
        raise ValueError("Review Solid master inventory")
    output = look / "icons/folio-svg"
    output.mkdir()
    fresh = set()
    for key in keys:
        if not re.fullmatch(r"(?:model|flat|workspace|small)/[a-z][a-z0-9_]*\.svg", key):
            raise ValueError(key)
        path = output / key
        if key in legacy:
            body = legacy[key]
        else:
            body = master(path.parent.name, path.stem)
            if body in fresh:
                raise ValueError("Ambiguous new toolbar artwork: " + key)
            fresh.add(body)
        ElementTree.fromstring(body)
        path.parent.mkdir(exist_ok=True)
        path.write_text(body)
    if len(fresh) != 270:
        raise ValueError("Review new toolbar coverage")
    replace(look / "build.rs", 'let svg_dir = root.join("svg");',
            'let svg_dir = root.with_file_name("folio-svg");\n'
            '    println!("cargo:rerun-if-changed={}", svg_dir.display());')
    replace(look / "src/icons.rs", '.join("icons/design/svg");', '.join("icons/folio-svg");')
    glyphs = look / "src/glyphs.rs"
    text = glyphs.read_text()
    replace(glyphs, text[text.index("/// The SolidCraft mark "):text.index("/// [`Glyphs::cross`]")], FOLIO_MARK)


if __name__ == "__main__":
    prepare(Path(sys.argv[1]).resolve(strict=True))

