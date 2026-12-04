//! Paper grain: a deterministic texture multiplied over a channel.
//!
//! The contract carries a [`TextureId`] but no texture store, so the paper is generated here from
//! the id. `TextureId(0)` is the default paper; every other id is a repeatable variation of it, so
//! a brush that carries a grain id keeps the same tooth from session to session and a film that
//! uses two ids gets two papers. When the library ships real scanned stock, only the sampling
//! below changes.

use pegbar_core::prelude::*;

/// How much the darkest tooth takes off a pixel, at strength 1.
const GRAIN_DEPTH: f32 = 0.35;

/// The paper's tooth at a pixel, in `0..=1`, where 1 is bare white paper.
pub(crate) fn grain_at(x: u32, y: u32, texture: TextureId) -> f32 {
    let seed = if texture.0 == 0 {
        0x9e37_79b9_7f4a_7c15
    } else {
        texture.0.wrapping_mul(0x9e37_79b9_7f4a_7c15)
    };
    let tooth = hash01(u64::from(x), u64::from(y), seed);
    // A coarser fibre alongside the tooth, so the grain reads as paper and not as television
    // static.
    let fibre = value_noise(x as f32 / 3.0, y as f32 / 3.0, seed ^ 0x51ed_2701);
    (tooth * 0.45 + fibre * 0.55).clamp(0.0, 1.0)
}

/// The multiplier the paper applies to a pixel at `strength`, in `0..=1`.
pub(crate) fn grain_multiplier(x: u32, y: u32, texture: TextureId, strength: f32) -> f32 {
    let strength = if strength.is_finite() {
        strength.clamp(0.0, 1.0)
    } else {
        0.0
    };
    1.0 - strength * (1.0 - grain_at(x, y, texture)) * GRAIN_DEPTH
}

/// Multiply the grain over the opaque pixels of `before`.
pub(crate) fn grained(before: &[u8], size: Size, texture: TextureId, strength: f32) -> Vec<u8> {
    let strength = if strength.is_finite() {
        strength.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mut after = before.to_vec();
    if strength == 0.0 {
        return after;
    }
    for y in 0..size.h {
        for x in 0..size.w {
            let index = (y as usize * size.w as usize + x as usize) * 4;
            if before[index + 3] == 0 {
                continue;
            }
            let factor = grain_multiplier(x, y, texture, strength);
            for c in 0..3 {
                after[index + c] = (f32::from(before[index + c]) * factor)
                    .round()
                    .clamp(0.0, 255.0) as u8;
            }
        }
    }
    after
}

/// A repeatable pseudo-random value in `0..=1` for a pixel and a seed.
fn hash01(x: u64, y: u64, seed: u64) -> f32 {
    let mut h =
        seed ^ x.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ y.wrapping_mul(0xc2b2_ae3d_27d4_eb4f);
    h ^= h >> 33;
    h = h.wrapping_mul(0xff51_afd7_ed55_8ccd);
    h ^= h >> 33;
    h = h.wrapping_mul(0xc4ce_b9fe_1a85_ec53);
    h ^= h >> 33;
    (h >> 40) as f32 / (1u64 << 24) as f32
}

/// Smooth value noise on a one-pixel lattice, sampled at a scaled position.
fn value_noise(x: f32, y: f32, seed: u64) -> f32 {
    let x0 = x.floor();
    let y0 = y.floor();
    let tx = smooth(x - x0);
    let ty = smooth(y - y0);
    let at = |x: f32, y: f32| hash01(x as i64 as u64, y as i64 as u64, seed);
    let top = lerp(at(x0, y0), at(x0 + 1.0, y0), tx);
    let bottom = lerp(at(x0, y0 + 1.0), at(x0 + 1.0, y0 + 1.0), tx);
    lerp(top, bottom, ty)
}

/// Hermite smoothing, so the lattice does not show as a grid.
fn smooth(t: f32) -> f32 {
    t * t * (3.0 - 2.0 * t)
}

fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[cfg(test)]
mod tests {
    use super::*;

    fn painted(size: Size) -> Vec<u8> {
        let mut data = vec![0u8; size.area() as usize * 4];
        for (index, px) in data.chunks_exact_mut(4).enumerate() {
            if index % 7 == 0 {
                continue;
            }
            px.copy_from_slice(&[200, 120, 60, 255]);
        }
        data
    }

    #[test]
    fn grain_is_repeatable_and_id_specific() {
        let size = Size::new(32, 32);
        let before = painted(size);
        let a = grained(&before, size, TextureId(4), 0.8);
        let b = grained(&before, size, TextureId(4), 0.8);
        let c = grained(&before, size, TextureId(5), 0.8);
        assert_eq!(a, b, "the same paper is not repeatable");
        assert_ne!(a, c, "two paper ids produced the same tooth");
    }

    #[test]
    fn grain_darkens_pigment_and_leaves_alpha_alone() {
        let size = Size::new(32, 32);
        let before = painted(size);
        let after = grained(&before, size, TextureId(0), 1.0);
        let mut darker = 0;
        for (index, (old, new)) in before
            .chunks_exact(4)
            .zip(after.chunks_exact(4))
            .enumerate()
        {
            assert_eq!(old[3], new[3], "alpha changed at pixel {index}");
            for c in 0..3 {
                assert!(
                    new[c] <= old[c],
                    "grain lightened pixel {index} channel {c}"
                );
            }
            if old[3] > 0 && new[..3] != old[..3] {
                darker += 1;
            }
        }
        assert!(darker > 100, "grain barely touched the pigment: {darker}");
    }

    #[test]
    fn zero_strength_is_untouched() {
        let size = Size::new(16, 16);
        let before = painted(size);
        assert_eq!(grained(&before, size, TextureId(2), 0.0), before);
    }
}
