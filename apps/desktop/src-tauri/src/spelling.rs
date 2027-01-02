//! Spelling for the page: the dictionaries it was given, one for each
//! language (`packages/ui/src/spell-check.ts` asks).

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError},
};

use pkm_spell::Spelling;

#[derive(Default)]
pub struct Languages(Mutex<HashMap<String, Arc<Spelling>>>);

impl Languages {
    fn get(&self, language: &str) -> Result<Arc<Spelling>, String> {
        let all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        all.get(language)
            .cloned()
            .ok_or_else(|| "This dictionary is not loaded.".to_owned())
    }
}

async fn apart<T: Send + 'static>(
    run: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(run)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn spell_load(
    languages: tauri::State<'_, Languages>,
    language: String,
    aff: String,
    dic: String,
) -> Result<(), String> {
    let read = apart(move || Spelling::new(&aff, &dic)).await?;
    let mut all = languages.0.lock().unwrap_or_else(PoisonError::into_inner);
    all.insert(language, Arc::new(read));
    Ok(())
}

#[tauri::command]
pub fn spell_forget(languages: tauri::State<'_, Languages>, language: String) {
    let mut all = languages.0.lock().unwrap_or_else(PoisonError::into_inner);
    all.remove(&language);
}

#[tauri::command]
pub async fn spell_check(
    languages: tauri::State<'_, Languages>,
    language: String,
    words: Vec<String>,
) -> Result<Vec<bool>, String> {
    let known = languages.get(&language)?;
    apart(move || Ok(words.iter().map(|word| known.knows(word)).collect())).await
}

#[tauri::command]
pub async fn spell_suggest(
    languages: tauri::State<'_, Languages>,
    language: String,
    word: String,
) -> Result<Vec<String>, String> {
    let known = languages.get(&language)?;
    apart(move || Ok(known.suggest(&word))).await
}
