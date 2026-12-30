fn main() {
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    for size in [16, 20, 24, 32] {
        let name = format!("icons/tray{size}.png");
        println!("cargo:rerun-if-changed={name}");
        let input = std::fs::File::open(name).unwrap();
        let mut reader = png::Decoder::new(input).read_info().unwrap();
        let mut bytes = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut bytes).unwrap();
        assert_eq!(info.color_type, png::ColorType::Rgba);
        assert_eq!(info.buffer_size(), size * size * 4);
        std::fs::write(out.join(format!("tray{size}.rgba")), &bytes).unwrap();
    }
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
