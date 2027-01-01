// The Android TV app: a WebView that shows the broadcastr web client (README.md)
plugins {
  id("com.android.application")
}

android {
  namespace = "app.broadcastr.tv"
  compileSdk = 37

  defaultConfig {
    applicationId = "app.broadcastr.tv"
    // Android 7: older TVs can't update their WebView far enough anyway
    minSdk = 24
    targetSdk = 36
    // Raised with the rest of broadcastr (a server test checks that the versions agree)
    versionName = "0.5.0"
    // A device only installs a higher number over a lower one. A release's comes from its version (0.1.0 is
    // 100, 1.2.3 is 10203); the GitHub workflow numbers its test builds itself.
    versionCode = System.getenv("VERSION_CODE")?.toInt()
      ?: versionName!!.split(".").fold(0) { n, part -> n * 100 + part.toInt() }
  }

  // A release is signed with a key that is not in the repository (docs/development.md): every later version has to
  // be signed with the same one. Without it, assembleRelease makes an unsigned APK, which nothing installs.
  val key = System.getenv("ANDROID_KEYSTORE")
  if (!key.isNullOrEmpty()) {
    signingConfigs {
      create("release") {
        storeFile = file(key)
        storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
        keyAlias = "broadcastr"
        keyPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
      }
    }
  }

  buildTypes {
    release {
      isMinifyEnabled = false
      signingConfig = signingConfigs.findByName("release")
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  buildFeatures {
    buildConfig = true
  }
}

dependencies {
  // The safe way for the app and the page to talk: only pages from the chosen server can
  implementation("androidx.webkit:webkit:1.18.0")
  // Plays live TV with the TV's own video chip (Picture.java)
  implementation("androidx.media3:media3-exoplayer:1.11.2")
}
