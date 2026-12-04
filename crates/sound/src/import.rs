//! Decoding MP3 and Ogg Vorbis for import.
//!
//! WAV is read by `crates/files`, which owns the WAV reader and its limits. The two compressed
//! formats a person is likely to drop on a film are decoded here so that the sound engine has one
//! way to turn a file into an [`AudioBuffer`]. The decoder is Project Symphonia, used under the
//! Mozilla Public License 2.0; the notice is in the repository's `NOTICE.md`.

use std::io::Cursor;

use pegbar_core::prelude::*;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;

/// The largest number of samples an import will decode, across every channel.
pub const MAX_SAMPLES: usize = 96_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Container {
    Mp3,
    Ogg,
    Wav,
    Unknown,
}

fn sniff(bytes: &[u8]) -> Container {
    if bytes.len() >= 4 && &bytes[..4] == b"OggS" {
        return Container::Ogg;
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return Container::Wav;
    }
    let mp3 = bytes.starts_with(b"ID3")
        || (bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0);
    if mp3 {
        return Container::Mp3;
    }
    Container::Unknown
}

fn label(container: Container) -> &'static str {
    match container {
        Container::Mp3 => "MP3",
        Container::Ogg => "Ogg Vorbis",
        Container::Wav => "WAV",
        Container::Unknown => "audio",
    }
}

fn read_error(container: Container, error: SymphoniaError) -> PegbarError {
    match error {
        SymphoniaError::Unsupported(_) => PegbarError::unsupported(format!(
            "the {} stream uses a codec this build cannot decode: {error}",
            label(container)
        )),
        _ => PegbarError::format(format!(
            "the file could not be read as {}: {error}",
            label(container)
        )),
    }
}

/// Decode an MP3 or Ogg Vorbis file into interleaved `f32` samples.
///
/// The container is recognised by its marker, not by a file extension. WAV is refused with a
/// pointer to `crates/files`, and anything that is not audio is refused with the formats this
/// function accepts.
pub fn decode_audio(bytes: &[u8]) -> Result<AudioBuffer> {
    if bytes.is_empty() {
        return Err(PegbarError::format(
            "the file is empty; expected an MP3 or Ogg Vorbis file",
        ));
    }
    let container = sniff(bytes);
    match container {
        Container::Wav => {
            return Err(PegbarError::unsupported(
                "WAV files are read by crates/files; this decoder reads MP3 and Ogg Vorbis",
            ))
        }
        Container::Unknown => {
            return Err(PegbarError::format(
                "the file is not audio this build reads; expected an MP3 or Ogg Vorbis file",
            ))
        }
        Container::Mp3 | Container::Ogg => {}
    }
    decode_symphonia(bytes, container)
}

fn decode_symphonia(bytes: &[u8], container: Container) -> Result<AudioBuffer> {
    let source = MediaSourceStream::new(Box::new(Cursor::new(bytes.to_vec())), Default::default());
    let mut hint = Hint::new();
    if container == Container::Mp3 {
        hint.with_extension("mp3");
    } else {
        hint.with_extension("ogg");
    }
    let mut format = symphonia::default::get_probe()
        .probe(
            &hint,
            source,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(|error| read_error(container, error))?;
    let (track_id, mut decoder) = {
        let track = format
            .default_track(TrackType::Audio)
            .ok_or_else(|| PegbarError::format("the file holds no audio track"))?;
        let params = track
            .codec_params
            .as_ref()
            .and_then(|params| params.audio())
            .ok_or_else(|| PegbarError::format("the file holds no audio track"))?;
        let decoder = symphonia::default::get_codecs()
            .make_audio_decoder(params, &AudioDecoderOptions::default())
            .map_err(|error| read_error(container, error))?;
        (track.id, decoder)
    };

    let mut sample_rate = 0u32;
    let mut channels = 0usize;
    let mut data: Vec<f32> = Vec::new();
    loop {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            // A chained Ogg stream changes the track list under the reader; its seam is the end.
            Err(SymphoniaError::ResetRequired) => break,
            Err(SymphoniaError::IoError(error))
                if error.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break
            }
            Err(error) => return Err(read_error(container, error)),
        };
        if packet.track_id != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            // A damaged frame in a stream that otherwise decodes is skipped, not fatal.
            Err(SymphoniaError::DecodeError(_)) | Err(SymphoniaError::IoError(_)) => continue,
            Err(error) => return Err(read_error(container, error)),
        };
        let spec = decoded.spec();
        if sample_rate == 0 {
            sample_rate = spec.rate();
            channels = spec.channels().count();
        }
        if spec.rate() != sample_rate || spec.channels().count() != channels {
            return Err(PegbarError::format(format!(
                "the {} changes its sample rate or channel count part way through",
                label(container)
            )));
        }
        if channels == 0 || sample_rate == 0 {
            return Err(PegbarError::format(
                "the audio has no sample rate or no channels",
            ));
        }
        let count = decoded.samples_interleaved();
        let will_hold = data.len().saturating_add(count);
        if will_hold > MAX_SAMPLES {
            return Err(PegbarError::OutOfMemory(format!(
                "the audio is longer than this build imports ({MAX_SAMPLES} samples)"
            )));
        }
        let mut samples = vec![0f32; count];
        decoded.copy_to_slice_interleaved(&mut samples);
        data.extend_from_slice(&samples);
    }

    if data.is_empty() || sample_rate == 0 || channels == 0 {
        return Err(PegbarError::format(format!(
            "the {} holds no audio",
            label(container)
        )));
    }
    // A trailing partial frame cannot be played; drop it rather than misalign the channels.
    let whole = data.len() - data.len() % channels;
    data.truncate(whole);
    Ok(AudioBuffer {
        sample_rate,
        channels: channels as u16,
        data,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const MP3: &[u8] = include_bytes!("../tests/fixtures/tone.mp3");
    const OGG: &[u8] = include_bytes!("../tests/fixtures/tone.ogg");

    #[test]
    fn an_mp3_decodes_to_its_rate_and_length() {
        let audio = decode_audio(MP3).expect("mp3");
        assert_eq!(audio.sample_rate, 48_000);
        assert_eq!(audio.channels, 1);
        let seconds = audio.seconds();
        assert!(
            (0.20..=0.30).contains(&seconds),
            "gapless mp3 should be about a quarter second, was {seconds}"
        );
        assert!(audio.peak() > 0.1, "the tone is audible: {}", audio.peak());
        assert!(audio.peak() <= 1.0);
    }

    #[test]
    fn an_ogg_vorbis_decodes_to_its_rate_and_length() {
        let audio = decode_audio(OGG).expect("ogg");
        assert_eq!(audio.sample_rate, 48_000);
        assert_eq!(audio.channels, 1);
        let seconds = audio.seconds();
        assert!(
            (0.22..=0.30).contains(&seconds),
            "vorbis should be about a quarter second, was {seconds}"
        );
        assert!(audio.peak() > 0.1, "the tone is audible: {}", audio.peak());
        assert!(audio.peak() <= 1.0);
    }

    #[test]
    fn the_sniffer_reads_markers_not_extensions() {
        assert_eq!(sniff(MP3), Container::Mp3);
        assert_eq!(sniff(OGG), Container::Ogg);
        assert_eq!(sniff(b"RIFF\0\0\0\0WAVEfmt "), Container::Wav);
        assert_eq!(sniff(b"not audio"), Container::Unknown);
        assert_eq!(sniff(&[]), Container::Unknown);
    }

    #[test]
    fn a_file_that_is_not_audio_is_refused_with_a_clear_error() {
        let error = decode_audio(b"this is a text file, not a film").expect_err("refused");
        let message = error.to_string();
        assert!(message.contains("not audio"), "{message}");
        assert!(message.contains("MP3"), "{message}");
        assert!(message.contains("Ogg Vorbis"), "{message}");
        assert!(decode_audio(b"").is_err());
    }

    #[test]
    fn a_mixer_decodes_and_loads_an_mp3() {
        let mut mixer = crate::mixer();
        let info = mixer.import(SoundId(1), MP3).expect("import");
        assert_eq!(info.sample_rate, 48_000);
        assert!(mixer.pcm(SoundId(1)).is_some());
        assert!(mixer.sound_levels(SoundId(1)).is_some());
    }

    #[test]
    fn truncated_compressed_files_do_not_panic() {
        for cut in [1usize, 4, 10, 64, 512, MP3.len() / 2] {
            let _ = decode_audio(&MP3[..cut.min(MP3.len())]);
            let _ = decode_audio(&OGG[..cut.min(OGG.len())]);
        }
    }

    #[test]
    fn a_wav_is_pointed_at_the_files_importer() {
        let error = decode_audio(b"RIFF\x20\x00\x00\x00WAVEfmt \x10\x00\x00\x00").expect_err("wav");
        assert!(matches!(error, PegbarError::Unsupported(_)), "{error:?}");
        let message = error.to_string();
        assert!(message.contains("WAV"), "{message}");
        assert!(message.contains("crates/files"), "{message}");
    }
}
