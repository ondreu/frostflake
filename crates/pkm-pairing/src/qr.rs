//! Drawing a pairing code for the screen.

use qrcodegen::{QrCode, QrCodeEcc, QrSegment};
use serde::Serialize;

/// A QR code as its dark squares, row by row: `1` dark, `0` light.
#[derive(Clone, Serialize, PartialEq)]
pub struct Qr {
    pub size: usize,
    pub squares: String,
}

impl Qr {
    /// `None` when the text is too long for one.
    pub fn of(text: &str) -> Option<Self> {
        let segments = QrSegment::make_segments(text);
        // The least error correction, for the largest squares: a screen has
        // no scratches.
        let code = QrCode::encode_segments(&segments, QrCodeEcc::Low).ok()?;
        let size = code.size();
        let squares = (0..size)
            .flat_map(|y| (0..size).map(move |x| (x, y)))
            .map(|(x, y)| if code.get_module(x, y) { '1' } else { '0' })
            .collect();
        Some(Self {
            size: size as usize,
            squares,
        })
    }
}
