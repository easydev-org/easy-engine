plugins { id("com.android.application") }

android {
    namespace = "org.easyengine.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "org.easyengine.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
        // The shell is a pure WebView container (no native libraries). Limit to 64-bit ARM devices.
        ndk { abiFilters += listOf("arm64-v8a") }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

android {
    signingConfigs {
        create("release") {
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
            storeFile = file("../keystore/easy-engine.jks")
            storePassword = System.getenv("EASY_KEYSTORE_PASS") ?: "easyengine123"
            keyAlias = "easyengine"
            keyPassword = System.getenv("EASY_KEYSTORE_PASS") ?: "easyengine123"
        }
    }
    buildTypes {
        getByName("release") {
            signingConfig = signingConfigs.getByName("release")
        }
    }
}
