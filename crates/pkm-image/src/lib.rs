//! Turns an image file into a PNG small enough to show in a viewer.
//!
//! Decoding covers PNG, JPEG, GIF, WebP, BMP, ICO, and TIFF. HEIC and AVIF are
//! not decoded: no decoder for them is compiled in, so they are reported as
//! [`ImageError::Unsupported`]. Input and decoded size are capped before any
//! pixel buffer is allocated.

use std::io::Cursor;

use image::{ImageFormat, ImageReader, Limits, imageops::FilterType};

/// The longest side of a decoded image, in pixels, that the desktop shows.
pub const MAX_SIDE: u32 = 4096;

/// The largest input accepted, in bytes.
pub const MAX_INPUT_BYTES: usize = 64 * 1024 * 1024;

/// The most pixels (width × height, from the header) that are decoded.
pub const MAX_PIXELS: u64 = 100_000_000;

/// The most memory the decoder may allocate for one image.
const MAX_ALLOC: u64 = 512 * 1024 * 1024;

#[derive(Debug)]
pub enum ImageError {
    /// The input, or the image its header declares, is too large to decode.
    /// The message says which limit applies.
    TooLarge { message: String },
    /// The bytes are not a format this crate decodes (including HEIC and AVIF).
    Unsupported,
    /// The format is known but the image could not be decoded.
    DecodeFailed { message: String },
}

impl ImageError {
    /// A stable code for clients: `too_large`, `unsupported_image`, or
    /// `decode_failed`.
    pub fn code(&self) -> &'static str {
        match self {
            Self::TooLarge { .. } => "too_large",
            Self::Unsupported => "unsupported_image",
            Self::DecodeFailed { .. } => "decode_failed",
        }
    }
}

impl std::fmt::Display for ImageError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooLarge { message } => formatter.write_str(message),
            Self::Unsupported => formatter.write_str(
                "this image format is not supported (HEIC and AVIF cannot be shown here)",
            ),
            Self::DecodeFailed { message } => {
                write!(formatter, "the image could not be decoded: {message}")
            }
        }
    }
}

impl std::error::Error for ImageError {}

/// Converts an image to PNG, downscaled so that its longer side is at most
/// `max_side` pixels (never upscaled). `max_side` below 1 is treated as 1.
///
/// Refuses input over [`MAX_INPUT_BYTES`] and images whose header declares more
/// than [`MAX_PIXELS`] pixels, before decoding. Decoding allocates at most
/// 512 MiB.
pub fn to_png(bytes: &[u8], max_side: u32) -> Result<Vec<u8>, ImageError> {
    if bytes.len() > MAX_INPUT_BYTES {
        return Err(ImageError::TooLarge {
            message: format!(
                "the image is {} bytes, more than the {}-byte limit",
                bytes.len(),
                MAX_INPUT_BYTES
            ),
        });
    }
    let probe = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|error| ImageError::DecodeFailed {
            message: error.to_string(),
        })?;
    if probe.format().is_none() {
        return Err(ImageError::Unsupported);
    }
    let (width, height) = probe.into_dimensions().map_err(decode_error)?;
    let pixels = u64::from(width) * u64::from(height);
    if pixels > MAX_PIXELS {
        return Err(ImageError::TooLarge {
            message: format!(
                "the image is {width} x {height} pixels, more than the {MAX_PIXELS}-pixel limit"
            ),
        });
    }

    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|error| ImageError::DecodeFailed {
            message: error.to_string(),
        })?;
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_ALLOC);
    reader.limits(limits);
    let decoded = reader.decode().map_err(decode_error)?;

    let max_side = max_side.max(1);
    let long = width.max(height);
    let image = if long > max_side {
        let scale = f64::from(max_side) / f64::from(long);
        let scaled_width = scaled(width, scale);
        let scaled_height = scaled(height, scale);
        decoded.resize_exact(scaled_width, scaled_height, FilterType::CatmullRom)
    } else {
        decoded
    };

    let mut png = Vec::new();
    image
        .write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
        .map_err(|error| ImageError::DecodeFailed {
            message: error.to_string(),
        })?;
    Ok(png)
}

/// One side after scaling by `scale`, rounded and never below one pixel.
fn scaled(side: u32, scale: f64) -> u32 {
    let value = (f64::from(side) * scale).round();
    (value as u32).max(1)
}

/// Maps a decoder error: unknown or disabled formats are unsupported, decoder
/// limits are too large, anything else failed to decode.
fn decode_error(error: image::ImageError) -> ImageError {
    match error {
        image::ImageError::Unsupported(_) => ImageError::Unsupported,
        image::ImageError::Limits(error) => ImageError::TooLarge {
            message: error.to_string(),
        },
        other => ImageError::DecodeFailed {
            message: other.to_string(),
        },
    }
}

#[cfg(test)]
mod tests {
    use image::{DynamicImage, RgbImage};

    use super::*;

    fn gradient(width: u32, height: u32) -> RgbImage {
        RgbImage::from_fn(width, height, |x, y| {
            image::Rgb([(x * 4) as u8, (y * 8) as u8, 128])
        })
    }

    fn encode(image: &RgbImage, format: ImageFormat) -> Vec<u8> {
        let mut bytes = Vec::new();
        DynamicImage::ImageRgb8(image.clone())
            .write_to(&mut Cursor::new(&mut bytes), format)
            .unwrap();
        bytes
    }

    /// A 54-byte BMP header claiming a 24-bit image of the given size. The
    /// pixel data is absent: only the header is read.
    fn bmp_header(width: i32, height: i32) -> Vec<u8> {
        let mut header = Vec::new();
        header.extend_from_slice(b"BM");
        header.extend_from_slice(&54u32.to_le_bytes()); // file size
        header.extend_from_slice(&[0; 4]); // reserved
        header.extend_from_slice(&54u32.to_le_bytes()); // pixel data offset
        header.extend_from_slice(&40u32.to_le_bytes()); // info header size
        header.extend_from_slice(&width.to_le_bytes());
        header.extend_from_slice(&height.to_le_bytes());
        header.extend_from_slice(&1u16.to_le_bytes()); // planes
        header.extend_from_slice(&24u16.to_le_bytes()); // bits per pixel
        header.extend_from_slice(&[0; 24]); // compression through colours
        header
    }

    #[test]
    fn converts_a_synthetic_tiff_to_a_png_of_the_same_pixels() {
        let tiff = encode(&gradient(64, 32), ImageFormat::Tiff);
        let png = to_png(&tiff, MAX_SIDE).unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        let decoded = image::load_from_memory_with_format(&png, ImageFormat::Png)
            .unwrap()
            .to_rgb8();
        assert_eq!(decoded.dimensions(), (64, 32));
        assert_eq!(decoded.get_pixel(10, 5), &image::Rgb([40, 40, 128]));
    }

    #[test]
    fn converts_a_synthetic_bmp() {
        let bmp = encode(&gradient(16, 8), ImageFormat::Bmp);
        let png = to_png(&bmp, MAX_SIDE).unwrap();
        let decoded = image::load_from_memory_with_format(&png, ImageFormat::Png)
            .unwrap()
            .to_rgb8();
        assert_eq!(decoded.dimensions(), (16, 8));
        assert_eq!(decoded.get_pixel(3, 2), &image::Rgb([12, 16, 128]));
    }

    #[test]
    fn downscales_the_long_side_and_keeps_the_ratio() {
        let wide = encode(&gradient(5000, 10), ImageFormat::Png);
        let png = to_png(&wide, MAX_SIDE).unwrap();
        let decoded = image::load_from_memory_with_format(&png, ImageFormat::Png).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (4096, 8));
    }

    #[test]
    fn never_upscales() {
        let small = encode(&gradient(20, 10), ImageFormat::Png);
        let png = to_png(&small, MAX_SIDE).unwrap();
        let decoded = image::load_from_memory_with_format(&png, ImageFormat::Png).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (20, 10));
        let shrunk = to_png(&small, 5).unwrap();
        let decoded = image::load_from_memory_with_format(&shrunk, ImageFormat::Png).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (5, 3));
    }

    #[test]
    fn garbage_is_unsupported() {
        let error = to_png(b"this is not an image at all", MAX_SIDE).unwrap_err();
        assert!(matches!(error, ImageError::Unsupported));
        assert_eq!(error.code(), "unsupported_image");
        assert!(matches!(
            to_png(&[], MAX_SIDE),
            Err(ImageError::Unsupported)
        ));
    }

    #[test]
    fn a_declared_size_over_the_pixel_limit_is_refused_before_decoding() {
        let header = bmp_header(20_000, 20_000);
        let error = to_png(&header, MAX_SIDE).unwrap_err();
        assert!(matches!(error, ImageError::TooLarge { .. }), "{error:?}");
        assert_eq!(error.code(), "too_large");
        assert!(error.to_string().contains("20000 x 20000"));
    }

    #[test]
    fn an_input_over_the_byte_limit_is_refused() {
        let oversized = vec![0u8; MAX_INPUT_BYTES + 1];
        let error = to_png(&oversized, MAX_SIDE).unwrap_err();
        assert!(matches!(error, ImageError::TooLarge { .. }));
    }

    #[test]
    fn a_truncated_image_is_a_decode_failure() {
        let png = encode(&gradient(64, 64), ImageFormat::Png);
        let error = to_png(&png[..png.len() / 2], MAX_SIDE).unwrap_err();
        assert!(
            matches!(error, ImageError::DecodeFailed { .. }),
            "{error:?}"
        );
        assert_eq!(error.code(), "decode_failed");
    }
}
