//! Keeping the pointer on a display.

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The point nearest to `(x, y)` that is on one of the displays, so that the
/// pointer slides along an edge, and crosses only where two displays touch.
pub fn confine((x, y): (f64, f64), displays: &[Rect]) -> (f64, f64) {
    let distance = |(px, py): &(f64, f64)| (px - x).powi(2) + (py - y).powi(2);
    displays
        .iter()
        .map(|d| {
            (
                x.min(d.x + d.width - 1.0).max(d.x),
                y.min(d.y + d.height - 1.0).max(d.y),
            )
        })
        .min_by(|a, b| distance(a).total_cmp(&distance(b)))
        .unwrap_or((x, y))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN: Rect = Rect {
        x: 0.0,
        y: 0.0,
        width: 1000.0,
        height: 800.0,
    };
    /// To the left of the main display, and lower.
    const SIDE: Rect = Rect {
        x: -600.0,
        y: 300.0,
        width: 600.0,
        height: 400.0,
    };

    #[test]
    fn stops_at_the_edges() {
        let one = |x, y| confine((x, y), &[MAIN]);
        assert_eq!(one(500.0, 400.0), (500.0, 400.0));
        assert_eq!(one(-90.0, -5.0), (0.0, 0.0));
        assert_eq!(one(5000.0, 400.0), (999.0, 400.0), "slides along the edge");
        assert_eq!(one(500.0, 5000.0), (500.0, 799.0));
    }

    #[test]
    fn crosses_where_displays_touch() {
        let two = |x, y| confine((x, y), &[MAIN, SIDE]);
        assert_eq!(two(-20.0, 500.0), (-20.0, 500.0), "onto the other display");
        assert_eq!(two(-20.0, 100.0), (0.0, 100.0), "nothing there to cross to");
        assert_eq!(two(-900.0, 500.0), (-600.0, 500.0));
    }

    #[test]
    fn does_nothing_without_displays() {
        assert_eq!(confine((-3.0, 4.0), &[]), (-3.0, 4.0));
    }
}
