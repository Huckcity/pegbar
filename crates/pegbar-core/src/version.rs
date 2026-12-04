//! The file format version and its migrations.

use crate::error::{PegbarError, Result};
use crate::model::Film;

/// The version this build reads and writes.
pub const FORMAT_VERSION: u32 = 1;

/// Bring a film read from disk up to [`FORMAT_VERSION`].
///
/// A film written by a newer build is refused rather than guessed at: opening it with an older
/// build would silently drop whatever the newer format carries.
pub fn migrate(film: &mut Film) -> Result<()> {
    if film.format == 0 {
        film.format = FORMAT_VERSION;
    }
    if film.format > FORMAT_VERSION {
        return Err(PegbarError::Unsupported(format!(
            "this file is format version {}, and this build reads up to {}",
            film.format, FORMAT_VERSION
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Field, Fps};

    #[test]
    fn a_current_film_passes_through() {
        let mut film = Film::new("t", Fps::new(24, 1), Field::hd(), 12);
        migrate(&mut film).expect("current");
        assert_eq!(film.format, FORMAT_VERSION);
    }

    #[test]
    fn a_newer_film_is_refused() {
        let mut film = Film::new("t", Fps::new(24, 1), Field::hd(), 12);
        film.format = FORMAT_VERSION + 1;
        assert!(migrate(&mut film).is_err());
    }

    #[test]
    fn an_unversioned_film_is_adopted() {
        let mut film = Film::new("t", Fps::new(24, 1), Field::hd(), 12);
        film.format = 0;
        migrate(&mut film).expect("legacy");
        assert_eq!(film.format, FORMAT_VERSION);
    }
}
