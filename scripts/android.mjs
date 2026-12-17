// npm run android            → builds a debug APK for arm64 phones
// npm run android -- x86_64  → the same for the emulator
// npm run android -- install → the same, then installs it on the phone connected over USB (adb)
// npm run android -- release → the release APK, signed with Kanade's key (scripts/make-android-key.ps1),
//                               copied to release-android/Kanade-<version>.apk for the release page
// KANADE_TEST_COPY=1 before a debug build makes app.kanade.player.test, a test copy beside the real Kanade.
//
// What it needs: Android Studio's SDK with an NDK and CMake, a JDK 21 or 17, Python with numpy, ffmpeg, and the
// Accurate-Salamander in instruments/ (see README). The first run builds the sampler with Android's compiler and
// makes the phone's piano; both are kept in the build folder.
//
// The build folder is an ASCII one outside the repo, because Android's linker can't open paths like 生活 Suite.
// Tauri links the built library into the Gradle project with a symbolic link, which Windows only allows in
// Developer Mode. When that fails, this script copies the library instead and runs Gradle itself.
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env };
const newest = (dir, like = /./) => (existsSync(dir) ? readdirSync(dir).filter((d) => like.test(d)).sort().pop() : undefined);
env.ANDROID_HOME ??= join(env.LOCALAPPDATA ?? "", "Android", "Sdk");
env.NDK_HOME ??= join(env.ANDROID_HOME, "ndk", newest(join(env.ANDROID_HOME, "ndk")) ?? "missing");
if (!env.JAVA_HOME || !/(21|17)\./.test(env.JAVA_HOME)) {
  const base = "C:/Program Files/Eclipse Adoptium", jdk = newest(base, /^jdk-(21|17)\./);
  env.JAVA_HOME = jdk ? join(base, jdk) : "C:/Program Files/Android/Android Studio/jbr";
}
const work = env.KANADE_ANDROID_WORK ?? join(homedir(), ".cache", "kanade-android");
if (/[^\x20-\x7e]/.test(work)) throw new Error(`${work}: Android's linker needs a folder with plain letters. Set KANADE_ANDROID_WORK.`);
env.CARGO_TARGET_DIR = join(work, "target");
env.KANADE_SFIZZ_ANDROID = join(work, "lib");
env.KANADE_ANDROID_ASSETS = join(work, "assets");

const install = process.argv.includes("install"), release = process.argv.includes("release");
const emulator = process.argv.includes("x86_64") && !release;
const kind = release ? "release" : "debug", Kind = release ? "Release" : "Debug";
const [abi, arch, Arch, triple] = emulator ? ["x86_64", "x86_64", "X86_64", "x86_64-linux-android"] : ["arm64-v8a", "arm64", "Arm64", "aarch64-linux-android"];
const android = join(root, "src-tauri", "gen", "android");

const run = (cmd, args, cwd = root) => spawnSync(cmd, args, { stdio: "inherit", env, cwd }).status ?? 1;
const must = (what, status) => { if (status !== 0) { console.error(`${what} failed.`); process.exit(1); } };

if (release) {
  const key = env.KANADE_ANDROID_KEYSTORE ?? join(homedir(), ".kanade-release", "android-release.jks");
  if (!existsSync(key) || !existsSync(key.replace(/\.jks$/, ".pass"))) {
    console.error(`No release key at ${key} (and its .pass beside it). It's made once with scripts/make-android-key.ps1.`);
    process.exit(1);
  }
  // No folder names of this PC (they hold the Windows user name) in what ships.
  env.CARGO_ENCODED_RUSTFLAGS = [`--remap-path-prefix=${homedir()}=user`, `--remap-path-prefix=${root}=kanade`].join("\x1f");
}

if (!release) {
  // Unoptimised, the sound engine is too slow to judge anything by; and the names for a debugger make a big file.
  env.CARGO_PROFILE_DEV_OPT_LEVEL ??= "3";
  env.CARGO_PROFILE_DEV_DEBUG ??= "0";
}

// ---------- the sampler ----------
const lib = join(work, "lib", abi, "libsfizz.so");
if (!existsSync(lib)) {
  console.log(`Building the sampler for ${abi}…`);
  const src = join(work, "sfizz-src"), out = join(work, `sfizz-${abi}`);
  if (!existsSync(src)) cpSync(join(root, "third_party", "sfizz"), src, { recursive: true, filter: (f) => !/[\\/]sfizz[\\/]build(-vs)?$/.test(f) });
  const bin = join(env.ANDROID_HOME, "cmake", newest(join(env.ANDROID_HOME, "cmake")) ?? "missing", "bin"), cmake = join(bin, "cmake.exe");
  const flags = `-ffile-prefix-map=${src.replaceAll("\\", "/")}=sfizz`;
  must("The sampler's setup", run(cmake, ["-G", "Ninja", `-DCMAKE_MAKE_PROGRAM=${join(bin, "ninja.exe")}`, "-S", src, "-B", out,
    `-DCMAKE_TOOLCHAIN_FILE=${join(env.NDK_HOME, "build", "cmake", "android.toolchain.cmake")}`, `-DANDROID_ABI=${abi}`, "-DANDROID_PLATFORM=android-29",
    "-DANDROID_STL=c++_static", "-DCMAKE_BUILD_TYPE=Release", `-DCMAKE_CXX_FLAGS=${flags}`, `-DCMAKE_C_FLAGS=${flags}`,
    "-DSFIZZ_SHARED=ON", "-DSFIZZ_JACK=OFF", "-DSFIZZ_RENDER=OFF", "-DPLUGIN_LV2=OFF", "-DPLUGIN_VST3=OFF"]));
  must("The sampler", run(cmake, ["--build", out, "--target", "sfizz_shared"]));
  mkdirSync(dirname(lib), { recursive: true });
  const strip = join(env.NDK_HOME, "toolchains", "llvm", "prebuilt", "windows-x86_64", "bin", "llvm-strip.exe");
  must("Making the sampler small", run(strip, ["--strip-unneeded", "-o", lib, join(out, "library", "lib", "libsfizz.so")]));
}

// ---------- the piano and the first song ----------
const piano = join(work, "assets", "piano");
if (!existsSync(join(piano, "version.txt"))) {
  console.log("Making the phone's piano…");
  must("The piano", run("python", [join(root, "tools", "make_phone_piano.py"), piano]));
}
mkdirSync(join(work, "assets", "songs"), { recursive: true });
copyFileSync(join(root, "songs", "Prelude in C (BWV 846).mid"), join(work, "assets", "songs", "Prelude in C (BWV 846).mid"));

const licence = (file) => readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n").trim();
const line = "\n\n" + "=".repeat(60) + "\n\n";
writeFileSync(join(work, "assets", "licences.txt"), [licence("tools/phone-credits.txt"), licence("ADDITIONAL-TERMS.md"), licence("LICENSE"),
  licence("third_party/sfizz/LICENSE"), licence("licenses/libraries.txt")].join(line) + "\n");

// ---------- the app ----------
const jni = join(android, "app", "src", "main", "jniLibs", abi);
mkdirSync(jni, { recursive: true });
copyFileSync(lib, join(jni, "libsfizz.so"));

const tauri = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
const built = join(env.CARGO_TARGET_DIR, triple, kind, "libkanade_lib.so");
// Away first, so that the one found below was made by this build: after an error in the code, the last one
// was packed again and the build called good. Cargo puts it back at once when nothing changed.
if (existsSync(built)) unlinkSync(built);
// Added to an APK that is there already, the new files leave the old ones' room in it.
// One by one: Node 24.7's rmSync does nothing, without a word, in a folder with a name like 生活.
const apks = join(android, "app", "build", "outputs", "apk");
if (existsSync(apks)) for (const f of readdirSync(apks, { recursive: true })) if (f.endsWith(".apk")) unlinkSync(join(apks, f));
let status = run(process.execPath, [tauri, "android", "build", ...(release ? [] : ["--debug"]), "--apk", "--target", emulator ? "x86_64" : "aarch64"]);
let apk = join(android, "app", "build", "outputs", "apk", "universal", kind, `app-universal-${kind}.apk`);
if (status !== 0) {
  if (!existsSync(built)) { console.error("The Rust build failed."); process.exit(status); }
  console.log(`\nLinking failed (Developer Mode is off); copying the library and running Gradle directly.`);
  copyFileSync(built, join(jni, "libkanade_lib.so"));
  status = spawnSync(`"${join(android, "gradlew.bat")}"`, [`assemble${Arch}${Kind}`, "-x", `rustBuild${Arch}${Kind}`], { stdio: "inherit", env, cwd: android, shell: true }).status ?? 1;
  apk = join(android, "app", "build", "outputs", "apk", arch, kind, `app-${arch}-${kind}.apk`);
}
must("The app", status);
if (release) {
  const user = (process.env.USERNAME ?? "").toLowerCase();
  for (const f of [built, lib]) {
    const text = readFileSync(f).toString("latin1").toLowerCase();
    if (user && (text.includes(`\\${user}\\`) || text.includes(`/${user}/`))) { console.error(`${f} holds the Windows user name: not for release.`); process.exit(1); }
  }
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const out = join(root, "release-android", `Kanade-${version}.apk`);
  mkdirSync(dirname(out), { recursive: true });
  copyFileSync(apk, out);
  apk = out;
}
console.log(`\nAPK: ${apk}`);
if (install) must("Installing", run(join(env.ANDROID_HOME, "platform-tools", "adb.exe"), ["install", "-r", apk]));
