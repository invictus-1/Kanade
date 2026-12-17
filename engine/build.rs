//! Links sfizz (built from third_party/sfizz, see README) and copies sfizz.dll
//! next to every binary so `cargo run` and `tauri dev` find it.

use std::path::PathBuf;

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        return android();
    }
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let build = std::env::var("KANADE_SFIZZ_BUILD")
        .map(PathBuf::from)
        .unwrap_or_else(|_| manifest.join("../third_party/sfizz/build-vs/library"));
    let lib_dir = build.join("lib/Release");
    let dll = build.join("bin/Release/sfizz.dll");
    if !lib_dir.join("sfizz.lib").exists() || !dll.exists() {
        panic!(
            "sfizz is not built. Run:\n  cmake -S third_party/sfizz -B third_party/sfizz/build-vs -G \"Visual Studio 17 2022\" -A x64 -DSFIZZ_SHARED=ON -DSFIZZ_JACK=OFF -DPLUGIN_LV2=OFF -DPLUGIN_VST3=OFF \"-DCMAKE_CXX_FLAGS=/DWIN32 /D_WINDOWS /GR /EHsc /d1trimfile:<this folder>\\\" \"-DCMAKE_C_FLAGS=/DWIN32 /D_WINDOWS /d1trimfile:<this folder>\\\" \"-DCMAKE_SHARED_LINKER_FLAGS=/machine:x64 /PDBALTPATH:sfizz.pdb\"\n  cmake --build third_party/sfizz/build-vs --config Release\n(looked in {})",
            build.display()
        );
    }
    println!("cargo:rustc-link-search=native={}", lib_dir.display());
    println!("cargo:rerun-if-changed={}", dll.display());
    println!("cargo:rerun-if-env-changed=KANADE_SFIZZ_BUILD");
    println!("cargo:sfizz_dll={}", dll.display());

    // OUT_DIR is target/<profile>/build/<pkg>-<hash>/out; the binaries live in target/<profile>.
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    if let Some(profile_dir) = out.ancestors().nth(3) {
        for dir in [profile_dir.to_path_buf(), profile_dir.join("examples"), profile_dir.join("deps")] {
            if dir.exists() {
                let _ = std::fs::copy(&dll, dir.join("sfizz.dll"));
            }
        }
    }
}

/// scripts/android.mjs builds sfizz with Android's compiler first and puts it in the app; here it is only linked.
fn android() {
    println!("cargo:rerun-if-env-changed=KANADE_SFIZZ_ANDROID");
    let abi = match std::env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64-v8a",
        "x86_64" => "x86_64",
        other => panic!("Kanade for Android isn't built for {other}"),
    };
    let dir = std::env::var("KANADE_SFIZZ_ANDROID").map(PathBuf::from).expect("build the Android app with `npm run android`").join(abi);
    assert!(dir.join("libsfizz.so").is_file(), "no libsfizz.so in {}", dir.display());
    println!("cargo:rustc-link-search=native={}", dir.display());
}
