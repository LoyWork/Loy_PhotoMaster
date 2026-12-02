use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use develop_raster::{Rgb32f, resample::{resize, Filter}};
use image::{DynamicImage, ImageDecoder, ImageReader, RgbImage};
use lightcraft_color::{REC2020, SRGB, transfer::srgb_to_linear};
use lightcraft_develop::{DevelopSettings, Section};
use lightcraft_pipeline::{RenderRequest, SourceInfo, StageCache};

const MAX_SOURCE_PIXELS: u64 = 80_000_000;
const PREVIEW_EDGE: usize = 2048;

struct Preview {
    path: String,
    modified: Option<SystemTime>,
    length: u64,
    legacy_raw: bool,
    source: Arc<Rgb32f>,
    info: SourceInfo,
    stages: StageCache,
}

static PREVIEW: Mutex<Option<Preview>> = Mutex::new(None);

pub fn is_raw(path: &str) -> bool {
    picturama_raw::EXTENSIONS.contains(&extension(path).as_str())
}

fn extension(path: &str) -> String {
    Path::new(path).extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase()
}

fn source(path: &str, legacy_raw: bool) -> Result<(Rgb32f, SourceInfo), String> {
    if is_raw(path) && !legacy_raw {
        if let Ok(raw) = picturama_raw::decode_scene_file(Path::new(path)) {
            return Ok((Rgb32f { width: raw.width, height: raw.height, data: raw.data }, SourceInfo {
                raw: true,
                relative_wb: true,
                ..SourceInfo::default()
            }));
        }
    }

    let to_working = REC2020.from_xyz().mul(&SRGB.to_xyz());
    let to_linear = |p: [f32; 3]| to_working.apply(p.map(|v| f64::from(srgb_to_linear(v)))).map(|v| v as f32);
    let rgb = if is_raw(path) {
        let raw = picturama_raw::decode_file(path, legacy_raw)?;
        checked_source_size(raw.width, raw.height)?;
        Rgb32f { width: raw.width as usize, height: raw.height as usize, data: raw.data.chunks_exact(3)
            .map(|p| to_linear([p[0], p[1], p[2]].map(|v| f32::from(v) / 255.0))).collect() }
    } else if crate::import_scanner::ACCEPTED_HEIC.contains(&extension(path).as_str()) {
        let heif = crate::image::heif::decode_file(path)?;
        checked_source_size(heif.width, heif.height)?;
        from_rendered(DynamicImage::ImageRgb8(RgbImage::from_raw(heif.width, heif.height, heif.data)
            .ok_or("Invalid HEIF raster")?), to_linear)
    } else {
        let mut reader = ImageReader::open(path).map_err(|e| e.to_string())?
            .with_guessed_format().map_err(|e| e.to_string())?;
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(32768);
        limits.max_image_height = Some(32768);
        reader.limits(limits);
        let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
        let (width, height) = decoder.dimensions();
        checked_source_size(width, height)?;
        let orientation = decoder.orientation().map_err(|e| e.to_string())?;
        let mut image = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
        image.apply_orientation(orientation);
        from_rendered(image, to_linear)
    };
    Ok((rgb, SourceInfo::default()))
}

fn checked_source_size(width: u32, height: u32) -> Result<(), String> {
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_SOURCE_PIXELS {
        return Err("Photo exceeds the develop engine's source size limit".into());
    }
    Ok(())
}

fn from_rendered(image: DynamicImage, to_linear: impl Fn([f32; 3]) -> [f32; 3]) -> Rgb32f {
    let image = image.into_rgb32f();
    Rgb32f { width: image.width() as usize, height: image.height() as usize,
        data: image.pixels().map(|p| to_linear(p.0)).collect() }
}

fn with_preview<T>(path: &str, legacy_raw: bool, work: impl FnOnce(&Preview) -> T) -> Result<T, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let modified = meta.modified().ok();
    let mut cache = PREVIEW.lock().map_err(|_| "Develop preview cache is unavailable")?;
    if let Some(preview) = cache.as_ref().filter(|p| p.path == path && p.modified == modified
        && p.length == meta.len() && p.legacy_raw == legacy_raw) {
        return Ok(work(preview));
    }
    *cache = None;
    let (mut source, mut info) = source(path, legacy_raw)?;
    let long = source.width.max(source.height);
    if long > PREVIEW_EDGE {
        let scaled = |value: usize| (value * PREVIEW_EDGE / long).max(1);
        source = resize(&source, scaled(source.width), scaled(source.height), Filter::Mitchell);
        info.native_long = Some(long);
    }
    let preview = Preview { path: path.into(), modified, length: meta.len(), legacy_raw,
        source: Arc::new(source), info, stages: StageCache::default() };
    let result = work(&preview);
    *cache = Some(preview);
    Ok(result)
}

pub fn render(path: &str, legacy_raw: bool, mut settings: DevelopSettings, preview: bool) -> Result<Vec<u8>, String> {
    // PhotoMaster continues to handle crop, flip, and rotation in its shared display/export path.
    settings.orientation = Default::default();
    settings.geometry = Default::default();
    settings.crop = Default::default();
    if !settings.section_enabled("mixer") {
        settings.reset_section(Section::Mixer);
        settings.reset_section(Section::BwMix);
    }
    if !settings.section_enabled("grading") { settings.reset_section(Section::Grading); }
    if !settings.section_enabled("curve") { settings.reset_section(Section::Curve); }
    if !settings.section_enabled("pointColor") { settings.point_colors.clear(); }

    let request = |src: &Rgb32f| RenderRequest { apply_crop: false,
        ..RenderRequest::exact(src.width, src.height) };
    let rendered = if preview {
        with_preview(path, legacy_raw, |p| {
            lightcraft_pipeline::render_cached(&p.source, &p.info, &settings, &request(&p.source), &p.stages)
        })?
    } else {
        let (src, info) = source(path, legacy_raw)?;
        lightcraft_pipeline::check_output_size(src.width, src.height)?;
        lightcraft_pipeline::render(&src, &info, &settings, &request(&src))
    };
    let image = rendered.image;
    let mut bytes = Vec::with_capacity(8 + image.len() * 3);
    bytes.extend_from_slice(&(image.width as u32).to_le_bytes());
    bytes.extend_from_slice(&(image.height as u32).to_le_bytes());
    for pixel in image.data { bytes.extend_from_slice(&pixel[..3]); }
    Ok(bytes)
}

pub fn auto(path: &str, legacy_raw: bool, settings: DevelopSettings, white_balance: bool) -> Result<serde_json::Value, String> {
    with_preview(path, legacy_raw, |preview| {
        if white_balance {
            let (temp, tint) = lightcraft_pipeline::auto::auto_wb(&preview.source, &preview.info);
            serde_json::json!({"wb": {"mode": "auto", "temp": temp, "tint": tint}})
        } else {
            let tone = lightcraft_pipeline::auto::auto_tone(&preview.source, &preview.info, &settings);
            serde_json::json!({"light": {"exposure": tone.exposure, "contrast": tone.contrast,
                "highlights": tone.highlights, "shadows": tone.shadows, "whites": tone.whites, "blacks": tone.blacks},
                "color": {"saturation": tone.saturation, "vibrance": tone.vibrance}})
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn develop_uses_native_curve_in_preview_and_full_render() {
        assert_eq!(DevelopSettings::default().process.0, 14);
        let path = std::env::temp_dir().join(format!("photomaster-develop-smoke-{}.png", std::process::id()));
        let path_str = path.to_str().unwrap();
        RgbImage::from_pixel(8, 6, image::Rgb([50, 50, 50])).save(&path).unwrap();
        let settings = DevelopSettings::from_untrusted_json(&serde_json::json!({
            "version": 1, "process": 14,
            "curve": {"master": [{"x": 0.0, "y": 0.25}, {"x": 1.0, "y": 1.0}]}
        })).unwrap();
        let base = render(path_str, false, DevelopSettings::default(), false);
        let full = render(path_str, false, settings.clone(), false);
        let preview = render(path_str, false, settings, true);
        std::fs::remove_file(&path).unwrap();
        let (base, full, preview) = (base.unwrap(), full.unwrap(), preview.unwrap());
        assert_eq!(&full[..8], &[8, 0, 0, 0, 6, 0, 0, 0]);
        assert_eq!(full.len(), 8 + 8 * 6 * 3);
        assert!(full[8] > base[8]);
        assert_eq!(preview, full);
    }
}
