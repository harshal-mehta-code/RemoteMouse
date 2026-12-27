//! Evens out pointer movement that arrives unevenly.
//!
//! Phones send movement about 60 times a second, but Wi-Fi delivers it in
//! clumps: nothing for 50 ms, then four messages at once. Acting on each as it
//! arrives makes a fast pointer freeze and jump. Instead, movement is spread
//! over a short time after it arrives. No movement is invented or lost, so the
//! pointer still ends up exactly where the finger put it.

use std::time::{Duration, Instant};

/// How often to move the pointer while there is movement left. Finer than any
/// display refreshes, so that every frame shows about the same progress.
pub const TICK: Duration = Duration::from_millis(4);
/// Time to spread movement over on a good network: a little more than the gap
/// between two messages. This is also about the lag it adds.
const SPREAD: Duration = Duration::from_millis(20);
/// Most to spread it over, on a bad network. More would feel sluggish.
const MAX_SPREAD: Duration = Duration::from_millis(60);
/// Messages closer together than this were held up and delivered together.
const CLUMP: Duration = Duration::from_millis(8);
/// After this long without movement, the next is a fresh start.
const IDLE: Duration = Duration::from_millis(150);
/// How fast the spread shrinks back once the network behaves.
const RECOVERY_SECS: f64 = 1.0;

pub struct Glide {
    left: (f64, f64),
    /// When `left` should be used up.
    due: Option<Instant>,
    stepped: Instant,
    /// When movement last arrived, and how long after the time before.
    arrived: Option<Instant>,
    gap: Duration,
    spread: Duration,
}

impl Glide {
    pub fn new(now: Instant) -> Self {
        Self {
            left: (0.0, 0.0),
            due: None,
            stepped: now,
            arrived: None,
            gap: Duration::ZERO,
            spread: SPREAD,
        }
    }

    pub fn active(&self) -> bool {
        self.due.is_some()
    }

    pub fn push(&mut self, dx: f64, dy: f64, now: Instant) {
        self.left.0 += dx;
        self.left.1 += dy;
        let gap = self.arrived.replace(now).map(|t| now - t);
        let Some(gap) = gap.filter(|gap| *gap < IDLE) else {
            // The start of a stroke: respond at once.
            self.gap = Duration::ZERO;
            self.due = Some(now);
            return;
        };

        let over = self.spread.saturating_sub(SPREAD);
        self.spread = SPREAD + over.mul_f64((-gap.as_secs_f64() / RECOVERY_SECS).exp());
        if gap < CLUMP {
            // The gap before this clump was the network, not a resting finger.
            self.spread = self.spread.max(self.gap.min(MAX_SPREAD));
        } else {
            self.gap = gap;
        }
        if !self.active() {
            self.stepped = now;
        }
        self.due = Some(now + self.spread);
    }

    /// Whole pixels to move by now.
    pub fn step(&mut self, now: Instant) -> (i32, i32) {
        let Some(due) = self.due else { return (0, 0) };
        if now >= due {
            return self.finish();
        }
        let passed = now.saturating_duration_since(self.stepped).as_secs_f64();
        let total = due.saturating_duration_since(self.stepped).as_secs_f64();
        let part = passed / total;
        let (x, y) = ((self.left.0 * part).trunc(), (self.left.1 * part).trunc());
        // Too slow for a whole pixel yet: let the time add up instead.
        if (x, y) != (0.0, 0.0) {
            self.left.0 -= x;
            self.left.1 -= y;
            self.stepped = now;
        }
        (x as i32, y as i32)
    }

    /// Everything left, because something else must happen after it.
    pub fn finish(&mut self) -> (i32, i32) {
        self.due = None;
        let (x, y) = (self.left.0.trunc(), self.left.1.trunc());
        self.left.0 -= x;
        self.left.1 -= y;
        (x as i32, y as i32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FRAME_US: u64 = 8333;

    /// Movement seen in each frame of a 120 Hz display, for 12 px sent every
    /// 16 ms and delivered in order after `delays`, in ms.
    fn frames(delays: &[u64], smooth: bool) -> Vec<i32> {
        let start = Instant::now();
        let mut latest = 0;
        let arrivals: Vec<u64> = (0..120)
            .map(|i| {
                latest = (i * 16 + delays[i as usize % delays.len()]).max(latest);
                latest * 1000
            })
            .collect();
        let mut glide = Glide::new(start);
        let mut frames = vec![0; 260];
        let mut waiting = arrivals.iter().peekable();
        for us in (0..frames.len() as u64 * FRAME_US).step_by(1000) {
            let now = start + Duration::from_micros(us);
            let frame = &mut frames[(us / FRAME_US) as usize];
            while waiting.next_if(|at| **at <= us).is_some() {
                if smooth {
                    glide.push(12.0, 0.0, now);
                } else {
                    *frame += 12;
                }
            }
            if us % TICK.as_micros() as u64 == 0 {
                *frame += glide.step(now).0;
            }
        }
        assert_eq!(frames.iter().sum::<i32>(), 120 * 12, "nothing lost");
        frames
    }

    /// Frozen frames, and the biggest jump, once it is under way.
    fn roughness(frames: &[i32]) -> (usize, i32) {
        let middle = &frames[60..200];
        (
            middle.iter().filter(|d| **d == 0).count(),
            *middle.iter().max().unwrap(),
        )
    }

    #[test]
    fn a_steady_network_moves_every_frame() {
        let raw = roughness(&frames(&[3], false));
        let smooth = roughness(&frames(&[3], true));
        println!("steady: raw {raw:?}, smooth {smooth:?}");
        assert!(raw.0 > 50, "60 Hz leaves gaps at 120 Hz: {raw:?}");
        assert_eq!(smooth.0, 0);
        assert!(smooth.1 <= 12, "{smooth:?}");
    }

    #[test]
    fn a_bursty_network_does_not_freeze_and_jump() {
        // Shaped like round trips measured to a real phone.
        let delays = [3, 4, 3, 3, 53, 37, 21, 5, 3, 4, 3, 70, 54, 38, 22, 6, 3, 3];
        let raw = roughness(&frames(&delays, false));
        let smooth = roughness(&frames(&delays, true));
        println!("bursty: raw {raw:?}, smooth {smooth:?}");
        assert!(smooth.0 * 5 < raw.0, "frozen: {raw:?}, then {smooth:?}");
        assert!(smooth.1 * 2 <= raw.1, "jumps: {raw:?}, then {smooth:?}");
    }

    #[test]
    fn a_stroke_starts_at_once_and_ends_in_time() {
        let start = Instant::now();
        let mut glide = Glide::new(start);
        glide.push(3.0, -2.0, start);
        assert_eq!(glide.step(start), (3, -2));
        assert!(!glide.active());

        let next = start + Duration::from_millis(16);
        glide.push(40.0, 0.0, next);
        assert_eq!(glide.step(next), (0, 0));
        let (half, _) = glide.step(next + SPREAD / 2);
        assert_eq!(half, 20);
        assert_eq!(glide.step(next + SPREAD), (20, 0));
        assert!(!glide.active());
    }

    #[test]
    fn slow_movement_is_not_lost() {
        let start = Instant::now();
        let mut glide = Glide::new(start);
        let mut moved = 0;
        for ms in 0..400 {
            let now = start + Duration::from_millis(ms);
            if ms < 320 && ms % 16 == 0 {
                glide.push(1.0, 0.0, now);
            }
            moved += glide.step(now).0;
        }
        assert_eq!(moved, 20);
    }
}
