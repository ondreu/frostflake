use std::{env, io, path::PathBuf};

use crate::{BatchState, Vault, VaultError};

pub struct VaultOptions {
    root: PathBuf,
    pub allow_write: bool,
    batch_state: Option<PathBuf>,
}

impl VaultOptions {
    pub fn from_env(program: &str) -> io::Result<Self> {
        let invalid = || {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("usage: {program} VAULT [--allow-write [--batch-state DIRECTORY]]"),
            )
        };
        let mut args = env::args_os().skip(1);
        let root = args
            .next()
            .filter(|value| {
                !value.is_empty() && value != "--allow-write" && value != "--batch-state"
            })
            .ok_or_else(invalid)?;
        let mut options = Self {
            root: root.into(),
            allow_write: false,
            batch_state: None,
        };
        while let Some(flag) = args.next() {
            if flag == "--allow-write" && !options.allow_write {
                options.allow_write = true;
            } else if flag == "--batch-state" && options.batch_state.is_none() {
                let directory = args
                    .next()
                    .filter(|value| {
                        !value.is_empty() && value != "--allow-write" && value != "--batch-state"
                    })
                    .ok_or_else(invalid)?;
                options.batch_state = Some(directory.into());
            } else {
                return Err(invalid());
            }
        }
        if !options.allow_write && options.batch_state.is_some() {
            return Err(invalid());
        }
        Ok(options)
    }

    pub fn open(&self) -> Result<(Vault, Option<BatchState>), VaultError> {
        let vault = Vault::open(&self.root)?;
        let state = self
            .batch_state
            .as_deref()
            .map(|directory| BatchState::open(&self.root, directory))
            .transpose()?;
        Ok((vault, state))
    }
}
