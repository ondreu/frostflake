use std::{collections::BTreeMap, ffi::OsStr, io, os::unix::ffi::OsStrExt};

use cap_std::fs::{File, MetadataExt, Permissions, PermissionsExt};
use pkm_core::Note;
use rustix::{
    fs::{
        Gid, Uid, XattrFlags, fchown, fgetxattr, fgetxattr_query, flistxattr, flistxattr_query,
        fremovexattr, fsetxattr,
    },
    io::Errno,
};

/// In a folder from the dialog of a Flatpak, newer systems show these on every
/// file: where it is outside the sandbox. They are made up when asked for,
/// differ for each file, and nobody may set them.
const PORTAL: &[u8] = b"user.document-portal.";

pub(super) fn copy(original: &File, staged: &File, permissions: Permissions) -> io::Result<()> {
    let desired = attributes(original)?;
    if permissions.mode() & 0o6000 != 0
        || desired
            .keys()
            .any(|name| name == b"security.capability" || name.starts_with(b"trusted."))
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "note has privileged file metadata",
        ));
    }
    let (uid, gid) = owner(original)?;
    if owner(staged)? != (uid, gid) {
        fchown(staged, Some(Uid::from_raw(uid)), Some(Gid::from_raw(gid)))?;
    }
    staged.set_permissions(permissions)?;

    let existing = attributes(staged)?;
    for (name, value) in &desired {
        if existing.get(name) != Some(value) {
            fsetxattr(staged, OsStr::from_bytes(name), value, XattrFlags::empty())?;
        }
    }
    for name in existing.keys() {
        if !desired.contains_key(name) {
            fremovexattr(staged, OsStr::from_bytes(name))?;
        }
    }
    Ok(())
}

pub(super) fn verify(current: &File, staged: &File) -> io::Result<()> {
    if owner(current)? != owner(staged)? || attributes(current)? != attributes(staged)? {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "note ownership or extended attributes changed during save",
        ));
    }
    Ok(())
}

pub(super) fn fingerprint(file: &File) -> io::Result<String> {
    let metadata = file.metadata()?;
    let attributes: Vec<_> = attributes(file)?.into_iter().collect();
    let encoded = serde_json::to_string(&(
        metadata.uid(),
        metadata.gid(),
        metadata.mode(),
        metadata.nlink(),
        attributes,
    ))
    .map_err(io::Error::other)?;
    Ok(Note::from_source(encoded).revision().to_string())
}

fn owner(file: &File) -> io::Result<(u32, u32)> {
    let metadata = file.metadata()?;
    Ok((metadata.uid(), metadata.gid()))
}

fn attributes(file: &File) -> io::Result<BTreeMap<Vec<u8>, Vec<u8>>> {
    let expected = match flistxattr_query(file) {
        Ok(length) => length,
        Err(Errno::NOTSUP) => return Ok(BTreeMap::new()),
        Err(error) => return Err(error.into()),
    };
    let mut names = vec![0; expected.max(1)];
    let length = flistxattr(file, names.as_mut_slice())?;
    let mut values = BTreeMap::new();
    for name in names[..length]
        .split(|byte| *byte == 0)
        .filter(|name| !name.is_empty() && !name.starts_with(PORTAL))
    {
        let attr = OsStr::from_bytes(name);
        let mut value = vec![0; fgetxattr_query(file, attr)?.max(1)];
        let length = fgetxattr(file, attr, value.as_mut_slice())?;
        value.truncate(length);
        values.insert(name.to_vec(), value);
    }
    Ok(values)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every save in such a folder failed with "permission was denied".
    #[test]
    fn what_the_document_portal_says_about_a_file_is_not_the_files() {
        let folder = tempfile::tempdir().unwrap();
        let file = |name: &str, place: &[u8]| {
            let file = std::fs::File::create(folder.path().join(name)).unwrap();
            let set = |name: &str, value: &[u8]| fsetxattr(&file, name, value, XattrFlags::empty());
            set("user.document-portal.host-path", place).unwrap();
            (file.try_clone().map(File::from_std).unwrap(), file)
        };
        let (original, raw) = file("Plan.md", b"/home/someone/Plan.md");
        fsetxattr(&raw, "user.colour", b"blue", XattrFlags::empty()).unwrap();
        let (staged, raw) = file("staged", b"/home/someone/staged");
        copy(
            &original,
            &staged,
            original.metadata().unwrap().permissions(),
        )
        .unwrap();
        verify(&original, &staged).unwrap();
        let read = |name: &str| {
            let mut value = vec![0; 64];
            let length = fgetxattr(&raw, name, value.as_mut_slice()).unwrap();
            value.truncate(length);
            value
        };
        assert_eq!(read("user.colour"), b"blue", "the user's own go along");
        assert_eq!(
            read("user.document-portal.host-path"),
            b"/home/someone/staged"
        );
    }
}
