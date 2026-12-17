import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

// The release key lives outside the repo (never commit it): %USERPROFILE%\.kanade-release\android-release.jks,
// its password in android-release.pass beside it (scripts/make-android-key.ps1 makes both, once), or wherever
// KANADE_ANDROID_KEYSTORE points. Without it a release build comes out unsigned, never debug-signed.
val releaseKey = File(System.getenv("KANADE_ANDROID_KEYSTORE")
    ?: "${System.getProperty("user.home")}/.kanade-release/android-release.jks")
val releasePass = File(releaseKey.path.removeSuffix(".jks") + ".pass")

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 37
    namespace = "app.kanade.player"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "app.kanade.player"
        minSdk = 29 // MIDI keyboards are read through Android's own AMidi, which came with Android 10
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    // The piano, made by scripts/android.mjs outside the repo. FLAC doesn't get smaller, and stored as it is it
    // comes out of the app faster.
    System.getenv("KANADE_ANDROID_ASSETS")?.let { sourceSets.getByName("main").assets.srcDir(it) }
    androidResources { noCompress += "flac" }
    if (releaseKey.isFile && releasePass.isFile) {
        signingConfigs.create("release") {
            storeFile = releaseKey
            storeType = "PKCS12"
            storePassword = releasePass.readText().trim()
            keyAlias = "kanade"
            keyPassword = storePassword
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            // KANADE_TEST_COPY=1: a test copy (app.kanade.player.test) beside the real Kanade, with its own data.
            if (System.getenv("KANADE_TEST_COPY") != null) applicationIdSuffix = ".test"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            signingConfig = signingConfigs.findByName("release")
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
