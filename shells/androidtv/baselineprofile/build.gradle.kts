// THE BASELINE PROFILE PRODUCER. Not part of the app and never built by
// build.sh: it drives the app through the journeys in BaselineProfileGenerator.kt
// on a connected box and writes what ART saw run into
// app/src/release/generated/baselineProfiles/, which is COMMITTED. Re-run it
// after a change that moves what boot or a race executes:
//
//   shells/androidtv/scripts/gen-baseline-profile.sh
//
// A connected device, not a managed one: the journeys need the real GPU, and an
// API 33+ box needs no root to dump profiles.
plugins {
    id("com.android.test")
    id("androidx.baselineprofile")
}

android {
    namespace = "games.paperballoon.tinytrack.baselineprofile"
    compileSdk = 37
    compileSdkMinor = 2

    defaultConfig {
        // BaselineProfileRule's floor; the app's own minSdk is lower.
        minSdk = 28
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlin {
        compilerOptions {
            jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
        }
    }

    targetProjectPath = ":app"
}

baselineProfile {
    useConnectedDevices = true
}

dependencies {
    implementation("androidx.test.ext:junit:1.3.0")
    implementation("androidx.test.uiautomator:uiautomator:2.4.1")
    implementation("androidx.benchmark:benchmark-macro-junit4:1.5.0")
}
