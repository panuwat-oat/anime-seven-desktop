//! QR code of the sign-in page as SVG (black modules on white, with a quiet zone) for the connect dialog.
use qrcode::render::svg;
use qrcode::QrCode;

pub fn svg(data: &str) -> Option<String> {
    let code = QrCode::new(data.as_bytes()).ok()?;
    Some(code.render::<svg::Color>().min_dimensions(240, 240).dark_color(svg::Color("#000000")).light_color(svg::Color("#ffffff")).quiet_zone(true).build())
}

#[cfg(test)]
mod tests {
    #[test]
    fn renders_an_svg_with_both_colors() {
        let s = super::svg("https://www.google.com/device?user_code=ABCD-EFGH").unwrap();
        assert!(s.contains("<svg") && s.contains("#000000") && s.contains("#ffffff"), "{s}");
    }
}
