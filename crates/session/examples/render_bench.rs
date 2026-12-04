//! Time the light table's frame render on real films, and pin its pixels.
//!
//! The studio renders a frame at the film's own field size for every frame it shows, so the cost
//! of one uncached frame is what decides whether a film plays at speed. This example opens
//! project files the way the studio does and renders with the studio's two sets of options:
//! playing (no onion skin) and paused (the film's own onion skin).
//!
//! ```text
//! cargo run --release -p pegbar-session --example render_bench -- bench library/films/*.pegbar
//! cargo run --release -p pegbar-session --example render_bench -- frames library/films/kite.pegbar
//! cargo run --release -p pegbar-session --example render_bench -- dump /tmp/ref library/films/*.pegbar
//! cargo run --release -p pegbar-session --example render_bench -- compare /tmp/ref library/films/*.pegbar
//! ```
//!
//! `bench` renders a run of consecutive frames several times over and prints the mean and worst
//! time of the frames the compositor had to render (a frame served whole from its cache is
//! counted apart). The machine may be busy, so each figure is the minimum over the passes.
//! `frames` goes through a whole scene instead, as playback does, and prints every frame's time, so
//! a slow stretch of a film can be found. `dump` writes reference frames as raw RGBA; `compare` renders the same frames again and
//! prints the largest difference in any channel of any pixel.

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use pegbar_core::prelude::*;
use session::Session;

/// The paper colour the studio puts behind the planes.
const TABLE_PAPER: Color = Color {
    r: 242,
    g: 236,
    b: 221,
    a: 255,
};

/// Frames in one benchmark pass.
const FRAMES: u32 = 24;
/// Benchmark passes over the same frames, unless `PEGBAR_BENCH_PASSES` says otherwise.
const PASSES: usize = 5;
/// Reference frames per film and option set.
const REFERENCES: u32 = 10;

fn open(path: &Path) -> Result<Session, String> {
    let bytes =
        std::fs::read(path).map_err(|e| format!("could not read {}: {e}", path.display()))?;
    let (session, _warnings) =
        Session::from_project(&bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(session)
}

/// What the studio asks for while a film plays, and while it is paused with the light table on.
fn options(film: &Film, paused: bool) -> RenderOpts {
    RenderOpts {
        width: film.field.w,
        height: film.field.h,
        background: Some(TABLE_PAPER),
        paper: true,
        onion: paused.then_some(film.settings.onion),
        channels: ChannelSet {
            pencil: true,
            ink: true,
            paint: true,
        },
        reference: true,
        guides: true,
        pegbar: true,
        only_plane: None,
    }
}

fn name(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn fnv(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

/// The frames whose pixels are pinned: spread over the scene, and off the round numbers where
/// the camera sits on a key.
fn reference_frames(length: u32) -> Vec<u32> {
    let mut frames: Vec<u32> = (0..REFERENCES)
        .map(|i| (i * length / REFERENCES + 3).min(length - 1))
        .collect();
    frames.dedup();
    frames
}

fn bench(paths: &[PathBuf], start: Option<u32>) -> Result<(), String> {
    println!(
        "{:<16} {:<6} {:>6} {:>9} {:>9} {:>9} {:>9}",
        "film", "opts", "frames", "cold ms", "mean ms", "worst ms", "hit ms"
    );
    for path in paths {
        for paused in [false, true] {
            let mut session = open(path)?;
            let film = session.film().clone();
            let scene = film.settings.active_scene;
            let length = film.scene_len(scene);
            let opts = options(&film, paused);
            let first = start.unwrap_or(length / 4).min(length.saturating_sub(1));
            let last = (first + FRAMES).min(length);
            let mut cold = Duration::ZERO;
            let mut best_mean = f64::MAX;
            let mut best_worst = f64::MAX;
            let mut best_hit = f64::MAX;
            let mut rendered = 0u32;
            let passes = std::env::var("PEGBAR_BENCH_PASSES")
                .ok()
                .and_then(|text| text.parse().ok())
                .unwrap_or(PASSES);
            for pass in 0..=passes {
                let mut total = Duration::ZERO;
                let mut worst = Duration::ZERO;
                let mut misses = 0u32;
                let mut hit_total = Duration::ZERO;
                let mut hits = 0u32;
                for frame in first..last {
                    let before = session.cache_stats().misses;
                    let at = Instant::now();
                    session
                        .render_frame(scene, frame, &opts)
                        .map_err(|e| e.to_string())?;
                    let took = at.elapsed();
                    if session.cache_stats().misses > before {
                        total += took;
                        worst = worst.max(took);
                        misses += 1;
                    } else {
                        hit_total += took;
                        hits += 1;
                    }
                }
                if pass == 0 {
                    // The first pass also reads every source tile; it is reported on its own.
                    cold = total / misses.max(1);
                    continue;
                }
                if misses > 0 {
                    rendered = misses;
                    best_mean = best_mean.min(ms(total) / f64::from(misses));
                    best_worst = best_worst.min(ms(worst));
                }
                if hits > 0 {
                    best_hit = best_hit.min(ms(hit_total) / f64::from(hits));
                }
            }
            let or_dash = |value: f64| {
                if value == f64::MAX {
                    "-".to_string()
                } else {
                    format!("{value:.2}")
                }
            };
            println!(
                "{:<16} {:<6} {:>6} {:>9.2} {:>9} {:>9} {:>9}",
                name(path),
                if paused { "paused" } else { "play" },
                rendered,
                ms(cold),
                or_dash(best_mean),
                or_dash(best_worst),
                or_dash(best_hit),
            );
        }
    }
    Ok(())
}

/// Play each film's scene through from the first frame, several times over, and print the best
/// time of every frame the compositor had to render once the film's drawings had been read.
fn frames(paths: &[PathBuf]) -> Result<(), String> {
    for path in paths {
        for paused in [false, true] {
            let mut session = open(path)?;
            let film = session.film().clone();
            let scene = film.settings.active_scene;
            let length = film.scene_len(scene);
            let opts = options(&film, paused);
            let mut best = vec![f64::MAX; length as usize];
            for pass in 0..=PASSES {
                for frame in 0..length {
                    let before = session.cache_stats().misses;
                    let at = Instant::now();
                    session
                        .render_frame(scene, frame, &opts)
                        .map_err(|e| e.to_string())?;
                    let took = ms(at.elapsed());
                    // The first pass also reads every source tile, and is not counted.
                    if pass > 0 && session.cache_stats().misses > before {
                        let slot = &mut best[frame as usize];
                        *slot = slot.min(took);
                    }
                }
            }
            let opts = if paused { "paused" } else { "play" };
            let mut rendered: Vec<(u32, f64)> = (0..length)
                .zip(best)
                .filter(|(_, took)| *took != f64::MAX)
                .collect();
            for (frame, took) in &rendered {
                println!("{} {opts} {frame:>4} {took:>7.2}", name(path));
            }
            let count = rendered.len().max(1);
            let mean = rendered.iter().map(|(_, took)| took).sum::<f64>() / count as f64;
            rendered.sort_by(|a, b| a.1.total_cmp(&b.1));
            let (slowest, worst) = rendered.last().copied().unwrap_or_default();
            let p95 = rendered
                .get((count * 95 / 100).min(count - 1))
                .map_or(0.0, |(_, took)| *took);
            println!(
                "{} {opts}: {} frames rendered of {length}, mean {mean:.2} ms, 95% within \
                 {p95:.2} ms, slowest {worst:.2} ms (frame {slowest})",
                name(path),
                rendered.len(),
            );
        }
    }
    Ok(())
}

fn reference_path(dir: &Path, film: &str, paused: bool, frame: u32) -> PathBuf {
    let opts = if paused { "paused" } else { "play" };
    dir.join(format!("{film}-{opts}-{frame:04}.rgba"))
}

fn dump(dir: &Path, paths: &[PathBuf]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    for path in paths {
        for paused in [false, true] {
            let mut session = open(path)?;
            let film = session.film().clone();
            let scene = film.settings.active_scene;
            let opts = options(&film, paused);
            for frame in reference_frames(film.scene_len(scene)) {
                let pixels = session
                    .render_frame(scene, frame, &opts)
                    .map_err(|e| e.to_string())?;
                let to = reference_path(dir, &name(path), paused, frame);
                println!("{:016x} {}", fnv(pixels), to.display());
                std::fs::write(&to, pixels).map_err(|e| format!("{}: {e}", to.display()))?;
            }
        }
    }
    Ok(())
}

fn compare(dir: &Path, paths: &[PathBuf]) -> Result<bool, String> {
    let mut frames = 0u32;
    let mut identical = 0u32;
    let mut largest = 0u8;
    let mut differing = 0u64;
    let mut alpha_lost = 0u64;
    for path in paths {
        for paused in [false, true] {
            let mut session = open(path)?;
            let film = session.film().clone();
            let scene = film.settings.active_scene;
            let opts = options(&film, paused);
            for frame in reference_frames(film.scene_len(scene)) {
                let from = reference_path(dir, &name(path), paused, frame);
                let want = std::fs::read(&from).map_err(|e| format!("{}: {e}", from.display()))?;
                let got = session
                    .render_frame(scene, frame, &opts)
                    .map_err(|e| e.to_string())?;
                if got.len() != want.len() {
                    return Err(format!("{}: the frame changed size", from.display()));
                }
                frames += 1;
                if got == want.as_slice() {
                    identical += 1;
                    continue;
                }
                let mut worst = 0u8;
                let mut count = 0u64;
                for (a, b) in got.chunks_exact(4).zip(want.chunks_exact(4)) {
                    if a == b {
                        continue;
                    }
                    count += 1;
                    for c in 0..4 {
                        worst = worst.max(a[c].abs_diff(b[c]));
                    }
                    // A pixel that was opaque and no longer is would be a hole in the picture.
                    if b[3] == 255 && a[3] != 255 {
                        alpha_lost += 1;
                    }
                }
                println!(
                    "{}: {count} pixels differ, by at most {worst}",
                    from.display()
                );
                largest = largest.max(worst);
                differing += count;
            }
        }
    }
    println!(
        "{frames} frames compared: {identical} identical, {differing} pixels differ in the rest, \
         largest difference {largest}/255, {alpha_lost} pixels lost opacity"
    );
    Ok(largest <= 1 && alpha_lost == 0)
}

fn run(args: &[String]) -> Result<bool, String> {
    let usage = "usage: render_bench bench [--start FRAME] FILM... | frames FILM... | dump DIR FILM... | compare DIR FILM...";
    let films = |from: &[String]| -> Vec<PathBuf> { from.iter().map(PathBuf::from).collect() };
    match args.first().map(String::as_str) {
        Some("bench") => {
            let (start, rest) = match args.get(1).map(String::as_str) {
                Some("--start") => {
                    let frame = args
                        .get(2)
                        .and_then(|text| text.parse().ok())
                        .ok_or(usage)?;
                    (Some(frame), &args[3..])
                }
                _ => (None, &args[1..]),
            };
            bench(&films(rest), start)?;
            Ok(true)
        }
        Some("frames") => {
            frames(&films(&args[1..]))?;
            Ok(true)
        }
        Some("dump") if args.len() > 2 => {
            dump(Path::new(&args[1]), &films(&args[2..]))?;
            Ok(true)
        }
        Some("compare") if args.len() > 2 => compare(Path::new(&args[1]), &films(&args[2..])),
        _ => Err(usage.to_string()),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
