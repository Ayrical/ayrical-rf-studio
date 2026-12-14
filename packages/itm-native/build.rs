use std::fs;
use std::path::Path;

fn main() {
    build_itm();
}

fn build_itm() {
    let source_directory = Path::new("third_party/ntia-itm/src");
    let mut sources: Vec<_> = fs::read_dir(source_directory)
        .expect("read vendored NTIA ITM source directory")
        .map(|entry| entry.expect("read NTIA ITM source entry").path())
        .filter(|path| path.extension().is_some_and(|extension| extension == "cpp"))
        .collect();
    sources.sort();

    let mut build = cc::Build::new();
    build
        .cpp(true)
        .std("c++17")
        .include("third_party/ntia-itm/include")
        .include("native")
        .file("native/itm_bridge.cpp")
        .files(&sources);

    if build.get_compiler().is_like_msvc() {
        build.flag("/EHsc").static_crt(true);
    }

    build.compile("rfstudio_ntia_itm");

    println!("cargo:rerun-if-changed=native/itm_bridge.cpp");
    println!("cargo:rerun-if-changed=native/itm_bridge.h");
    println!("cargo:rerun-if-changed=third_party/ntia-itm/include");
    println!("cargo:rerun-if-changed=third_party/ntia-itm/src");
}
