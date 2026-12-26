//! Reading a pairing code with a camera.

/// The largest picture read, in pixels: a camera's preview, scaled down.
pub const MAX_PICTURE: usize = 1024 * 1024;

/// Reads the text of a QR code in a camera picture, given as grey values
/// row by row; `None` when there is none in it.
pub fn read_qr(width: usize, grey: &[u8]) -> Option<String> {
    if width == 0 || grey.len() > MAX_PICTURE || !grey.len().is_multiple_of(width) {
        return None;
    }
    // The reader misses some codes at one size and finds them at another:
    // in 300 pictures of codes 120 to 340 pixels wide it read 84% as they
    // were, and 99% in one of these three sizes.
    [2, 4, 3]
        .into_iter()
        .find_map(|halves| read_enlarged(width, grey, halves))
}

/// Reads the picture enlarged to `halves` halves of its size.
fn read_enlarged(width: usize, grey: &[u8], halves: usize) -> Option<String> {
    let height = grey.len() / width;
    // Where a pixel of the enlarged picture is: the pixel before it, and how
    // far it is towards the next one, in 256ths.
    let place = |at: usize, length: usize| {
        let at = ((2 * at + 1) * 256 / halves).saturating_sub(128);
        let at = at.min((length - 1) * 256);
        (at / 256, at % 256)
    };
    let pixel =
        |x: usize, y: usize| usize::from(grey[y.min(height - 1) * width + x.min(width - 1)]);
    let mut picture = rqrr::PreparedImage::prepare_from_greyscale(
        width * halves / 2,
        height * halves / 2,
        |x, y| {
            let ((x, right), (y, down)) = (place(x, width), place(y, height));
            let row = |y| pixel(x, y) * (256 - right) + pixel(x + 1, y) * right;
            ((row(y) * (256 - down) + row(y + 1) * down) >> 16) as u8
        },
    );
    picture
        .detect_grids()
        .into_iter()
        .find_map(|grid| grid.decode().ok().map(|(_, text)| text))
}
