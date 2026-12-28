//! Stereo pitch and circular pan. Storage is allocated once, before the device starts.
pub(super) struct Effects {
    delay: Vec<[f32; 2]>,
    write: usize,
    phase: f32,
    pan: f32,
    pan_step: f32,
    mix: f32,
    spatial: f32,
    filled: usize,
    ramp: f32,
}

impl Effects {
    pub fn new(rate: u32) -> Self {
        Self {
            delay: vec![[0.0; 2]; (rate as usize * 48 / 1000).max(64)],
            write: 0,
            phase: 0.,
            pan: 0.,
            pan_step: std::f32::consts::TAU / (rate as f32 * 8.),
            mix: 0.,
            spatial: 0.,
            filled: 0,
            ramp: 1. / (rate as f32 * 0.012),
        }
    }

    pub fn reset(&mut self) {
        self.filled = 0;
        self.mix = 0.;
        self.phase = 0.;
        self.pan = 0.;
    }

    fn tap(&self, phase: f32) -> [f32; 2] {
        let n = self.delay.len();
        let pos = (self.write + n - 2) as f32 - phase * (n - 4) as f32;
        let i = pos as usize;
        let a = self.delay[i % n];
        let b = self.delay[(i + 1) % n];
        let t = pos.fract();
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    }

    pub fn process(&mut self, mut l: f32, mut r: f32, ratio: f32, spatial: bool) -> (f32, f32) {
        let n = self.delay.len();
        self.delay[self.write] = [l, r];
        self.filled = (self.filled + 1).min(n);
        let wet = (ratio - 1.).abs() > 0.0001 && self.filled == n;
        self.mix = (self.mix + if wet { self.ramp } else { -self.ramp }).clamp(0., 1.);
        if self.mix > 0. {
            // Two overlapping reads, half a window apart, fade out at wraparound.
            let a = self.tap(self.phase);
            let b = self.tap((self.phase + 0.5).fract());
            let w = 0.5 - 0.5 * (self.phase * std::f32::consts::TAU).cos();
            l += self.mix * (a[0] * w + b[0] * (1. - w) - l);
            r += self.mix * (a[1] * w + b[1] * (1. - w) - r);
            self.phase = (self.phase + (1. - ratio) / (n - 4) as f32).rem_euclid(1.);
        }
        self.write = (self.write + 1) % n;
        self.spatial = (self.spatial + if spatial { self.ramp } else { -self.ramp }).clamp(0., 1.);
        if self.spatial > 0. {
            let pan = self.pan.sin() * self.spatial * 0.84;
            let mono = (l + r) * 0.5;
            l = (l + (mono - l) * self.spatial * 0.7) * (1. - pan.max(0.)).sqrt();
            r = (r + (mono - r) * self.spatial * 0.7) * (1. + pan.min(0.)).sqrt();
            self.pan = (self.pan + self.pan_step) % std::f32::consts::TAU;
        }
        (l, r)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bypass_is_exact_and_track_changes_discard_history() {
        let mut fx = Effects::new(48000);
        for _ in 0..5000 {
            assert_eq!(fx.process(0.3, -0.5, 1., false), (0.3, -0.5));
        }
        for _ in 0..5000 {
            fx.process(0.5, 0.5, 0.7, true);
        }
        fx.reset();
        for _ in 0..5000 {
            assert_eq!(fx.process(0., 0., 2., true), (0., 0.));
        }
    }
    #[test]
    fn octave_changes_frequency_without_changing_frame_count() {
        let mut fx = Effects::new(48000);
        let mut crossings = 0;
        let mut last = 0.;
        for n in 0..96000 {
            let x = (n as f32 * std::f32::consts::TAU * 500. / 48000.).sin();
            let (y, _) = fx.process(x, x, 2., false);
            if n >= 48000 && y >= 0. && last < 0. {
                crossings += 1
            }
            last = y;
        }
        assert!((980..=1020).contains(&crossings), "{crossings}");
    }
}
