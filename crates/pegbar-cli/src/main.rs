//! Pegbar on the command line.
//!
//! The same session the browser drives, without a browser: open a project, look at it, check it,
//! and export it. Automated runs use this for the parts of a journey that do not need a screen.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand, ValueEnum};
use pegbar_core::prelude::*;
use session::Session;

#[derive(Parser)]
#[command(
    name = "pegbar",
    about = "Inspect, validate and export a Pegbar project."
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Clone, Copy, ValueEnum)]
enum Format {
    Pegbar,
    Gif,
    PngSequence,
    SpriteSheet,
    Wav,
}

#[derive(Subcommand)]
enum Command {
    /// Write an empty project.
    New {
        /// Where to write it.
        out: PathBuf,
        /// Frames per second.
        #[arg(long, default_value_t = 24)]
        fps: u32,
        /// Field width in pixels.
        #[arg(long, default_value_t = 1920)]
        width: u32,
        /// Field height in pixels.
        #[arg(long, default_value_t = 1080)]
        height: u32,
        /// Frames in the first scene.
        #[arg(long, default_value_t = 24)]
        frames: u32,
    },
    /// Print what a project holds.
    Info {
        /// The project file.
        project: PathBuf,
    },
    /// List scenes, planes and exposures.
    List {
        /// The project file.
        project: PathBuf,
    },
    /// Check a project and report what is wrong. Exits 1 when there is an error.
    Validate {
        /// The project file.
        project: PathBuf,
    },
    /// Export a project.
    Export {
        /// The project file.
        project: PathBuf,
        /// What to write.
        #[arg(long, value_enum)]
        format: Format,
        /// Where to write it.
        #[arg(long)]
        out: PathBuf,
        /// Only this scene.
        #[arg(long)]
        scene: Option<u32>,
        /// Only this global frame range, as `from-to`.
        #[arg(long)]
        range: Option<String>,
        /// Output width in pixels.
        #[arg(long)]
        width: Option<u32>,
        /// Output height in pixels.
        #[arg(long)]
        height: Option<u32>,
        /// Leave the background transparent.
        #[arg(long)]
        transparent: bool,
        /// How many times an animated image loops; omit to loop forever.
        #[arg(long)]
        loops: Option<u16>,
        /// Frames per row in a sprite sheet.
        #[arg(long)]
        columns: Option<u32>,
    },
}

fn open(path: &Path) -> Result<(Session, Vec<String>), String> {
    let bytes =
        std::fs::read(path).map_err(|e| format!("could not read {}: {e}", path.display()))?;
    Session::from_project(&bytes).map_err(|e| format!("{}: {e}", path.display()))
}

fn parse_range(text: &str) -> Result<(u32, u32), String> {
    let (from, to) = text
        .split_once('-')
        .ok_or_else(|| format!("a range is written as from-to, not {text:?}"))?;
    let from = from
        .trim()
        .parse()
        .map_err(|_| format!("{from:?} is not a frame"))?;
    let to = to
        .trim()
        .parse()
        .map_err(|_| format!("{to:?} is not a frame"))?;
    if from > to {
        return Err(format!("the range {from}-{to} runs backwards"));
    }
    Ok((from, to))
}

fn run(cli: Cli) -> Result<(), String> {
    match cli.command {
        Command::New {
            out,
            fps,
            width,
            height,
            frames,
        } => {
            let mut session = Session::new(
                Fps::new(fps.max(1), 1),
                Field::new(width.max(1), height.max(1), 96.0),
                frames,
            );
            let bytes = session.save().map_err(|e| e.to_string())?;
            std::fs::write(&out, bytes)
                .map_err(|e| format!("could not write {}: {e}", out.display()))?;
            println!("wrote {} ({} frames at {fps} fps)", out.display(), frames);
            Ok(())
        }
        Command::Info { project } => {
            let (session, warnings) = open(&project)?;
            for warning in &warnings {
                println!("warning: {warning}");
            }
            let film = session.film();
            println!("title: {}", film.meta.title);
            println!("author: {}", film.meta.author);
            println!(
                "field: {}x{} at {:.0} dpi",
                film.field.w, film.field.h, film.field.dpi
            );
            println!("frame rate: {}/{}", film.fps.num, film.fps.den);
            println!("scenes: {}", film.scenes.len());
            println!("frames: {}", film.total_frames());
            println!("drawings: {}", film.drawings.len());
            println!("sound tracks: {}", film.sound.tracks.len());
            println!("tier: {:?}", session.entitlements().tier);
            println!("memory: {} bytes", session.memory_bytes());
            Ok(())
        }
        Command::List { project } => {
            let (session, _) = open(&project)?;
            let film = session.film();
            for scene in &film.scenes {
                println!(
                    "scene {} \"{}\" {} frames",
                    scene.id, scene.name, scene.length
                );
                for plane in &scene.planes {
                    println!(
                        "  plane {} \"{}\" depth {:.2} {} runs",
                        plane.id,
                        plane.name,
                        plane.depth,
                        plane.exposures.len()
                    );
                    for run in &plane.exposures {
                        let name = run
                            .drawing
                            .and_then(|d| film.drawing(d))
                            .map(|d| d.name.clone())
                            .unwrap_or_else(|| "-".to_string());
                        println!("    {:>4} +{:<4} {}", run.start, run.len, name);
                    }
                }
            }
            Ok(())
        }
        Command::Validate { project } => {
            let (session, warnings) = open(&project)?;
            for warning in &warnings {
                println!("warning: {warning}");
            }
            let issues = session.validate();
            for issue in &issues {
                let where_ = match (issue.scene, issue.frame) {
                    (Some(scene), Some(frame)) => format!(" (scene {scene}, frame {frame})"),
                    (Some(scene), None) => format!(" (scene {scene})"),
                    _ => String::new(),
                };
                println!("{:?}: {}{}", issue.severity, issue.message, where_);
            }
            if issues.is_empty() && warnings.is_empty() {
                println!("no problems");
            }
            if issues.iter().any(|i| i.severity == Severity::Error) {
                return Err("the project has errors".to_string());
            }
            Ok(())
        }
        Command::Export {
            project,
            format,
            out,
            scene,
            range,
            width,
            height,
            transparent,
            loops,
            columns,
        } => {
            let (mut session, warnings) = open(&project)?;
            for warning in &warnings {
                println!("warning: {warning}");
            }
            let field = session.film().field;
            let format = match format {
                Format::Pegbar => ExportFormat::Pegbar,
                Format::Gif => ExportFormat::Gif,
                Format::PngSequence => ExportFormat::PngSequence,
                Format::SpriteSheet => ExportFormat::SpriteSheet,
                Format::Wav => ExportFormat::Wav,
            };
            let mut opts =
                ExportOpts::new(format, width.unwrap_or(field.w), height.unwrap_or(field.h));
            opts.transparent = transparent;
            opts.loops = loops;
            if let Some(scene) = scene {
                opts.scenes = Some(vec![SceneId(u64::from(scene))]);
            }
            if let Some(range) = range {
                opts.range = Some(parse_range(&range)?);
            }
            if let Some(columns) = columns {
                opts.atlas.columns = Some(columns.max(1));
            }
            let (bytes, report) = session.export(&opts).map_err(|e| e.to_string())?;
            std::fs::write(&out, &bytes)
                .map_err(|e| format!("could not write {}: {e}", out.display()))?;
            if let Some(atlas) = &report.atlas_json {
                let atlas_path = out.with_extension("json");
                std::fs::write(&atlas_path, atlas)
                    .map_err(|e| format!("could not write {}: {e}", atlas_path.display()))?;
                println!("wrote {}", atlas_path.display());
            }
            for note in &report.notes {
                println!("note: {note}");
            }
            println!(
                "wrote {} ({} frames, {} bytes)",
                out.display(),
                report.frames,
                report.bytes
            );
            Ok(())
        }
    }
}

fn main() -> ExitCode {
    match run(Cli::parse()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("pegbar: {message}");
            ExitCode::FAILURE
        }
    }
}
