//! Read-only check shared by Setup and the downloader. The ZIP comment binds
//! the complete unsigned executable (except the final digest) to its version.
//! This catches corruption. The configured release channel supplies trust.
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Seek, SeekFrom},
    os::windows::fs::OpenOptionsExt,
    path::Path,
};

pub fn verify(path: &Path, version: &str) -> io::Result<fs::File> {
    let invalid = || io::Error::from(io::ErrorKind::InvalidData);
    let mut file = fs::OpenOptions::new().read(true).share_mode(1).open(path)?;
    let size = file.metadata()?.len();
    if !(4096..=512 * 1024 * 1024).contains(&size) {
        return Err(invalid());
    }
    let mut dos = [0; 64];
    file.read_exact(&mut dos)?;
    if &dos[..2] != b"MZ" {
        return Err(invalid());
    }
    let pe = u32::from_le_bytes(dos[60..].try_into().unwrap()) as u64;
    file.seek(SeekFrom::Start(pe))?;
    let mut header = [0; 94];
    file.read_exact(&mut header)?;
    if &header[..6] != b"PE\0\0\x64\x86" || header[24..26] != [11, 2] || header[92..94] != [2, 0] {
        return Err(invalid());
    }
    let stamp =
        format!("Meowtion:weex:8BB2F5B9-B673-4A8B-9AA9-C0645E8B40CD:Setup:x64:1:{version}:");
    let mut tail = vec![0; 22 + stamp.len() + 64];
    file.seek(SeekFrom::End(-(tail.len() as i64)))?;
    file.read_exact(&mut tail)?;
    if !tail.starts_with(b"PK\x05\x06")
        || u16::from_le_bytes([tail[20], tail[21]]) as usize != stamp.len() + 64
        || !tail[22..].starts_with(stamp.as_bytes())
    {
        return Err(invalid());
    }
    file.rewind()?;
    let mut hash = Sha256::new();
    let mut input = (&mut file).take(size - 64);
    if io::copy(&mut input, &mut hash)? != size - 64
        || format!("{:x}", hash.finalize()).as_bytes() != &tail[tail.len() - 64..]
    {
        return Err(invalid());
    }
    file.rewind()?;
    Ok(file)
}
