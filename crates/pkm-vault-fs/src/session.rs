use std::{env, io, path::PathBuf};

use crate::{Vault, VaultError, batch::BatchStore};

pub struct SessionOptions {
    path: PathBuf,
    pub allow_write: bool,
    batch_state: Option<PathBuf>,
}

impl SessionOptions {
    pub fn from_env(program: &str) -> io::Result<Self> {
        let invalid = || {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("usage: {program} VAULT [--allow-write [--batch-state DIRECTORY]]"),
            )
        };
        let mut args = env::args_os().skip(1);
        let path = args
            .next()
            .filter(|value| {
                !value.is_empty() && value != "--allow-write" && value != "--batch-state"
            })
            .ok_or_else(invalid)?;
        let mut allow_write = false;
        let mut batch_state = None;
        while let Some(flag) = args.next() {
            if flag == "--allow-write" && !allow_write {
                allow_write = true;
            } else if flag == "--batch-state" && batch_state.is_none() {
                batch_state = Some(
                    args.next()
                        .filter(|value| {
                            !value.is_empty()
                                && value != "--allow-write"
                                && value != "--batch-state"
                        })
                        .ok_or_else(invalid)?
                        .into(),
                );
            } else {
                return Err(invalid());
            }
        }
        if batch_state.is_some() && !allow_write {
            return Err(invalid());
        }
        Ok(Self {
            path: path.into(),
            allow_write,
            batch_state,
        })
    }

    pub fn open_vault(&self) -> Result<Vault, VaultError> {
        let mut vault = Vault::open(&self.path)?;
        if let Some(state) = &self.batch_state {
            vault.batch = Some(BatchStore::new(&self.path, state)?);
        }
        Ok(vault)
    }
}
