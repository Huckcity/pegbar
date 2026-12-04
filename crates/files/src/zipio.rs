//! Reading zip archives with limits, for every format that is a zip.

use std::io::{Cursor, Read};

use pegbar_core::prelude::*;
use zip::ZipArchive;

/// The most entries any import reads.
pub(crate) const MAX_ENTRIES: usize = 20_000;
/// The most bytes any single entry may expand to.
pub(crate) const MAX_ENTRY_BYTES: u64 = 512 * 1024 * 1024;
/// The most bytes all entries may expand to.
pub(crate) const MAX_TOTAL_BYTES: u64 = 1024 * 1024 * 1024;

/// Read every file in a zip, refusing an archive that would expand past the limits.
pub(crate) fn read_entries(
    bytes: &[u8],
    max_entries: usize,
    max_entry: u64,
    max_total: u64,
) -> Result<Vec<(String, Vec<u8>)>> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| PegbarError::format(format!("this is not a zip file: {e}")))?;
    if archive.len() > max_entries {
        return Err(PegbarError::format(format!(
            "the zip holds {} entries and the limit is {max_entries}",
            archive.len()
        )));
    }
    let mut out = Vec::with_capacity(archive.len());
    let mut total = 0u64;
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|e| PegbarError::io(format!("could not read zip entry {index}: {e}")))?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().to_string();
        let declared = entry.size();
        if declared > max_entry {
            return Err(PegbarError::format(format!(
                "{name} expands to {declared} bytes and the limit is {max_entry}"
            )));
        }
        total = total
            .checked_add(declared)
            .filter(|total| *total <= max_total)
            .ok_or_else(|| {
                PegbarError::format(format!("the zip expands to more than {max_total} bytes"))
            })?;
        let limit = max_entry.min(u64::MAX - 1);
        let mut data = Vec::new();
        entry
            .take(limit + 1)
            .read_to_end(&mut data)
            .map_err(|e| PegbarError::io(format!("could not read {name}: {e}")))?;
        if data.len() as u64 > limit {
            return Err(PegbarError::format(format!(
                "{name} expands past the {max_entry} byte limit"
            )));
        }
        out.push((name, data));
    }
    Ok(out)
}
