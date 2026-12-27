// Part of the Solid editor adapter. The sketch and the joint driving it can
// start at opposite ends of an assembly. Do not rescan the assembly per hinge.
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
enum Node {
    Placement(u64),
    Joint(u64),
}

// Both sets start with the original trace seeds and are also the visited sets.
// The caller handles contact mode (which depends on the entire design), study
// keys and the same joint and link limits as the document reader.
pub(super) fn expand(
    placements: impl IntoIterator<Item = (u64, u64, u64, bool)>,
    joints: impl IntoIterator<Item = (u64, u64, u64, bool)>,
    links: impl IntoIterator<Item = (u64, u64)>,
    occurrences: &mut BTreeSet<u64>,
    ids: &mut BTreeSet<u64>,
) {
    use Node::{Joint, Placement};

    if occurrences.is_empty() && ids.is_empty() {
        return;
    }
    let mut edges: BTreeMap<Node, Vec<Node>> = BTreeMap::new();
    let mut anchors = BTreeSet::from([0]);
    let mut parents = Vec::new();
    let mut first = BTreeMap::new();
    for (id, component, parent, grounded) in placements {
        if grounded {
            anchors.insert(id);
        }
        if parent != 0 {
            parents.push((id, parent));
        }
        first.entry(component).or_insert(id);
    }
    // first_path() uses the first occurrence in document order, not the
    // lowest ID. Following one parent edge at a time also terminates cycles.
    for (child, parent) in parents {
        if let Some(&placement) = first.get(&parent) {
            edges
                .entry(Placement(child))
                .or_default()
                .push(Placement(placement));
        }
    }
    for (joint, a, b, suppressed) in joints {
        for end in [a, b] {
            // An explicit driver or a link still needs both endpoints even
            // when the joint is suppressed. An anchor never drives a sibling.
            edges.entry(Joint(joint)).or_default().push(Placement(end));
            if !suppressed && !anchors.contains(&end) {
                edges.entry(Placement(end)).or_default().push(Joint(joint));
            }
        }
    }
    for (a, b) in links {
        edges.entry(Joint(a)).or_default().push(Joint(b));
        edges.entry(Joint(b)).or_default().push(Joint(a));
    }

    let mut pending: Vec<_> = occurrences
        .iter()
        .copied()
        .map(Placement)
        .chain(ids.iter().copied().map(Joint))
        .collect();
    while let Some(node) = pending.pop() {
        if let Some(next) = edges.get(&node) {
            for &item in next {
                let new = match item {
                    Placement(id) => occurrences.insert(id),
                    Joint(id) => ids.insert(id),
                };
                if new {
                    pending.push(item);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_placement_in_document_order_owns_the_child() {
        let mut active = BTreeSet::from([4]);
        let mut ids = BTreeSet::new();
        expand(
            [(8, 15, 0, true), (1, 15, 0, false), (4, 12, 15, false)],
            [
                (10, 4, 0, false),
                (11, 8, 6, false),
                (12, 4, 7, true),
                (13, 1, 5, false),
            ],
            [],
            &mut active,
            &mut ids,
        );
        assert_eq!(active, BTreeSet::from([0, 4, 8]));
        assert_eq!(ids, BTreeSet::from([10]));
    }

    #[test]
    fn linked_drivers_include_suppressed_ends_without_crossing_ground() {
        let mut active = BTreeSet::new();
        let mut ids = BTreeSet::from([2]);
        expand(
            [(2, 12, 13, false), (3, 13, 12, false)],
            [
                (4, 0, 2, true),
                (5, 0, 9, false),
                (6, 3, 8, false),
                (7, 2, 10, true),
            ],
            [(4, 3), (2, 3), (3, 2)],
            &mut active,
            &mut ids,
        );
        assert_eq!(active, BTreeSet::from([0, 2, 3, 8]));
        assert_eq!(ids, BTreeSet::from([2, 3, 4, 6]));
    }

    #[test]
    fn a_long_reverse_chain_visits_each_joint() {
        let mut active = BTreeSet::from([3_001]);
        let mut ids = BTreeSet::new();
        expand(
            (0..=3_001).map(|i| (i, i, 0, false)),
            (1..=3_001).map(|i| (i, i - 1, i, false)),
            [],
            &mut active,
            &mut ids,
        );
        assert_eq!(active, (0..=3_001).collect());
        assert_eq!(ids, (1..=3_001).collect());
    }
}
